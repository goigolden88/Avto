import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { db } from '../app/core.ts'
import type { Car, Point, Route, Trip } from '../app/model.ts'
import { UNDO_HINT } from '../deleted.ts'
import { activeCars, defaultCarId, MISSING_CAR } from '../modules/log/cars.ts'
import {
  basisText,
  hourText,
  manualText,
  rankRoutes,
  tripsCount,
  type RouteStats,
} from '../modules/routes/compare.ts'
import { buildPoint, newPointDraft, pointDeleteBlock, pointDraftOf, sortPoints, type PointDraft } from '../modules/routes/points.ts'
import {
  buildRoute,
  newRouteDraft,
  pairsOf,
  pointNames,
  ROUTE_TOGETHER,
  routeAlive,
  routeDeletion,
  routeDraftOf,
  routeTitle,
  tripsOf,
  type Pair,
  type RouteDraft,
} from '../modules/routes/routes.ts'
import {
  TIMER_LIMIT_TEXT,
  timerMinutes,
  timerOverdue,
  timerStart,
  tripFromTimer,
  type Timer,
} from '../modules/routes/timer.ts'
import {
  buildTrip,
  MINUTES_ERROR,
  newTripDraft,
  parseMinutes,
  SOURCE_LABELS,
  sortTrips,
  tripDraftOf,
  type TripDraft,
} from '../modules/routes/trips.ts'
import { formatDateLoose, nowIso, plural, today } from '../shared/core/dates.ts'
import { ulid } from '../shared/core/id.ts'
import type { FieldNames } from '../shared/ui/edited.ts'
import { EditedNote } from '../shared/ui/EditedNote.tsx'
import { Fold } from '../shared/ui/Fold.tsx'
import { notSaved, useOnce } from '../shared/ui/once.ts'
import { useEdited } from './useEdited.ts'
import { useLog, useMainCar, type LogData } from './useLog.ts'
import { useNow, useRoutes, useTimer, type RoutesData } from './useRoutes.ts'
import { useYearAsk } from './useYearAsk.tsx'

/** Что открыто вместо вкладки: форма точки, маршрута или поездки. `base` — запись, какой её открыли; нет — новая. */
type Mode =
  | { kind: 'point'; draft: PointDraft; base?: Point }
  | { kind: 'route'; draft: RouteDraft; base?: Route }
  | { kind: 'trip'; draft: TripDraft; base?: Trip }
  | null

/**
 * Вкладка «Маршруты» (Р-12…Р-14): точки, маршруты между ними, поездки,
 * замер и сравнение маршрутов одной пары.
 *
 * Сверху — карточка идущего замера. Дальше — маршруты по парам точек с
 * «Поехал» у каждого; тап по паре открывает сравнение (`?from=…&to=…`):
 * маршруты по возрастанию медианы, у каждого — разбивка по часу выезда,
 * будни и выходные, его поездки. Точки — своим блоком ниже. В шапке —
 * ссылка на экран парковок (Р-24).
 *
 * Машина поездки — главная этого устройства, иначе последняя (Р-21), как
 * в журнале; машин нет — поездка без машины.
 */
