import { useEffect, useRef, useState } from 'react'
import { db } from '../app/core.ts'
import type { Car } from '../app/model.ts'
import { UNDO_HINT } from '../deleted.ts'
import {
  activeCars,
  buildCar,
  canChooseMain,
  carDraftOf,
  deletionOf,
  EMPTY_CAR,
  entriesOf,
  sortCars,
  type CarDraft,
  type CarResult,
} from '../modules/log/cars.ts'
import { entriesCount } from '../modules/log/filter.ts'
import { FUEL_HINTS } from '../modules/log/fuel.ts'
import { formatNumber } from '../modules/log/numbers.ts'
import type { Edited } from '../shared/core/edited.ts'
import { ulid } from '../shared/core/id.ts'
import { nowIso, plural } from '../shared/core/dates.ts'
import type { FieldNames } from '../shared/ui/edited.ts'
import { EditedNote } from '../shared/ui/EditedNote.tsx'
import { Fold } from '../shared/ui/Fold.tsx'
import { askToLeave, differs } from '../shared/ui/leave.ts'
import { notSaved, useOnce } from '../shared/ui/once.ts'
import { useUnsaved } from '../shared/ui/useUnsaved.ts'
import { useLog, useMainCar } from './useLog.ts'

/** Госномер, топливо и бак — строкой под названием. */
function carLine(car: Car): string {
  const parts: string[] = []
  if (car.plate) parts.push(car.plate)
  if (car.fuel) parts.push(car.fuel)
  if (car.tank !== undefined) parts.push(`бак ${formatNumber(car.tank)} л`)
  return parts.join(' · ')
}

/**
 * Форма машины. `base` — машина, какой форму открыли, у новой её нет; `saved` —
 * черновик того же мига: с ним сверяется набранное. `result` — чем кончилось
 * «Сохранить», если машину тем временем изменили или удалили (Р-49).
 */
type Editing = {
  kind: 'edit'
  base?: Car
  saved: CarDraft
  draft: CarDraft
  errors: string[]
  result: Edited<Car> | null
}

/** Что открыто в блоке: форма машины или подтверждение удаления. */
type Mode = Editing | { kind: 'delete'; id: string } | null

const editing = (saved: CarDraft, base?: Car): Editing => ({ kind: 'edit', base, saved, draft: saved, errors: [], result: null })

/** Имена полей в ответе формы — слова её подписей. */
const CAR_NAMES: FieldNames<Car> = { name: 'название', plate: 'госномер', fuel: 'топливо', tank: 'объём бака' }

/**
 * «Настройки» → «Машины» (Р-04): завести, поправить, убрать в архив,
 * вернуть, удалить. Удаление машины с записями — метками на машине и на
 * каждой записи, чтобы оно доехало до других устройств; подтверждение
 * называет, сколько записей уйдёт, и предлагает архив.
 *
 * Главная машина (Р-21) — здесь же, когда активных машин две и больше;
 * она своя на каждом устройстве.
 *
 * `reveal` — пришли с «Главной» по «Завести машину»: блок разворачивается
 * и встаёт на экран.
 */
