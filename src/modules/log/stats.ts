/**
 * Расчёты журнала (Р-07, Р-08, Р-23, Р-35): км с прошлой заправки и рост цены —
 * для строки заправки; цена километра, траты по видам, средний расход и
 * АЗС подешевле — для блока «Итоги» над журналом. Какие показания одометра
 * берутся и пробег по ним — `odometer.ts`.
 *
 * Ничего из этого не хранится (Р-09): всё считается при показе из живых
 * записей, и правка или удаление старой записи сразу меняет числа после
 * неё. Каждое число отдаётся вместе с основанием — по скольким записям
 * оно посчитано.
 *
 * Чистые функции, без React и без базы.
 */

import type { Entry, EntryKind } from '../../app/model.ts'
import {
  addMonths,
  inPeriod,
  isDateStr,
  lastDayOf,
  monthOf,
  plural,
  type DateStr,
  type Period,
} from '../../shared/core/dates.ts'
import { KINDS } from './entries.ts'
import { filterEntries, totalsRange, type LogFilter } from './filter.ts'
import { formatMoney, formatNumber, round2 } from './numbers.ts'
import { odometerIn, odometersOf, readingDay, type Odometer } from './odometer.ts'

/**
 * Название топлива или АЗС для сравнения: без пробелов по краям и без
 * регистра — «аи-95 » и «АИ-95» одно топливо, а «95» и «АИ-95» — разные.
 */
export function nameKey(name: string | undefined): string {
  return (name ?? '').trim().toLowerCase()
}

/** По времени: по дате, в один день — по внесению (id — ULID). Обратно `sortEntries`. */
export function byTime(a: Entry, b: Entry): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

