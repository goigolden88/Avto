import { useEffect, useRef, useState, type ReactNode } from 'react'
import { db } from '../app/core.ts'
import type { Car, Pause } from '../app/model.ts'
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
import {
  buildPause,
  dropPause,
  endPause,
  newPauseDraft,
  pauseDates,
  pauseDraftOf,
  pauseOn,
  pauseSpan,
  pausesOf,
  pauseText,
  savePause,
  type PauseDraft,
} from '../modules/log/pauses.ts'
import type { Edited } from '../shared/core/edited.ts'
import { ulid } from '../shared/core/id.ts'
import { nowIso, plural, type DateStr } from '../shared/core/dates.ts'
import type { FieldNames } from '../shared/ui/edited.ts'
import { EditedNote } from '../shared/ui/EditedNote.tsx'
import { Fold } from '../shared/ui/Fold.tsx'
import { askToLeave, differs } from '../shared/ui/leave.ts'
import { notSaved, useOnce } from '../shared/ui/once.ts'
import { useToday } from '../shared/ui/useToday.ts'
import { useUnsaved } from '../shared/ui/useUnsaved.ts'
import { useLog, useMainCar } from './useLog.ts'
import { useYearAsk } from './useYearAsk.tsx'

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

/** «на паузе с 01.11.2026 · в гараже». Не на паузе — пусто. */
function pauseLine(car: Car, day: DateStr): string {
  const pause = pauseOn(car, day)
  return pause ? [pauseText(pause), pause.why].filter(Boolean).join(' · ') : ''
}

/** Форма паузы машины `car` (Р-50). `was` — пауза, какой её открыли; у новой нет. */
type Pausing = { kind: 'pause'; car: Car; was?: Pause; saved: PauseDraft; draft: PauseDraft }

/** Что открыто в блоке: форма машины, форма её паузы или подтверждение удаления. */
type Mode = Editing | Pausing | { kind: 'delete'; id: string } | null

const editing = (saved: CarDraft, base?: Car): Editing => ({ kind: 'edit', base, saved, draft: saved, errors: [], result: null })

const pausing = (car: Car, saved: PauseDraft, was?: Pause): Pausing => ({ kind: 'pause', car, was, saved, draft: saved })

const CAR_GONE = 'Машину удалили — в другом окне или на другом устройстве. Пауза не записана.'

/** Имена полей в ответе формы — слова её подписей. */
const CAR_NAMES: FieldNames<Car> = { name: 'название', plate: 'госномер', fuel: 'топливо', tank: 'объём бака' }

/**
 * «Настройки» → «Машины» (Р-04): завести, поправить, убрать в архив,
 * вернуть, удалить. Удаление машины с записями — метками на машине и на
 * каждой записи, чтобы оно доехало до других устройств; подтверждение
 * называет, сколько записей уйдёт, и предлагает архив.
 *
 * Пауза (Р-50) — в форме машины: поставить, снять, прошлые — списком. Своя
 * форма встаёт на место формы машины и пишет одно поле — поверх машины, какая
 * лежит в базе сейчас.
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
  const day = useToday()
  const top = useRef<HTMLDivElement>(null)

  const unsaved = (mode?.kind === 'edit' || mode?.kind === 'pause') && differs(mode.saved, mode.draft)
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
  const opened = mode?.kind === 'edit' ? mode.base : mode?.kind === 'pause' ? mode.car : undefined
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

  /** Открыть форму паузы: от прежней попытки ошибки в ней нет. */
  function openPause(next: Pausing) {
    setError('')
    setMode(next)
  }

  /** Паузы машины — поверх свежей записи: `change` отдаёт новую машину или слова, почему нельзя. */
  function changePauses(car: Car, change: (fresh: Car) => Car | string) {
    void run(async () => {
      let refused = ''
      const written = await db.update('cars', car.id, (fresh) => {
        const next = change(fresh)
        if (typeof next !== 'string') return next
        refused = next
        return null
      })
      const problem = written === null ? CAR_GONE : refused
      setError(problem)
      return problem === ''
    })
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
                      pauses={
                        <Pauses
                          car={car}
                          day={day}
                          busy={busy}
                          onAdd={() => closing(() => openPause(pausing(car, newPauseDraft(day))))}
                          onOpen={(pause) => closing(() => openPause(pausing(car, pauseDraftOf(pause), pause)))}
                          onEnd={() => closing(() => changePauses(car, (fresh) => endPause(fresh, day)))}
                        />
                      }
                    />
                  </li>
                )
              }
              if (mode?.kind === 'pause' && mode.car.id === car.id) {
                const { was } = mode
                return (
                  <li key={car.id}>
                    <PauseForm
                      mode={mode}
                      car={car}
                      day={day}
                      busy={busy}
                      error={error}
                      onChange={(draft) => setMode({ ...mode, draft })}
                      onSave={(pause) => changePauses(car, (fresh) => savePause(fresh, was, pause))}
                      onDelete={was && (() => changePauses(car, (fresh) => dropPause(fresh, was)))}
                      // Назад к форме машины: оттуда и пришли.
                      onCancel={() => {
                        setError('')
                        setMode(isLive(car.id) ? editing(carDraftOf(car), car) : null)
                      }}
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
                    {pauseLine(car, day) && <span className="muted">{pauseLine(car, day)}</span>}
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
      {/* Форма паузы показывает ошибку сама, рядом с кнопкой. */}
      {error && mode?.kind !== 'pause' && <p className="error">{error}</p>}
    </Fold>
  )
}