export function RoutesTab() {
  const { data, error } = useRoutes()
  const log = useLog()
  const main = useMainCar()
  const timer = useTimer()
  const [params, setParams] = useSearchParams()
  const [mode, setMode] = useState<Mode>(null)

  // Ушли на другой адрес этого же экрана — форма, открытая на прежнем, закрывается (Р-47).
  const address = params.toString()
  useEffect(() => setMode(null), [address])

  function open(next: Mode) {
    setMode(next)
    window.scrollTo(0, 0)
  }

  const ready = data !== null && log.data !== null && main.known && timer.known
  const failed = error || log.error

  let body = null
  if (ready && data && log.data) {
    const carId = defaultCarId(log.data.cars, log.data.entries, main.mainId)
    const from = params.get('from')
    const to = params.get('to')
    const ctx: Context = {
      data,
      log: log.data,
      names: pointNames(data.points),
      running: timer.timer !== null,
      start: (routeId) => {
        timer.start(routeId)
        window.scrollTo(0, 0)
      },
      open,
      newTrip: (routeId) => open({ kind: 'trip', draft: newTripDraft(routeId, today(), carId) }),
    }

    if (mode?.kind === 'point') {
      body = <PointForm mode={mode} data={data} onChange={setMode} onDone={() => setMode(null)} />
    } else if (mode?.kind === 'route') {
      body = <RouteForm mode={mode} data={data} onChange={setMode} onDone={() => setMode(null)} />
    } else if (mode?.kind === 'trip') {
      body = (
        <TripForm initial={mode.draft} base={mode.base} data={data} cars={log.data.cars} onDone={() => setMode(null)} />
      )
    } else if (from && to) {
      body = <PairView ctx={ctx} fromId={from} toId={to} onBack={() => setParams({})} />
    } else {
      body = <Overview ctx={ctx} onPair={(pair) => setParams({ from: pair.fromId, to: pair.toId })} />
    }
  }

  return (
    <>
      <header className="screen-head">
        <div className="screen-head__row">
          <h1>Маршруты</h1>
          {/* Места — своим экраном отсюда, а не вкладкой (Р-24, Р-31). */}
          <div className="screen-head__tools">
            <Link className="link-btn" to="/routes/parkings">
              Места ›
            </Link>
          </div>
        </div>
      </header>

      {ready && data && log.data && timer.timer && (
        <TimerCard
          key={timer.timer.startedAt}
          timer={timer.timer}
          data={data}
          log={log.data}
          mainId={main.mainId}
          onDone={timer.stop}
        />
      )}

      {failed && <p className="error block">База не открылась: {failed}</p>}

      <div className="routes">{body}</div>
    </>
  )
}

/** Общее для обзора и пары: данные, имена точек, идёт ли замер и что открыть. */
type Context = {
  data: RoutesData
  log: LogData
  names: ReadonlyMap<string, string>
  running: boolean
  start: (routeId: string) => void
  open: (mode: Mode) => void
  newTrip: (routeId: string) => void
}

// ─── Обзор ─────────────────────────────────────────────────────────────────