export function CarsSettings({ reveal }: { reveal: boolean }) {
  const { data, error: loadError } = useLog()
  const main = useMainCar()
  const [mode, setMode] = useState<Mode>(null)
  const [error, setError] = useState('')
  const { busy, once } = useOnce()
  const top = useRef<HTMLDivElement>(null)

  const unsaved = mode?.kind === 'edit' && differs(mode.saved, mode.draft)
  useUnsaved(unsaved)
  /**
   * Сделать то, что закроет форму заодно, — спросив, если набрана она сама:
   * `askToLeave` смотрит на весь экран, а чистой форме до соседних дела нет.
   */
  const closing = (go: () => void) => (unsaved ? askToLeave(go) : go())

  const loaded = data !== null
  useEffect(() => {
    if (reveal && loaded) top.current?.scrollIntoView({ block: 'start' })
  }, [reveal, loaded])

  const cars = data ? sortCars(data.cars) : []
  const isLive = (id: string) => cars.some((car) => car.id === id)
  // Открытую машину удалили в другом окне — строка с формой остаётся: в ней набранное.
  const opened = mode?.kind === 'edit' ? mode.base : undefined
  const rows = opened && !isLive(opened.id) ? sortCars([...cars, opened]) : cars
  const active = data ? activeCars(data.cars) : []
  const archived = cars.length - active.length
  const summary = data === null ? undefined : archived > 0 ? `${active.length} · ${archived} в архиве` : String(active.length)

  /** `false` — форме есть что сказать, она остаётся. */
  async function run(work: () => Promise<unknown>) {
    setError('')
    try {
      await once(async () => {
        if ((await work()) !== false) setMode(null)
      })
    } catch (failure) {
      setError(notSaved(failure))
    }
  }

  function save(form: Editing, newId: string, revive = false) {
    const build = (draft: CarDraft) => buildCar(draft, form.base, newId, nowIso())
    const made = build(form.draft)
    // Прежний ответ — о прежнем «Сохранить».
    setMode({ ...form, errors: made.ok ? [] : made.errors, result: null })
    if (!made.ok) return
    void run(() => (form.base ? saveEdited(form, form.base, made.car, build(form.saved), revive) : db.put('cars', made.car)))
  }

  /** Правка — только изменённое, поверх свежей машины (Р-49). `false` — закрывать форму рано. */
  async function saveEdited(form: Editing, base: Car, made: Car, clean: CarResult, revive: boolean): Promise<boolean> {
    const result = await db.putEdited('cars', base, made, { untouched: clean.ok ? clean.car : undefined, revive })
    if (result.kind === 'saved') return true
    // Записано — открытым дальше считается прежнее с правками человека, без чужих.
    const next = result.kind === 'over' ? { base: result.opened, saved: form.draft } : {}
    setMode((now) => (now?.kind === 'edit' && now.base?.id === base.id ? { ...now, ...next, result } : now))
    return false
  }

  function closeNote(form: Editing) {
    // После ответа дописали — убрать только ответ.
    setMode(form.result?.kind === 'over' && unsaved ? { ...form, result: null } : null)
  }

  function setArchived(car: Car, value: boolean) {
    void run(() => db.update('cars', car.id, ({ archived: _archived, ...rest }) => (value ? { ...rest, archived: true } : rest)))
  }

  function remove(car: Car) {
    void run(async () => {
      // Записи — из базы, а не с экрана: могли приехать синхронизацией только что.
      const marked = deletionOf(car, await db.getByIndex('entries', 'carId', car.id))
      await db.putMany('entries', marked.entries)
      await db.put('cars', marked.car)
    })
  }

  return (
    <Fold id="settings:cars" title="Машины" summary={summary} folded reveal={reveal}>
      <div ref={top} />
      {loadError && <p className="error">База не открылась: {loadError}</p>}
      {data && (
        <>
          {rows.length === 0 && <p className="muted">Машин пока нет. Заведите первую — с неё начнётся журнал.</p>}

          <ul className="plain">
            {rows.map((car) => {
              if (mode?.kind === 'edit' && mode.base?.id === car.id) {
                return (
                  <li key={car.id}>
                    <CarForm
                      mode={mode}
                      // Удалённую в другом окне ни в архив, ни удалить.
                      car={isLive(car.id) ? car : undefined}
                      onChange={(draft) => setMode({ ...mode, draft })}
                      busy={busy}
                      onSave={(newId, revive) => save(mode, newId, revive)}
                      onNoted={() => closeNote(mode)}
                      onCancel={() => setMode(null)}
                      onArchive={() => closing(() => setArchived(car, !car.archived))}
                      onDelete={() => setMode({ kind: 'delete', id: car.id })}
                    />
                  </li>
                )
              }
              if (mode?.kind === 'delete' && mode.id === car.id) {
                const count = entriesOf(car.id, data.entries).length
                return (
                  <li key={car.id} className="panel confirm">
                    {count === 0 ? (
                      <p>Удалить «{car.name}»?</p>
                    ) : (
                      <>
                        <p>
                          Вместе с «{car.name}» {plural(count, ['удалится', 'удалятся', 'удалятся'])}{' '}
                          {entriesCount(count)} журнала — и на других устройствах после
                          синхронизации. {UNDO_HINT}
                        </p>
                        {!car.archived && (
                          <p className="muted">Если машина продана — уберите её в архив: записи останутся в журнале.</p>
                        )}
                      </>
                    )}
                    <div className="row row--wrap">
                      <button type="button" className="btn btn--danger" disabled={busy} onClick={() => remove(car)}>
                        {count === 0 ? 'Удалить' : 'Удалить с записями'}
                      </button>
                      {count > 0 && !car.archived && (
                        <button type="button" className="btn" disabled={busy} onClick={() => setArchived(car, true)}>
                          В архив
                        </button>
                      )}
                      <button type="button" className="btn" onClick={() => setMode(null)}>
                        Отмена
                      </button>
                    </div>
                  </li>
                )
              }
              return (
                <li key={car.id}>
                  <button
                    type="button"
                    className="car"
                    onClick={() => closing(() => setMode(editing(carDraftOf(car), car)))}
                  >
                    <span className="car__name">
                      {car.name}
                      {car.archived && <span className="muted"> · в архиве</span>}
                    </span>
                    {carLine(car) && <span className="muted">{carLine(car)}</span>}
                  </button>
                </li>
              )
            })}
          </ul>

          {mode?.kind === 'edit' && !mode.base ? (
            <CarForm
              mode={mode}
              onChange={(draft) => setMode({ ...mode, draft })}
              busy={busy}
              onSave={(newId, revive) => save(mode, newId, revive)}
              onNoted={() => closeNote(mode)}
              onCancel={() => setMode(null)}
            />
          ) : (
            <div className="row">
              <button type="button" className="btn" onClick={() => closing(() => setMode(editing(EMPTY_CAR)))}>
                Добавить машину
              </button>
            </div>
          )}

          {canChooseMain(data.cars) && (
            <label className="field main-car">
              <span>Главная на этом устройстве — подставляется в новую запись</span>
              <select
                name="main-car"
                value={main.mainId !== null && active.some((car) => car.id === main.mainId) ? main.mainId : ''}
                onChange={(event) => main.setMain(event.target.value === '' ? null : event.target.value)}
              >
                <option value="">не выбрана — машина последней записи</option>
                {active.map((car) => (
                  <option key={car.id} value={car.id}>
                    {car.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </>
      )}
      {error && <p className="error">{error}</p>}
    </Fold>
  )
}

/**
 * Форма машины: название обязательно, остальное — по желанию. Id новой
 * машины живёт столько же, сколько форма, и уходит в `onSave`: «Сохранить»
 * после сбоя перепишет ту же машину, а открытая заново форма заведёт другую.
 */
function CarForm({
  mode,
  car,
  busy,
  onChange,
  onSave,
  onNoted,
  onCancel,
  onArchive,
  onDelete,
}: {
  mode: Pick<Editing, 'draft' | 'errors' | 'result'>
  /** Живая машина; новой и удалённой в другом окне — нет. */
  car?: Car
  /** Идёт запись — кнопки, которые пишут в базу, неактивны. */
  busy: boolean
  onChange: (draft: CarDraft) => void
  /** `revive` — вернуть удалённую: только ответом человека. */
  onSave: (newId: string, revive?: boolean) => void
  /** Ответ формы прочитан. */
  onNoted: () => void
  onCancel: () => void
  onArchive?: () => void
  onDelete?: () => void
}) {
  const { draft, errors, result } = mode
  const [newId] = useState(ulid)
  const field = (key: keyof CarDraft) => (event: { target: { value: string } }) =>
    onChange({ ...draft, [key]: event.target.value })

  return (
    <form
      className="form"
      onSubmit={(event) => {
        event.preventDefault()
        onSave(newId)
      }}
    >
      <label className="field">
        <span>Название</span>
        <input name="car-name" value={draft.name} autoComplete="off" placeholder="Солярис" onChange={field('name')} />
      </label>
      <label className="field">
        <span>Госномер — по желанию</span>
        <input name="car-plate" value={draft.plate} autoComplete="off" onChange={field('plate')} />
      </label>
      <div className="field">
        <span>Топливо — по желанию</span>
        <div className="row row--wrap" role="group" aria-label="Подсказки топлива машины">
          {FUEL_HINTS.map((hint) => (
            <button
              key={hint}
              type="button"
              className={hint === draft.fuel.trim() ? 'btn btn--primary' : 'btn'}
              aria-pressed={hint === draft.fuel.trim()}
              onClick={() => onChange({ ...draft, fuel: hint === draft.fuel.trim() ? '' : hint })}
            >
              {hint}
            </button>
          ))}
        </div>
        <input name="car-fuel" value={draft.fuel} autoComplete="off" placeholder="или своё: 98" onChange={field('fuel')} />
      </div>
      <label className="field">
        <span>Объём бака, л — по желанию</span>
        <input name="car-tank" value={draft.tank} inputMode="decimal" autoComplete="off" onChange={field('tank')} />
      </label>

      {errors.map((each) => (
        <p key={each} className="error">
          {each}
        </p>
      ))}
      <EditedNote result={result} names={CAR_NAMES} onRevive={() => onSave(newId, true)} onClose={onNoted} />

      <div className="form__actions row--wrap">
        {car && onDelete && (
          <button type="button" className="btn btn--danger" onClick={onDelete}>
            Удалить
          </button>
        )}
        {car && onArchive && (
          <button type="button" className="btn" disabled={busy} onClick={onArchive}>
            {car.archived ? 'Вернуть из архива' : 'В архив'}
          </button>
        )}
        <button type="button" className="btn" onClick={onCancel}>
          Отмена
        </button>
        <button type="submit" className="btn btn--primary" disabled={busy}>
          Сохранить
        </button>
      </div>
    </form>
  )
}
