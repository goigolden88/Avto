/**
 * Итог года (Р-37) — подраздел «Год по месяцам» в «Итогах» при отборе «Год»:
 * цена километра по месяцам, подорожание литра в деньгах, сколько сберегла бы
 * самая дешёвая АЗС, самые крупные траты и прошлый год рядом.
 *
 * Своего правила у цены километра нет: на каждый месяц берётся та же
 * функция, что у «Итогов» (`kmCostOf`, Р-35), — тап по столбцу открывает
 * месяц с той же ценой. Не хранится ничего (Р-09).
 *
 * Чистые функции, без React и без базы.
 */

import type { Entry } from '../../app/model.ts'
import {
  formatDateLong,
  formatMonth,
  monthName,
  monthOf,
  monthPeriod,
  monthsOf,
  plural,
  type DateStr,
  type MonthStr,
} from '../../shared/core/dates.ts'
import { KIND_LABELS } from './entries.ts'
import { filterEntries, totalsRange } from './filter.ts'
import { formatMoney, formatNumber, round2 } from './numbers.ts'
import { odometersOf } from './odometer.ts'
import { basisText, byTime, changeText, fillsCount, isNumber, kmCostOf, nameKey, perKm, perKmText, sum, type KmCost } from './stats.ts'

// ─── Цена километра по месяцам ─────────────────────────────────────────────

/** С меньшим числом месяцев с ценой графика нет: по двум столбцам не видно, куда идёт. */
export const MIN_MONTHS = 3

export type MonthCost = {
  month: MonthStr
  /** «Всё» за километр. Null — мало данных, записей нет или месяц не наступил. */
  price: number | null
  cost: KmCost
  /** Месяц ещё не наступил. */
  future: boolean
}

/** Двенадцать месяцев года у машины; `day` — сегодня. */
export function monthCosts(entries: readonly Entry[], carId: string, year: number, day: DateStr): MonthCost[] {
  const own = entries.filter((entry) => !entry.deleted && entry.carId === carId)
  const odometer = odometersOf(own).get(carId)
  return monthsOf(year).map((month) => {
    const cost = kmCostOf(own, odometer, monthPeriod(month))
    const future = month > monthOf(day)
    return { month, cost, future, price: future ? null : perKm(cost.allMoney, cost.distance) }
  })
}

/** Сколько месяцев с ценой — хватает ли на график (`MIN_MONTHS`). */
export function pricedMonths(months: readonly MonthCost[]): number {
  return months.filter((each) => each.price !== null).length
}

/** Подсказка столбца: месяц, цена и основание — теми же словами, что в «Итогах» месяца. */
export function monthTitle({ month, cost, future, price }: MonthCost, currency: string, day: DateStr): string {
  const name = formatMonth(month)
  if (future) return `${name}: ещё не наступил`
  if (cost.records === 0) return `${name}: записей нет`
  if (price === null) return `${name}: мало данных, ${basisText(cost, day)}`
  return `${name}: всё ${perKmText(cost.allMoney, cost.distance, currency)}, ${basisText(cost, day)}`
}

/** Вместо графика, когда месяцев с ценой мало. */
export function fewMonthsText(priced: number): string {
  return `По месяцам пока мало данных: месяцев с ценой километра — ${priced}, для графика нужно ${MIN_MONTHS}.`
}

// ─── Литр ──────────────────────────────────────────────────────────────────

/** Как за год изменилась средняя цена литра одного топлива. */
export type LiterChange = {
  /** Как написано в последней заправке. */
  fuel: string
  /** Первый и последний месяц года с заправками. */
  from: MonthStr
  to: MonthStr
  /** Средняя цена литра (сумма ÷ литры) в этих месяцах. */
  first: number
  last: number
  /** Разница этих цен, %. Равны до копейки — ноль. */
  change: number
  /** Литры каждого следующего месяца × (его цена − цена первого), в сумме. Меньше нуля — вышло дешевле. */
  extra: number
  /** По скольким заправкам. */
  count: number
}

export type Liters = {
  /** Топливо с заправками хотя бы в двух месяцах; чаще заправлялись — выше. */
  changes: LiterChange[]
  /** Заправок с топливом и литрами — и всего. */
  taken: number
  all: number
}

/** Заправка, у которой известна цена литра: топливо, литры и сумма есть. */
type Fill = { entry: Entry; fuel: string; month: MonthStr; amount: number; liters: number }

type Bucket = { amount: number; liters: number }

const averageOf = (bucket: Bucket) => bucket.amount / bucket.liters

/** Заправки с ценой литра, по времени. Даты уже проверены отбором года. */
function fillsOf(fuels: readonly Entry[]): Fill[] {
  return [...fuels].sort(byTime).flatMap((entry) => {
    const fuel = nameKey(entry.fuel)
    const { amount, liters } = entry
    if (!fuel || !isNumber(liters) || liters <= 0 || !isNumber(amount)) return []
    return [{ entry, fuel, month: monthOf(entry.date), amount, liters }]
  })
}