export function isNumber(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

// ─── Строка заправки ───────────────────────────────────────────────────────

export type FuelNote = {
  /**
   * Км с прошлой заправки этой машины, чьё показание взято (`odometer.ts`).
   * Меньше нуля — одометр меньше прошлого: новый щиток или опечатка. Null —
   * у этой заправки показания нет, прошлой со взятым нет или показание не
   * сходится с соседними в большую сторону.
   */
  km: number | null
  /**
   * Рост цены литра к прошлой заправке того же топлива любой машины, %
   * (Р-07). Ноль — цены равны. Null — нет цены, нет топлива или не с чем
   * сравнить.
   */
  priceChange: number | null
}

/**
 * Км с прошлой и рост цены для каждой живой заправки — по её id. Проходов
 * два: цена — по порядку внесения, км — по порядку показаний. Одним
 * порядком их не заменить: с записью без пробега посередине дня «по
 * километрам, а нет их — по id» противоречит сам себе.
 */
export function fuelNotes(
  entries: readonly Entry[],
  odometers: ReadonlyMap<string, Odometer> = odometersOf(entries),
): Map<string, FuelNote> {
  const notes = new Map<string, FuelNote>()
  const lastPrice = new Map<string, number>()
  const fuels = entries.filter((entry) => !entry.deleted && entry.kind === 'fuel').sort(byTime)

  for (const entry of fuels) {
    const fuel = nameKey(entry.fuel)
    const previous = fuel ? lastPrice.get(fuel) : undefined
    let priceChange: number | null = null
    if (isNumber(entry.price) && previous !== undefined && previous > 0) {
      // Цены — в копейках: равные до копейки — «без изменений», а не «+0 %».
      priceChange = round2(entry.price) === round2(previous) ? 0 : ((entry.price - previous) / previous) * 100
    }

    notes.set(entry.id, { km: null, priceChange })
    if (fuel && isNumber(entry.price)) lastPrice.set(fuel, entry.price)
  }

  for (const { all, suspects } of odometers.values()) {
    let before: number | undefined
    for (const reading of all) {
      const note = notes.get(reading.id)
      if (!note) continue
      const km = before === undefined ? null : reading.km - before
      if (!suspects.has(reading.id)) {
        note.km = km
        before = reading.km
      } else if (km !== null && km < 0) {
        // Лишние километры непринятого не показываются, «меньше прошлого» — подсказка, что не так.
        note.km = km
      }
    }
  }
  return notes
}

/** `цена +2,1 %`, `цена −0,5 %`, `цена без изменений`. */
export function priceChangeText(change: number): string {
  return `цена ${changeText(change)}`
}

/** `+2,1 %`, `−0,5 %`, `без изменений`. Меньше десятой — сотыми, чтобы не вышло «+0 %». */
export function changeText(change: number): string {
  if (change === 0) return 'без изменений'
  const digits = Math.abs(change) < 0.1 ? 2 : 1
  // Неразрывный пробел: число не отрывается от «%» на узком экране.
  return `${change > 0 ? '+' : '−'}${formatNumber(Math.abs(change), digits)} %`
}

/** Строка под заправкой: `+600 км с прошлой · цена +2,1 %`. Нечего сказать — пусто. */
export function fuelNoteText(note: FuelNote | undefined): string {
  if (!note) return ''
  const parts: string[] = []
  if (note.km !== null) {
    parts.push(note.km < 0 ? 'одометр меньше прошлого' : `+${formatNumber(note.km, 0)} км с прошлой`)
  }
  if (note.priceChange !== null) parts.push(priceChangeText(note.priceChange))
  return parts.join(' · ')
}

// ─── Итоги периода ─────────────────────────────────────────────────────────

/** Дни отрезка: от начального показания до конечного. */
export type Span = {
  from: DateStr
  to: DateStr
  /** Начальное показание — раньше периода. */
  early: boolean
}

/**
 * Из чего складывается цена километра у одной машины (Р-35): деньги и
 * километры — с одного отрезка между двумя показаниями одометра.
 */
export type KmCost = {
  /** Null — взятых показаний меньше двух: отрезка нет. */
  span: Span | null
  /** Пробег по отрезку. Ноль — тоже «мало данных», но число остаётся для основания. */
  distance: number | null
  /** Внутри отрезка меняли щиток: километров на стыке в пробеге нет, деньги — есть (Р-32). */
  reset: boolean
  /** Деньги заправок отрезка — без записи, с которой начат отсчёт. */
  fuelMoney: number
  /** Деньги всех записей отрезка, штрафы тоже, — без той же записи. */
  allMoney: number
  /** Записей отрезка вместе с начальной; отрезка нет — записей периода. */
  records: number
  /** Из них со взятым показанием одометра (`odometer.ts`). */
  withOdometer: number
}

/** Цена километра и расход у одной машины за период. */
export type CarStats = KmCost & {
  carId: string
  /** Записей периода с показанием, которое не сходится с соседними и не взято. */
  suspects: number
  /** Среднее введённого расхода, л/100 км (Р-05). Null — ни разу не введён. */
  consumption: { average: number; count: number } | null
}

export type KindTotal = { kind: EntryKind; amount: number; count: number }

export type PeriodStats = {
  /** Записей за период по отбору машины. */
  records: number
  total: number
  /** Только виды, у которых есть записи, — в порядке `KINDS`. */
  kinds: KindTotal[]
  /** По машине на строку: у которых есть записи в периоде, в порядке заведения. */
  cars: CarStats[]
}

/**
 * Цена километра машины за период — одна на «Итоги» и срез (Р-35). `own` —
 * все живые записи машины, а не только периода: отрезок начинается раньше.
 *
 * Отрезок — всё после начального показания и до конечного включительно.
 * Запись без взятого показания в свой день стоит до всех показаний: в день
 * начала — не входит, в день конца — входит. Так соседние периоды не теряют
 * трату и не считают её дважды. С испорченной датой места в порядке нет.
 */
export function kmCostOf(own: readonly Entry[], odometer: Odometer | undefined, range: Period | null): KmCost {
  const { segment, distance, reset, taken } = odometerIn(odometer, range)
  const start = segment?.[0]
  const end = segment?.at(-1)
  if (!segment || !start || !end) {
    const inside = range === null ? own : own.filter((entry) => inPeriod(entry.date, range))
    return { span: null, distance, reset, fuelMoney: 0, allMoney: 0, records: inside.length, withOdometer: taken }
  }

  const readings = new Set(segment.map((reading) => reading.id))
  const within = own.filter(
    (entry) =>
      entry.id !== start.id &&
      (readings.has(entry.id) || (isDateStr(entry.date) && entry.date > start.date && entry.date <= end.date)),
  )
  return {
    span: { from: start.date, to: end.date, early: range !== null && start.date < range.from },
    distance,
    reset,
    fuelMoney: sum(within.filter((entry) => entry.kind === 'fuel')),
    allMoney: sum(within),
    records: within.length + 1,
    withOdometer: segment.length,
  }
}

/**
 * Итоги за период из отбора: машина и период, вид записи не действует —
 * итоги про машину и период (Р-23). Деньги итогов и траты по видам — за
 * период, цена километра — за отрезок (`kmCostOf`). `day` — сегодня: идущий
 * год считается по него (`totalsRange`).
 */
export function periodStats(entries: readonly Entry[], filter: LogFilter, day: DateStr): PeriodStats {
  const range = totalsRange(filter.period, day)
  // По всему журналу, а не по показанному: соседнее показание бывает за периодом.
  const odometers = odometersOf(entries)
  const shown = filterEntries(entries, { ...filter, kind: null }, range)

  const kinds: KindTotal[] = KINDS.map((kind) => {
    const own = shown.filter((entry) => entry.kind === kind)
    return { kind, amount: sum(own), count: own.length }
  }).filter((each) => each.count > 0)

  const carIds = [...new Set(shown.map((entry) => entry.carId))].sort()
  const cars = carIds.map((carId): CarStats => {
    const own = entries.filter((entry) => !entry.deleted && entry.carId === carId)
    const fuels = shown.filter((entry) => entry.carId === carId && entry.kind === 'fuel')
    const consumption = fuels.map((entry) => entry.consumption).filter(isNumber)
    const odometer = odometers.get(carId)
    return {
      ...kmCostOf(own, odometer, range),
      carId,
      suspects: odometerIn(odometer, range).suspects,
      consumption:
        consumption.length === 0
          ? null
          : { average: consumption.reduce((a, b) => a + b, 0) / consumption.length, count: consumption.length },
    }
  })

  return { records: shown.length, total: sum(shown), kinds, cars }
}

/** Деньги записей до копейки; запись без числа суммы — ноль. */
export function sum(entries: readonly Entry[]): number {
  return round2(entries.reduce((total, entry) => total + (isNumber(entry.amount) ? entry.amount : 0), 0))
}

/** Цена километра. Null — «мало данных»: пробега нет или он нулевой. */
export function perKm(money: number, distance: number | null): number | null {
  return distance === null || distance <= 0 ? null : money / distance
}

/** `4,20 ₽/км` или `мало данных`. */
export function perKmText(money: number, distance: number | null, currency: string): string {
  const value = perKm(money, distance)
  return value === null ? 'мало данных' : `${formatMoney(value, currency)}/км`
}

/** Подпись, когда отрезок начинается раньше периода: деньги цены — не траты периода. */
export const EARLY_TEXT = 'считается от прошлого показания одометра — деньги за тот же путь'

/** Подпись, когда внутри отрезка меняли щиток (Р-40). «Похоже» — приложение судит по показаниям. */
export const RESET_TEXT = 'похоже, за это время меняли щиток: километры на стыке неизвестны, цена может быть завышена'

/** Оговорки под ценой километра — по порядку. Цены нет — и оговаривать нечего. */
export function kmCostNotes(stats: KmCost): string[] {
  if (perKm(stats.allMoney, stats.distance) === null) return []
  return [stats.span?.early ? EARLY_TEXT : '', stats.reset ? RESET_TEXT : ''].filter(Boolean)
}

/** Дни отрезка: `с 01.07 по 02.10`; год — когда он не как у дня `day`. */
export function spanText(span: Span, day: DateStr): string {
  return `с ${readingDay(span.from, day)} по ${readingDay(span.to, day)}`
}

/** Основание цены километра на день `day`: `пробег 1 240 км с 28.09 по 20.10, по 4 записям из 7`. */
export function basisText(stats: KmCost, day: DateStr): string {
  const parts: string[] = []
  if (stats.distance !== null && stats.span) parts.push(`пробег ${formatNumber(stats.distance, 0)} км ${spanText(stats.span, day)}`)
  const n = stats.withOdometer
  parts.push(`по ${n} ${plural(n, ['записи', 'записям', 'записям'])} из ${stats.records}`)
  return parts.join(', ')
}

/** `7,8 л/100 км по 3 заправкам`. */
export function consumptionText(consumption: { average: number; count: number }): string {
  const n = consumption.count
  return `${formatNumber(consumption.average, 1)} л/100 км по ${n} ${plural(n, ['заправке', 'заправкам', 'заправкам'])}`
}

// ─── АЗС подешевле ─────────────────────────────────────────────────────────

/** За сколько последних месяцев сравниваются АЗС (Р-23). */
export const CHEAP_MONTHS = 6

/** `за последние 6 месяцев` — из константы, а не цифрой в тексте. */
export const CHEAP_SPAN = `за последние ${CHEAP_MONTHS} ${plural(CHEAP_MONTHS, ['месяц', 'месяца', 'месяцев'])}`

/**
 * С какого дня считаются АЗС: тот же день `CHEAP_MONTHS` месяцев назад;
 * нет такого дня в месяце — последний день месяца.
 */
export function cheapSince(today: DateStr): DateStr {
  const month = addMonths(monthOf(today), -CHEAP_MONTHS)
  const day = Math.min(Number(today.slice(8, 10)), Number(lastDayOf(month).slice(8, 10)))
  return `${month}-${String(day).padStart(2, '0')}`
}

export type StationPrice = {
  /** Как написано в последней заправке на этой АЗС. */
  name: string
  /** Средняя цена литра: сумма ÷ литры. */
  price: number
  count: number
}

export type FuelStations = { fuel: string; count: number; stations: StationPrice[] }

/**
 * АЗС подешевле: за `CHEAP_MONTHS` месяцев до сегодня, по всем машинам —
 * отбору не следует (Р-23). Для каждого топлива АЗС от дешёвой к дорогой;
 * топливо, на котором заправлялись чаще, — выше. Заправки без АЗС, без
 * топлива или без литров не входят.
 */
export function cheapStations(entries: readonly Entry[], today: DateStr): FuelStations[] {
  const range: Period = { from: cheapSince(today), to: today }
  type Station = { name: string; amount: number; liters: number; count: number }
  const fuels = new Map<string, { fuel: string; count: number; stations: Map<string, Station> }>()

  // По времени: название АЗС и топлива берётся из последней заправки.
  for (const entry of [...entries].sort(byTime)) {
    if (entry.deleted || entry.kind !== 'fuel' || !inPeriod(entry.date, range)) continue
    const fuelKey = nameKey(entry.fuel)
    const stationKey = nameKey(entry.station)
    if (!fuelKey || !stationKey || !isNumber(entry.liters) || entry.liters <= 0 || !isNumber(entry.amount)) continue

    const group = fuels.get(fuelKey) ?? { fuel: '', count: 0, stations: new Map<string, Station>() }
    group.fuel = (entry.fuel ?? '').trim()
    group.count += 1
    const station = group.stations.get(stationKey) ?? { name: '', amount: 0, liters: 0, count: 0 }
    station.name = (entry.station ?? '').trim()
    station.amount += entry.amount
    station.liters += entry.liters
    station.count += 1
    group.stations.set(stationKey, station)
    fuels.set(fuelKey, group)
  }

  return [...fuels.values()]
    .map((group) => ({
      fuel: group.fuel,
      count: group.count,
      stations: [...group.stations.values()]
        .map((station) => ({ name: station.name, price: station.amount / station.liters, count: station.count }))
        .sort((a, b) => a.price - b.price || a.name.localeCompare(b.name, 'ru')),
    }))
    .sort((a, b) => b.count - a.count || a.fuel.localeCompare(b.fuel, 'ru'))
}

/** `3 заправки`. */
export function fillsCount(count: number): string {
  return `${count} ${plural(count, ['заправка', 'заправки', 'заправок'])}`
}