/** Маршруты по парам с «Поехал» у каждого, точки — блоком ниже. */
function Overview({ ctx, onPair }: { ctx: Context; onPair: (pair: Pair) => void }) {
  const { data, open } = ctx
  const pairs = pairsOf(data.routes, data.points)
  const points = sortPoints(data.points)
  const routes = pairs.flatMap((pair) => pair.routes)
  const addPoint = () => open({ kind: 'point', draft: newPointDraft(data.points) })
  const addRoute = () => {
    const [first, second] = points
    open({ kind: 'route', draft: newRouteDraft(first?.id, second?.id) })
  }

  return (
    <>
      {routes.length === 0 ? (
        <section className="block home-empty">
          <p>Маршрутов пока нет.</p>
          <p className="muted">
            {points.length < 2
              ? 'Сначала заведите две точки — например, «Дом» и «Работа», — потом маршрут между ними.'
              : 'Точки есть — теперь заведите маршрут между ними: «Дом → Работа по МКАД».'}
          </p>
          <div className="row">
            {points.length < 2 ? (
              <button type="button" className="btn btn--primary" onClick={addPoint}>
                Добавить точку
              </button>
            ) : (
              <button type="button" className="btn btn--primary" onClick={addRoute}>
                Добавить маршрут
              </button>
            )}
          </div>
        </section>
      ) : (
        <div className="row row--wrap routes__add">
          <button type="button" className="btn btn--primary" onClick={() => ctx.newTrip(routes[0]?.id ?? '')}>
            Вписать поездку
          </button>
          <button type="button" className="btn" onClick={addRoute}>
            Добавить маршрут
          </button>
        </div>
      )}

      {pairs.length > 0 && (
        <Fold id="routes:pairs" title="По парам точек" summary={String(pairs.length)}>
          <p className="muted totals__note">Быстрый маршрут сверху. Тап по паре — сравнение по часу и дням.</p>
          {pairs.map((pair) => (
            <div key={pair.key} className="pair">
              <button type="button" className="pair__head" onClick={() => onPair(pair)}>
                <span className="car__name">{pair.title}</span>
                <span className="muted">сравнить ›</span>
              </button>
              <ul className="plain pair__routes">
                {rankRoutes(pair.routes, data.trips).map(({ route, stats }) => (
                  <li key={route.id} className="pair__route">
                    <span className="pair__name">
                      <span>{route.name}</span>
                      <span className="muted">{basisText(stats)}</span>
                    </span>
                    {!ctx.running && (
                      <button type="button" className="btn" onClick={() => ctx.start(route.id)}>
                        Поехал
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </Fold>
      )}

      {/* Точки заводят редко — блок свёрнут, пока его не открыли. */}
      <Fold id="routes:points" title="Точки" summary={String(points.length)} folded>
        {points.length === 0 && <p className="muted">Точек пока нет: «Дом», «Работа», «ТЦ Мега».</p>}
        <ul className="plain">
          {points.map((point) => (
            <li key={point.id}>
              <button
                type="button"
                className="car"
                onClick={() => open({ kind: 'point', draft: pointDraftOf(point), base: point })}
              >
                <span className="car__name">{point.name}</span>
                <span className="muted">{point.city}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="row">
          <button type="button" className="btn" onClick={addPoint}>
            Добавить точку
          </button>
        </div>
      </Fold>
    </>
  )
}

// ─── Пара точек ────────────────────────────────────────────────────────────

/** Сравнение маршрутов пары (Р-14): по возрастанию медианы, быстрый сверху. */
function PairView({ ctx, fromId, toId, onBack }: { ctx: Context; fromId: string; toId: string; onBack: () => void }) {
  const { data, open } = ctx
  const pair = pairsOf(data.routes, data.points).find((each) => each.fromId === fromId && each.toId === toId)
  const ranked = pair ? rankRoutes(pair.routes, data.trips) : []

  return (
    <>
      <div className="row">
        <button type="button" className="link-btn" onClick={onBack}>
          ‹ Все маршруты
        </button>
      </div>

      {!pair ? (
        <section className="block home-empty">
          <p>У этой пары точек маршрутов нет.</p>
        </section>
      ) : (
        <>
          <section className="block pair-view__head">
            <h2>{pair.title}</h2>
            <p className="muted">
              {ranked.length} {plural(ranked.length, ['маршрут', 'маршрута', 'маршрутов'])} — быстрый сверху, по
              медиане минут.
            </p>
            <div className="row row--wrap">
              <button type="button" className="btn btn--primary" onClick={() => ctx.newTrip(ranked[0]?.route.id ?? '')}>
                Вписать поездку
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => open({ kind: 'route', draft: newRouteDraft(fromId, toId) })}
              >
                Добавить маршрут
              </button>
            </div>
          </section>

          {ranked.map(({ route, stats }) => (
            <RouteBlock key={route.id} ctx={ctx} route={route} stats={stats} />
          ))}
        </>
      )}
    </>
  )
}

/** Маршрут в сравнении: медиана с основанием, разбивки, кнопки и поездки. */
function RouteBlock({ ctx, route, stats }: { ctx: Context; route: Route; stats: RouteStats }) {
  const { data, log, open } = ctx
  const trips = sortTrips(tripsOf(route.id, data.trips))
  const cars = new Map(log.cars.map((car) => [car.id, car.name]))

  return (
    <Fold id={`routes:route:${route.id}`} title={route.name} summary={stats.median === null ? 'поездок нет' : `${stats.median} мин`}>
      <p className="route__median">{basisText(stats)}</p>
      {stats.count > 0 && <p className="muted totals__note">{manualText(stats)}</p>}
      {route.note && <p className="muted totals__note">{route.note}</p>}

      <div className="row row--wrap">
        {!ctx.running && (
          <button type="button" className="btn btn--primary" onClick={() => ctx.start(route.id)}>
            Поехал
          </button>
        )}
        {route.link && (
          <a className="btn" href={route.link} target="_blank" rel="noopener noreferrer">
            Карта ↗
          </a>
        )}
        <button type="button" className="btn" onClick={() => open({ kind: 'route', draft: routeDraftOf(route), base: route })}>
          Править
        </button>
      </div>

      {stats.count > 0 && (
        <>
          <h3 className="totals__head">По часу выезда</h3>
          <table className="stats">
            <tbody>
              {stats.byHour.map((each) => (
                <tr key={each.hour}>
                  <td>{hourText(each.hour)}</td>
                  <td className="num">{each.median} мин</td>
                  <td className="num muted">{tripsCount(each.count)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <h3 className="totals__head">Будни и выходные</h3>
          <table className="stats">
            <tbody>
              <tr>
                <td>Будни</td>
                <td className="num num--text">{basisText(stats.weekdays)}</td>
              </tr>
              <tr>
                <td>Выходные</td>
                <td className="num num--text">{basisText(stats.weekend)}</td>
              </tr>
            </tbody>
          </table>

          <Fold id={`routes:trips:${route.id}`} title="Поездки" summary={String(trips.length)} sub folded>
            <ul className="plain entries">
              {trips.map((trip) => {
                const parts = [SOURCE_LABELS[trip.source] ?? trip.source]
                if (trip.carId) parts.push(cars.get(trip.carId) ?? MISSING_CAR)
                return (
                  <li key={trip.id}>
                    <button
                      type="button"
                      className={trip.note ? 'entry trip trip--noted' : 'entry trip'}
                      onClick={() => open({ kind: 'trip', draft: tripDraftOf(trip), base: trip })}
                    >
                      <span className="entry__top">
                        <span>
                          {formatDateLoose(trip.date)} · {trip.start}
                        </span>
                        <span className="entry__amount">{trip.minutes} мин</span>
                      </span>
                      <span className="muted">{parts.join(' · ')}</span>
                      {trip.note && <span className="trip__note">{trip.note}</span>}
                    </button>
                  </li>
                )
              })}
            </ul>
          </Fold>
        </>
      )}
    </Fold>
  )
}

// ─── Замер ─────────────────────────────────────────────────────────────────

/**
 * Карточка идущего замера (Р-13): маршрут и минуты в пути, «Приехал»
 * (отметка «замер»), «Вписать минуты» (по памяти — «вручную», Р-26),
 * «Выбросить». Дольше порога — «Приехал» нет: такие
 * минуты молча не сохраняются. Маршрут удалён на другом устройстве —
 * только «Выбросить».
 */
function TimerCard({
  timer,
  data,
  log,
  mainId,
  onDone,
}: {
  timer: Timer
  data: RoutesData
  log: LogData
  mainId: string | null
  onDone: () => void
}) {
  const now = useNow(true)
  const [typing, setTyping] = useState<string | null>(null)
  const [tried, setTried] = useState(false)
  const [carId, setCarId] = useState(() => defaultCarId(log.cars, log.entries, mainId) ?? '')
  const [error, setError] = useState('')
  const { busy, once } = useOnce()
  // Id поездки — один на карточку: повтор после сбоя перепишет ту же.
  const [newId] = useState(ulid)

  const route = routeAlive(timer.routeId, data.routes, data.points)
  const minutes = timerMinutes(timer, now)
  const overdue = timerOverdue(timer, now)
  const active = activeCars(log.cars)

  async function save(value: number, source: Trip['source']) {
    if (!route) return
    setError('')
    try {
      await once(async () => {
        await db.put('trips', tripFromTimer(timer, value, source, carId || null, newId, nowIso()))
        onDone()
      })
    } catch (failure) {
      setError(notSaved(failure))
    }
  }

  function saveTyped() {
    setTried(true)
    const value = parseMinutes(typing ?? '')
    if (value !== null) void save(value, 'manual')
  }

  return (
    <section className="block panel timer">
      <p className="timer__title">Замер{route ? ` · ${routeTitle(route, pointNames(data.points))}` : ''}</p>
      {!route ? (
        <p className="warning">Маршрут удалён — поездку некуда сохранить.</p>
      ) : (
        <>
          <p>
            <span className="timer__minutes">{minutes} мин</span> в пути — выехали в {timerStart(timer).start}
            {timerStart(timer).date !== today() && `, ${formatDateLoose(timerStart(timer).date)}`}
          </p>
          {overdue && (
            <p className="warning">
              Замер идёт больше {TIMER_LIMIT_TEXT} — похоже, «Приехал» не нажали. Впишите минуты сами или выбросьте замер.
            </p>
          )}
          {active.length > 0 && (
            <label className="field">
              <span>Машина</span>
              <select name="timer-car" value={carId} onChange={(event) => setCarId(event.target.value)}>
                <option value="">без машины</option>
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

      {route && typing !== null ? (
        <form
          className="form"
          onSubmit={(event) => {
            event.preventDefault()
            saveTyped()
          }}
        >
          <label className="field">
            <span>Минут в пути</span>
            <input
              name="timer-minutes"
              value={typing}
              inputMode="numeric"
              autoComplete="off"
              onChange={(event) => setTyping(event.target.value)}
            />
          </label>
          {tried && parseMinutes(typing) === null && <p className="error">{MINUTES_ERROR}</p>}
          <div className="form__actions row--wrap">
            <button type="button" className="btn" onClick={() => setTyping(null)}>
              Отмена
            </button>
            <button type="submit" className="btn btn--primary" disabled={busy}>
              Сохранить
            </button>
          </div>
        </form>
      ) : (
        <div className="row row--wrap">
          {route && !overdue && (
            <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void save(minutes, 'timer')}>
              Приехал
            </button>
          )}
          {route && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setTried(false)
                setTyping(overdue ? '' : String(minutes))
              }}
            >
              Вписать минуты
            </button>
          )}
          <button type="button" className="btn btn--danger" disabled={busy} onClick={onDone}>
            Выбросить
          </button>
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  )
}

/** Строка о замере на «Главной»: идёт — со ссылкой на «Маршруты». */
export function TimerLine() {
  const { timer, known } = useTimer()
  const { data } = useRoutes()
  const now = useNow(timer !== null)
  if (!known || !timer || !data) return null
  const route = routeAlive(timer.routeId, data.routes, data.points)
  return (
    <section className="block panel timer-line">
      <span>
        {route
          ? `Идёт замер: ${routeTitle(route, pointNames(data.points))}, ${timerMinutes(timer, now)} мин в пути.`
          : 'Идёт замер, но маршрут удалён.'}
      </span>
      <Link className="link-btn" to="/routes">
        На «Маршруты»
      </Link>
    </section>
  )
}

// ─── Формы ─────────────────────────────────────────────────────────────────

/** Ошибки формы — после первого «Сохранить»: на пустой форме кричать незачем. */
function Errors({ list }: { list: readonly string[] }) {
  return list.map((each) => (
    <p key={each} className="error">
      {each}
    </p>
  ))
}

/*
 * Запись в формах ниже — одна за раз (`useOnce`, Я-49 «FamilyCore»), а id
 * новой записи — один на открытую форму: «Сохранить» после сбоя перепишет
 * ту же запись, а не заведёт вторую. Правка пишет только изменённое — поверх
 * свежей записи (`useEdited`, Р-49).
 */

/** Имена полей в ответе формы — слова её подписей. */
const POINT_NAMES: FieldNames<Point> = { name: 'имя', city: 'город' }

const ROUTE_NAMES: FieldNames<Route> = {
  fromId: 'откуда',
  toId: 'куда',
  name: 'имя',
  link: 'ссылка на Яндекс Карты',
  note: 'заметка',
}

const TRIP_NAMES: FieldNames<Trip> = {
  routeId: 'маршрут',
  date: 'дата',
  start: 'время выезда',
  minutes: 'минут в пути',
  carId: 'машина',
  note: 'заметка',
}

/**
 * Форма точки: имя и город; город новой — из последней заведённой. Точку
 * из маршрутов и у мест любого вида не удалить — сначала маршруты и места.
 * Имя меняется везде: маршруты и места ссылаются на точку по id.
 */
function PointForm({
  mode,
  data,
  onChange,
  onDone,
}: {
  mode: { kind: 'point'; draft: PointDraft; base?: Point }
  data: RoutesData
  onChange: (mode: Mode) => void
  onDone: () => void
}) {
  const [tried, setTried] = useState(false)
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState('')
  const { busy, once } = useOnce()
  const [newId] = useState(ulid)
  const edit = useEdited('points', mode.base, mode.draft)
  const build = (draft: PointDraft) => buildPoint(draft, edit.opened, newId, nowIso())
  const result = build(mode.draft)
  // Удаляют живую точку, а не открытую: удалённой в другом окне кнопка ни к чему.
  const live = data.points.find((point) => point.id === mode.base?.id)
  const block = live ? pointDeleteBlock(live.id, data.routes, data.parkings) : null

  /** `null` — форме есть что сказать, она остаётся. */
  async function run(work: () => Promise<unknown>) {
    setError('')
    try {
      await once(async () => {
        if ((await work()) !== null) onDone()
      })
    } catch (failure) {
      setError(notSaved(failure))
    }
  }

  function save(revive = false) {
    setTried(true)
    edit.forget()
    if (!result.ok) return
    const clean = build(edit.start)
    void run(() => edit.save(result.point, { untouched: clean.ok ? clean.point : undefined, revive }))
  }

  const field = (key: keyof PointDraft) => (event: { target: { value: string } }) =>
    onChange({ ...mode, draft: { ...mode.draft, [key]: event.target.value } })

  return (
    <form
      className="form entry-form"
      onSubmit={(event) => {
        event.preventDefault()
        save()
      }}
    >
      <h2 className="entry-form__title">{mode.base ?'Точка' : 'Новая точка'}</h2>
      <label className="field">
        <span>Имя</span>
        <input name="point-name" value={mode.draft.name} autoComplete="off" placeholder="Дом" onChange={field('name')} />
      </label>
      <label className="field">
        <span>Город</span>
        <input name="point-city" value={mode.draft.city} autoComplete="off" placeholder="Москва" onChange={field('city')} />
      </label>

      {tried && !result.ok && <Errors list={result.errors} />}
      {error && <p className="error">{error}</p>}
      <EditedNote result={edit.result} names={POINT_NAMES} onRevive={() => save(true)} onClose={() => edit.close(onDone)} />

      {asking && live ? (
        <div className="panel confirm">
          {block ? (
            <>
              <p>{block}</p>
              <p className="muted">Удалить можно точку, которой нет ни в маршрутах «откуда» или «куда», ни у мест.</p>
              <div className="row">
                <button type="button" className="btn" onClick={() => setAsking(false)}>
                  Понятно
                </button>
              </div>
            </>
          ) : (
            <>
              <p>Удалить точку «{live.name}»?</p>
              <div className="row">
                <button
                  type="button"
                  className="btn btn--danger"
                  disabled={busy}
                  onClick={() => void run(() => db.remove('points', live.id))}
                >
                  Удалить
                </button>
                <button type="button" className="btn" onClick={() => setAsking(false)}>
                  Отмена
                </button>
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="form__actions row--wrap">
          {live && (
            <button type="button" className="btn btn--danger" onClick={() => setAsking(true)}>
              Удалить
            </button>
          )}
          <button type="button" className="btn" onClick={onDone}>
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
 * Форма маршрута: откуда и куда — из своих точек, имя; ссылка на Яндекс
 * Карты и заметка — по желанию. Удаление уносит и поездки маршрута — после
 * вопроса с их числом.
 */
function RouteForm({
  mode,
  data,
  onChange,
  onDone,
}: {
  mode: { kind: 'route'; draft: RouteDraft; base?: Route }
  data: RoutesData
  onChange: (mode: Mode) => void
  onDone: () => void
}) {
  const [tried, setTried] = useState(false)
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState('')
  const { busy, once } = useOnce()
  const [newId] = useState(ulid)
  const edit = useEdited('routes', mode.base, mode.draft)
  const build = (draft: RouteDraft) => buildRoute(draft, edit.opened, newId, nowIso())
  const result = build(mode.draft)
  const points = sortPoints(data.points)
  // Удаляют живой маршрут, а не открытый: удалённому в другом окне кнопка ни к чему.
  const live = data.routes.find((route) => route.id === mode.base?.id)
  const count = live ? tripsOf(live.id, data.trips).length : 0
  const paired = [mode.draft.fromId, mode.draft.toId].every((id) => points.some((point) => point.id === id))

  /** `null` — форме есть что сказать, она остаётся. */
  async function run(work: () => Promise<unknown>) {
    setError('')
    try {
      await once(async () => {
        if ((await work()) !== null) onDone()
      })
    } catch (failure) {
      setError(notSaved(failure))
    }
  }

  function save(revive = false) {
    setTried(true)
    edit.forget()
    if (!result.ok) return
    const clean = build(edit.start)
    void run(() =>
      edit.save(result.route, { untouched: clean.ok ? clean.route : undefined, together: ROUTE_TOGETHER, revive }),
    )
  }

  function remove(route: Route) {
    void run(async () => {
      // Поездки — из базы, а не с экрана: могли приехать синхронизацией только что.
      const marked = routeDeletion(route, await db.getByIndex('trips', 'routeId', route.id))
      await db.putMany('trips', marked.trips)
      await db.put('routes', marked.route)
    })
  }

  const field = (key: keyof RouteDraft) => (event: { target: { value: string } }) =>
    onChange({ ...mode, draft: { ...mode.draft, [key]: event.target.value } })

  const pointSelect = (key: 'fromId' | 'toId', label: string) => (
    <label className="field">
      <span>{label}</span>
      <select name={key === 'fromId' ? 'route-from' : 'route-to'} value={mode.draft[key]} onChange={field(key)}>
        <option value="">выберите точку</option>
        {points.map((point) => (
          <option key={point.id} value={point.id}>
            {point.name}
          </option>
        ))}
      </select>
    </label>
  )

  return (
    <form
      className="form entry-form"
      onSubmit={(event) => {
        event.preventDefault()
        save()
      }}
    >
      <h2 className="entry-form__title">{mode.base ?'Маршрут' : 'Новый маршрут'}</h2>
      {points.length < 2 && <p className="warning">Для маршрута нужны две точки — сначала заведите их в «Точках».</p>}
      {pointSelect('fromId', 'Откуда')}
      {pointSelect('toId', 'Куда')}
      <label className="field">
        <span>Имя</span>
        <input name="route-name" value={mode.draft.name} autoComplete="off" placeholder="по МКАД" onChange={field('name')} />
      </label>
      <label className="field">
        <span>Ссылка на Яндекс Карты — по желанию</span>
        <input name="route-link" value={mode.draft.link} inputMode="url" autoComplete="off" onChange={field('link')} />
      </label>
      <label className="field">
        <span>Заметка — по желанию</span>
        <textarea name="route-note" rows={2} value={mode.draft.note} onChange={field('note')} />
      </label>

      {tried && !result.ok && <Errors list={result.errors} />}
      {error && <p className="error">{error}</p>}
      <EditedNote
        result={edit.result}
        names={ROUTE_NAMES}
        // Удалили и точку — возвращать маршрут не к чему.
        onRevive={paired ? () => save(true) : undefined}
        onClose={() => edit.close(onDone)}
      />

      {asking && live ? (
        <div className="panel confirm">
          {count === 0 ? (
            <p>Удалить маршрут «{live.name}»?</p>
          ) : (
            <p>
              Вместе с маршрутом «{live.name}» {plural(count, ['удалится', 'удалятся', 'удалятся'])} {tripsCount(count)} — и
              на других устройствах после синхронизации. {UNDO_HINT}
            </p>
          )}
          <div className="row row--wrap">
            <button type="button" className="btn btn--danger" disabled={busy} onClick={() => remove(live)}>
              {count === 0 ? 'Удалить' : 'Удалить с поездками'}
            </button>
            <button type="button" className="btn" onClick={() => setAsking(false)}>
              Отмена
            </button>
          </div>
        </div>
      ) : (
        <div className="form__actions row--wrap">
          {live && (
            <button type="button" className="btn btn--danger" onClick={() => setAsking(true)}>
              Удалить
            </button>
          )}
          <button type="button" className="btn" onClick={onDone}>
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
 * Форма поездки — новой вручную и правки, одна и та же: маршрут, дата
 * (сегодня), время выезда, минуты, машина, заметка. Машин нет — поля
 * машины нет. Машина поездки, ушедшая в архив или ещё не приехавшая,
 * остаётся в выборе: иначе правка молча убрала бы её.
 */
function TripForm({
  initial,
  base,
  data,
  cars,
  onDone,
}: {
  initial: TripDraft
  base?: Trip
  data: RoutesData
  cars: readonly Car[]
  onDone: () => void
}) {
  const [draft, setDraft] = useState(initial)
  const [tried, setTried] = useState(false)
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState('')
  const { busy, once } = useOnce()
  const [newId] = useState(ulid)
  const edit = useEdited('trips', base, draft)
  const build = (from: TripDraft) => buildTrip(from, edit.opened, newId, nowIso())
  const result = build(draft)
  const year = useYearAsk(result.ok ? [{ value: draft.date, was: edit.opened?.date, use: 'past' }] : [])
  const names = pointNames(data.points)

  const routes = pairsOf(data.routes, data.points)
    .flatMap((pair) => pair.routes)
    .map((route) => ({ id: route.id, name: routeTitle(route, names) }))
  if (draft.routeId !== '' && !routes.some((route) => route.id === draft.routeId)) {
    routes.push({ id: draft.routeId, name: 'маршрут не найден' })
  }

  const carOptions = activeCars(cars).map((car) => ({ id: car.id, name: car.name }))
  if (draft.carId !== '' && !carOptions.some((option) => option.id === draft.carId)) {
    const car = cars.find((each) => each.id === draft.carId && !each.deleted)
    carOptions.push({ id: draft.carId, name: car ? `${car.name} — в архиве` : MISSING_CAR })
  }

  /** `null` — форме есть что сказать, она остаётся. */
  async function run(work: () => Promise<unknown>) {
    setError('')
    try {
      await once(async () => {
        if ((await work()) !== null) onDone()
      })
    } catch (failure) {
      setError(notSaved(failure))
    }
  }

  function save(revive = false) {
    setTried(true)
    edit.forget()
    if (!result.ok || !year.passes()) return
    const clean = build(edit.start)
    void run(() => edit.save(result.trip, { untouched: clean.ok ? clean.trip : undefined, revive }))
  }

  const text = (key: keyof TripDraft) => (event: { target: { value: string } }) =>
    setDraft({ ...draft, [key]: event.target.value })

  return (
    <form
      className="form entry-form"
      onSubmit={(event) => {
        event.preventDefault()
        save()
      }}
    >
      <h2 className="entry-form__title">{base ? `Поездка · ${SOURCE_LABELS[base.source] ?? base.source}` : 'Поездка вручную'}</h2>
      <label className="field">
        <span>Маршрут</span>
        <select name="trip-route" value={draft.routeId} onChange={text('routeId')}>
          {draft.routeId === '' && <option value="">выберите маршрут</option>}
          {routes.map((route) => (
            <option key={route.id} value={route.id}>
              {route.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Дата</span>
        <input type="date" name="trip-date" value={draft.date} onChange={text('date')} />
      </label>
      <label className="field">
        <span>Время выезда</span>
        <input type="time" name="trip-start" value={draft.start} onChange={text('start')} />
      </label>
      <label className="field">
        <span>Минут в пути</span>
        <input name="trip-minutes" value={draft.minutes} inputMode="numeric" autoComplete="off" onChange={text('minutes')} />
      </label>
      {carOptions.length > 0 && (
        <label className="field">
          <span>Машина</span>
          <select name="trip-car" value={draft.carId} onChange={text('carId')}>
            <option value="">без машины</option>
            {carOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="field">
        <span>Заметка — почему дольше обычного</span>
        <textarea name="trip-note" rows={2} value={draft.note} placeholder="ливень, авария на въезде" onChange={text('note')} />
      </label>

      {tried && !result.ok && <Errors list={result.errors} />}
      {error && <p className="error">{error}</p>}
      <EditedNote
        result={edit.result}
        names={TRIP_NAMES}
        // Удалили и маршрут — возвращать поездку не к чему.
        onRevive={routeAlive(draft.routeId, data.routes, data.points) ? () => save(true) : undefined}
        onClose={() => edit.close(onDone)}
      />
      {!asking && year.question}

      {asking && base ? (
        <div className="panel confirm">
          <p>Удалить поездку? {UNDO_HINT}</p>
          <div className="row">
            <button
              type="button"
              className="btn btn--danger"
              disabled={busy}
              onClick={() => void run(() => db.remove('trips', base.id))}
            >
              Удалить
            </button>
            <button type="button" className="btn" onClick={() => setAsking(false)}>
              Отмена
            </button>
          </div>
        </div>
      ) : (
        <div className="form__actions row--wrap">
          {base && (
            <button type="button" className="btn btn--danger" onClick={() => setAsking(true)}>
              Удалить
            </button>
          )}
          <button type="button" className="btn" onClick={onDone}>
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