function addTo<K>(buckets: Map<K, Bucket>, key: K, fill: Fill): void {
  const bucket = buckets.get(key) ?? { amount: 0, liters: 0 }
  bucket.amount += fill.amount
  bucket.liters += fill.liters
  buckets.set(key, bucket)
}

/** Подорожание литра по каждому топливу; `fuels` — заправки года. */
export function litersOf(fuels: readonly Entry[]): Liters {
  const fills = fillsOf(fuels)
  const groups = new Map<string, { fuel: string; count: number; months: Map<MonthStr, Bucket> }>()
  for (const fill of fills) {
    const group = groups.get(fill.fuel) ?? { fuel: '', count: 0, months: new Map<MonthStr, Bucket>() }
    group.fuel = (fill.entry.fuel ?? '').trim()
    group.count += 1
    addTo(group.months, fill.month, fill)
    groups.set(fill.fuel, group)
  }

  const changes = [...groups.values()].flatMap(({ fuel, count, months }): LiterChange[] => {
    // Заправки шли по времени — месяцы тоже.
    const list = [...months].map(([month, bucket]) => ({ month, bucket }))
    const start = list[0]
    const end = list.at(-1)
    if (!start || !end || list.length < 2) return []
    const first = averageOf(start.bucket)
    const last = averageOf(end.bucket)
    const change = round2(first) === round2(last) || first <= 0 ? 0 : ((last - first) / first) * 100
    const extra = list.slice(1).reduce((total, { bucket }) => total + bucket.amount - bucket.liters * first, 0)
    return [{ fuel, from: start.month, to: end.month, first, last, change, extra: round2(extra), count }]
  })
  changes.sort((a, b) => b.count - a.count || a.fuel.localeCompare(b.fuel, 'ru'))
  return { changes, taken: fills.length, all: fuels.length }
}