/**
 * Паузы в форме машины (Р-50): какие есть — от поздних, тап открывает; «Снять
 * паузу» у стоящей, «Поставить на паузу» у остальных, кроме машины в архиве.
 */
function Pauses({
  car,
  day,
  busy,
  onAdd,
  onOpen,
  onEnd,
}: {
  car: Car
  day: DateStr
  busy: boolean
  onAdd: () => void
  onOpen: (pause: Pause) => void
  onEnd: () => void
}) {
  const pauses = pausesOf(car).reverse()
  const paused = pauseOn(car, day) !== null
  if (car.archived && pauses.length === 0) return null
  return (
    <div className="field">
      <span>Пауза — машина стоит: пробег не спрашиваем, о сроках напоминаем</span>
      {pauses.length > 0 && (
        <ul className="plain entries">
          {pauses.map((pause) => (
            <li key={pause.from}>
              <button type="button" className="car car__pause" onClick={() => onOpen(pause)}>
                <span>
                  {pauseSpan(pause)}
                  {pause.to === undefined && ' — пока не снимете'}
                </span>
                {pause.why && <span className="muted">{pause.why}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="row row--wrap">
        {paused && (
          <button type="button" className="btn" disabled={busy} onClick={onEnd}>
            Снять паузу
          </button>
        )}
        {!paused && !car.archived && (
          <button type="button" className="btn" onClick={onAdd}>
            Поставить на паузу
          </button>
        )}
      </div>
    </div>
  )
}

/**
 * Форма паузы — новой и прошлой: «С», «По» (пусто — пока не снимут) и причина.
 * Ошибки — после первого «Сохранить», далёкий год — вопросом (Р-46), удаление
 * — после вопроса.
 */
function PauseForm({
  mode,
  car,
  day,
  busy,
  error,
  onChange,
  onSave,
  onDelete,
  onCancel,
}: {
  mode: Pausing
  /** Машина, какая она сейчас: с её паузами дни не должны пересечься. */
  car: Car
  day: DateStr
  busy: boolean
  /** Почему не записалось. */
  error: string
  onChange: (draft: PauseDraft) => void
  onSave: (pause: Pause) => void
  /** У новой паузы нет. */
  onDelete?: () => void
  onCancel: () => void
}) {
  const { draft, was } = mode
  const [tried, setTried] = useState(false)
  const [asking, setAsking] = useState(false)
  const result = buildPause(draft, was, car, day)
  const year = useYearAsk(result.ok ? pauseDates(draft, was) : [])
  const field = (key: keyof PauseDraft) => (event: { target: { value: string } }) =>
    onChange({ ...draft, [key]: event.target.value })

  return (
    <form
      className="form"
      onSubmit={(event) => {
        event.preventDefault()
        setTried(true)
        if (result.ok && year.passes()) onSave(result.pause)
      }}
    >
      <p className="car__name">
        {car.name}: {was ? 'пауза' : 'поставить на паузу'}
      </p>
      <label className="field">
        <span>С</span>
        <input type="date" name="pause-from" value={draft.from} onChange={field('from')} />
      </label>
      <label className="field">
        <span>По — последний день стоянки; пусто — пока не сниму</span>
        <input type="date" name="pause-to" value={draft.to} onChange={field('to')} />
      </label>
      <label className="field">
        <span>Причина — по желанию</span>
        <input name="pause-why" value={draft.why} autoComplete="off" placeholder="в гараже" onChange={field('why')} />
      </label>

      {tried &&
        !result.ok &&
        result.errors.map((each) => (
          <p key={each} className="error">
            {each}
          </p>
        ))}
      {error && <p className="error">{error}</p>}
      {!asking && year.question}

      {asking && was && onDelete ? (
        <div className="panel confirm">
          <p>Удалить паузу {pauseSpan(was)}? Эти дни снова будут считаться днями езды.</p>
          <div className="row row--wrap">
            <button type="button" className="btn btn--danger" disabled={busy} onClick={onDelete}>
              Удалить
            </button>
            <button type="button" className="btn" onClick={() => setAsking(false)}>
              Отмена
            </button>
          </div>
        </div>
      ) : (
        <div className="form__actions row--wrap">
          {onDelete && (
            <button type="button" className="btn btn--danger" onClick={() => setAsking(true)}>
              Удалить
            </button>
          )}
          <button type="button" className="btn" onClick={onCancel}>
            Отмена
          </button>
          <button type="submit" className="btn btn--primary" disabled={busy}>
            Сохранить
          </button>
        </div>
      )}
    </form>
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
  pauses,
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
  /** Паузы (Р-50) — у живой машины. */
  pauses?: ReactNode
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
      {car && pauses}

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
