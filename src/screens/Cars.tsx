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
} from '../modules/log/cars.ts'
import { entriesCount } from '../modules/log/filter.ts'
import { FUEL_HINTS } from '../modules/log/fuel.ts'
import { formatNumber } from '../modules/log/numbers.ts'
import { ulid } from '../shared/core/id.ts'
import { nowIso, plural } from '../shared/core/dates.ts'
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

/** Форма машины; новой — `id` null. `saved` — черновик, с которым её открыли: с ним сверяется набранное. */
type Editing = { kind: 'edit'; id: string | null; saved: CarDraft; draft: CarDraft; errors: string[] }

/** Что открыто в блоке: форма машины или подтверждение удаления. */
type Mode = Editing | { kind: 'delete'; id: string } | null

const editing = (id: string | null, saved: CarDraft): Editing => ({ kind: 'edit', id, saved, draft: saved, errors: [] })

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
  const active = data ? activeCars(data.cars) : []
  const archived = cars.length - active.length
  const summary = data === null ? undefined : archived > 0 ? `${active.length} · ${archived} в архиве` : String(active.length)

  async function run(work: () => Promise<unknown>) {
    setError('')
    try {
      await once(async () => {
        await work()
        setMode(null)
      })
    } catch (failure) {
      setError(notSaved(failure))
    }
  }

  function save(form: Editing, newId: string) {
    const base = form.id === null ? undefined : cars.find((car) => car.id === form.id)
    const result = buildCar(form.draft, base, newId, nowIso())
    if (!result.ok) {
      setMode({ ...form, errors: result.errors })
      return
    }
    void run(() => db.put('cars', result.car))
  }

  function setArchived(car: Car, value: boolean) {
    const { archived: _archived, ...rest } = car
    void run(() => db.put('cars', value ? { ...rest, archived: true } : rest))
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
          {cars.length === 0 && <p className="muted">Машин пока нет. Заведите первую — с неё начнётся журнал.</p>}

          <ul className="plain">
            {cars.map((car) => {
              if (mode?.kind === 'edit' && mode.id === car.id) {
                return (
                  <li key={car.id}>
                    <CarForm
                      mode={mode}
                      car={car}
                      onChange={(draft) => setMode({ ...mode, draft })}
                      busy={busy}
                      onSave={(newId) => save(mode, newId)}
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
                    onClick={() => closing(() => setMode(editing(car.id, carDraftOf(car))))}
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

          {mode?.kind === 'edit' && mode.id === null ? (
            <CarForm
              mode={mode}
              onChange={(draft) => setMode({ ...mode, draft })}
              busy={busy}
              onSave={(newId) => save(mode, newId)}
              onCancel={() => setMode(null)}
            />
          ) : (
            <div className="row">
              <button type="button" className="btn" onClick={() => closing(() => setMode(editing(null, EMPTY_CAR)))}>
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
  onCancel,
  onArchive,
  onDelete,
}: {
  mode: { draft: CarDraft; errors: string[] }
  car?: Car
  /** Идёт запись — кнопки, которые пишут в базу, неактивны. */
  busy: boolean
  onChange: (draft: CarDraft) => void
  onSave: (newId: string) => void
  onCancel: () => void
  onArchive?: () => void
  onDelete?: () => void
}) {
  const { draft, errors } = mode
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