/** Цена литра — всегда с копейками, как на стеле АЗС: `58,20`. */
function literPrice(price: number): string {
  return round2(price).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

/** `марта` — «с марта»: родительного падежа отдельно у ядра нет, он есть в длинной дате. */
function monthGenitive(month: MonthStr): string {
  return formatDateLong(`${month}-01`).split(' ')[1] ?? month
}

const monthOnly = (month: MonthStr) => monthName(Number(month.slice(5, 7)))

/** `95: 58,20 → 61,40 ₽/л, +5,5 % с марта по ноябрь`. */
export function literText({ fuel, first, last, change, from, to }: LiterChange, currency: string): string {
  return `${fuel}: ${literPrice(first)} → ${literPrice(last)} ${currency}/л, ${changeText(change)} с ${monthGenitive(from)} по ${monthOnly(to)}`
}

/**
 * Во что это обошлось: `подорожание обошлось в 1 240 ₽`, подешевел —
 * `удешевление сберегло 1 240 ₽`. Посреди года цена могла ходить против
 * итога — тогда без этих слов. Ничего не вышло — пусто.
 */
export function literExtraText({ change, extra, from }: LiterChange, currency: string): string {
  if (extra === 0) return ''
  const money = formatMoney(Math.abs(extra), currency)
  if (change > 0 && extra > 0) return `подорожание обошлось в ${money}`
  if (change < 0 && extra < 0) return `удешевление сберегло ${money}`
  return `по цене ${monthGenitive(from)} вышло бы на ${money} ${extra > 0 ? 'меньше' : 'больше'}`
}

/** Сколько заправок не взято в расчёт литра. Взяты все — пусто. */
export function litersSkippedText({ taken, all }: Liters): string {
  if (taken === all) return ''
  return `С топливом и литрами — ${fillsCount(taken)} из ${all}, остальные в расчёт не взяты`
}

// ─── Самая дешёвая АЗС ─────────────────────────────────────────────────────

/** Меньшая выгода не показывается: копейки — это округление, а не выгода. */
export const MIN_SAVING = 1

export type Saving = {
  amount: number
  /** Заправок, которые было с чем сравнить, — и всего за год. */
  count: number
  all: number
}

/**
 * Сколько сберегла бы самая дешёвая АЗС. Заправка сравнивается со средней
 * ценой самой дешёвой АЗС того же месяца и топлива: через год сравнивать
 * нельзя, январская цена всегда выиграет у декабрьской. Месяц, где АЗС одна,
 * не входит. Сравнить нечего или меньше `MIN_SAVING` — null.
 */
export function savingOf(fuels: readonly Entry[]): Saving | null {
  const groups = new Map<string, { count: number; stations: Map<string, Bucket> }>()
  for (const fill of fillsOf(fuels)) {
    const station = nameKey(fill.entry.station)
    if (!station) continue
    // Месяц — всегда семь знаков: ключ не спутать с другим топливом.
    const key = `${fill.month} ${fill.fuel}`
    const group = groups.get(key) ?? { count: 0, stations: new Map<string, Bucket>() }
    group.count += 1
    addTo(group.stations, station, fill)
    groups.set(key, group)
  }

  let amount = 0
  let count = 0
  for (const group of groups.values()) {
    if (group.stations.size < 2) continue
    const stations = [...group.stations.values()]
    const cheapest = Math.min(...stations.map(averageOf))
    for (const station of stations) amount += station.amount - station.liters * cheapest
    count += group.count
  }
  amount = round2(amount)
  return amount < MIN_SAVING ? null : { amount, count, all: fuels.length }
}

/** `Всё на самой дешёвой — было бы на 860 ₽ меньше, по 9 заправкам из 14`. */
export function savingText({ amount, count, all }: Saving, currency: string): string {
  return `Всё на самой дешёвой — было бы на ${formatMoney(amount, currency)} меньше, ${byFills(count)} из ${all}`
}

/** `по 9 заправкам`. */
export function byFills(count: number): string {
  return `по ${count} ${plural(count, ['заправке', 'заправкам', 'заправкам'])}`
}

// ─── Самое дорогое ─────────────────────────────────────────────────────────

/** Сколько крупнейших трат показано. */
export const DEAREST_COUNT = 3

/** Крупнейшие траты, кроме заправок; при равных суммах выше та, что раньше. */
export function dearestOf(entries: readonly Entry[]): Entry[] {
  return entries
    .filter((entry) => entry.kind !== 'fuel' && isNumber(entry.amount) && entry.amount > 0)
    .sort((a, b) => b.amount - a.amount || byTime(a, b))
    .slice(0, DEAREST_COUNT)
}

/** Что за трата: `Ремонт: замена колодок`, `Штраф: превышение`, `Мойка`. */
export function dearestText(entry: Entry): string {
  const what = (entry.kind === 'fine' ? entry.violation : entry.what)?.trim()
  const kind = KIND_LABELS[entry.kind] ?? entry.kind
  return what ? `${kind}: ${what}` : kind
}

// ─── Год целиком и рядом с прошлым ─────────────────────────────────────────

/** Деньги и пробег года. */
export type YearSum = {
  year: number
  records: number
  total: number
  /** Пробег по отрезкам «Итогов» — сумма по машинам. Null — ни у одной не посчитан. */
  distance: number | null
  /** Машин с записями в году — и у скольких из них пробег посчитан. */
  cars: number
  withDistance: number
}

function yearSum(entries: readonly Entry[], carId: string | null, year: number, day: DateStr): YearSum {
  const range = totalsRange({ kind: 'year', year }, day)
  const shown = filterEntries(entries, { carId, kind: null, period: { kind: 'year', year } }, range)
  const odometers = odometersOf(entries)
  const carIds = [...new Set(shown.map((entry) => entry.carId))]
  const distances = carIds.flatMap((id) => {
    const own = entries.filter((entry) => !entry.deleted && entry.carId === id)
    const { distance } = kmCostOf(own, odometers.get(id), range)
    return distance === null || distance <= 0 ? [] : [distance]
  })
  return {
    year,
    records: shown.length,
    total: sum(shown),
    distance: distances.length === 0 ? null : distances.reduce((a, b) => a + b, 0),
    cars: carIds.length,
    withDistance: distances.length,
  }
}

/** `по 15.12` — докуда посчитан идущий год; закончившийся — пусто. */
export function ongoingText(year: number, day: DateStr): string {
  return year === Number(day.slice(0, 4)) ? `по ${day.slice(8, 10)}.${day.slice(5, 7)}` : ''
}

/**
 * `2025: 86 400 ₽, 9 800 км`, идущий год — `2026 по 15.12: …`. Пробег есть
 * не у всех машин — сказано, у скольких.
 */
export function yearSumText(each: YearSum, currency: string, day: DateStr): string {
  const title = [String(each.year), ongoingText(each.year, day)].filter(Boolean).join(' ')
  const cars =
    each.withDistance < each.cars
      ? ` (у ${each.withDistance} ${plural(each.withDistance, ['машины', 'машин', 'машин'])} из ${each.cars})`
      : ''
  const km = each.distance === null ? 'пробег — мало данных' : `${formatNumber(each.distance, 0)} км${cars}`
  return `${title}: ${formatMoney(each.total, currency)}, ${km}`
}

export type YearStats = {
  /** Null — выбраны все машины: цена километра у каждой своя. */
  months: MonthCost[] | null
  liters: Liters
  saving: Saving | null
  dearest: Entry[]
  own: YearSum
  /** Null — в прошлом году по этому отбору записей нет. */
  previous: YearSum | null
}

/**
 * Итог года по машине из отбора (`null` — все); `day` — сегодня. Идущий год —
 * по сегодня (`totalsRange`, Р-40); столбцы месяцев — как «Итоги» месяца.
 */
export function yearStats(entries: readonly Entry[], carId: string | null, year: number, day: DateStr): YearStats {
  const period = { kind: 'year', year } as const
  const shown = filterEntries(entries, { carId, kind: null, period }, totalsRange(period, day))
  const fuels = shown.filter((entry) => entry.kind === 'fuel')
  const previous = yearSum(entries, carId, year - 1, day)
  return {
    months: carId === null ? null : monthCosts(entries, carId, year, day),
    liters: litersOf(fuels),
    saving: savingOf(fuels),
    dearest: dearestOf(shown),
    own: yearSum(entries, carId, year, day),
    previous: previous.records === 0 ? null : previous,
  }
}
