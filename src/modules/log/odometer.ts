/**
 * Показания одометра (Р-32): порядок, какие не сходятся с соседними, отрезок
 * периода и пробег по нему (Р-35). Правило одно на всех: его берут строка заправки и «Итоги»
 * (`stats.ts`), темп езды (`pace.ts`), а через него планы, и срез итогов (`summary/slice.ts`).
 *
 * Показание — запись любого вида с пробегом и нормальной датой. Порядок —
 * по дате, в один день — по километрам, при равных — по внесению (id — ULID).
 * Показание, без которого соседние сходятся, — опечатка: в расчёт не идёт,
 * запись при этом не меняется. Не лечится удалением одного — это новый
 * отсчёт одометра (заменили щиток): пробег складывается по отрезкам.
 *
 * Здесь же ввод пробега (Р-33): разбор числа с разделителем тысяч — для формы
 * и импорта — и предупреждение формы тем же правилом.
 *
 * Чистые функции, без React и без базы.
 */

import type { Entry } from '../../app/model.ts'
import {
  daysBetween,
  formatDateLoose,
  inPeriod,
  isDateStr,
  plural,
  type DateStr,
  type Period,
} from '../../shared/core/dates.ts'
import { formatNumber, parseNumber } from './numbers.ts'

/** Больше этого за день машина не проезжает: прирост быстрее — опечатка. */
export const MAX_KM_PER_DAY = 1000

/** Пометка под записью, чьё показание не взято. */
export const SUSPECT_TEXT = 'пробег не сходится с соседними записями — проверьте; в расчёт не взят'

/** Разряды одним и тем же знаком: «48.210», «48,210», «1.112.340». */
const THOUSANDS = /^[1-9]\d{0,2}([.,])\d{3}(?:\1\d{3})*$/

/**
 * Пробег из поля или строки импорта (Р-33). Точка или запятая перед тремя
 * цифрами — разделитель тысяч: тысячных километра одометр не показывает.
 * Дробь в одну-две цифры — как у прочих чисел (`parseNumber`), длиннее — не
 * число. Пустое — `undefined`, не число — `NaN`.
 */
export function parseOdometer(input: string): number | undefined {
  const value = input.replace(/\s/g, '')
  if (THOUSANDS.test(value)) return Number(value.replace(/[.,]/g, ''))
  if (/[.,]\d{3,}$/.test(value)) return Number.NaN
  return parseNumber(value)
}

export type Reading = { id: string; date: DateStr; km: number }

/** День показания коротко: в год `day` — «12.10», в другой — «12.10.2025». */
export function readingDay(date: DateStr, day: DateStr): string {
  const full = formatDateLoose(date)
  return date.slice(0, 4) === day.slice(0, 4) ? full.slice(0, 5) : full
}

/** Показания одной машины. */
export type Odometer = {
  /** Все, по порядку показаний. */
  all: Reading[]
  /** Взятые в расчёт, в том же порядке. */
  taken: Reading[]
  /** Id записей, чьё показание не взято. */
  suspects: ReadonlySet<string>
}

function byReading(a: Reading, b: Reading): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1
  if (a.km !== b.km) return a.km - b.km
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/** Сходятся ли соседние показания: не меньше прошлого и не быстрее `MAX_KM_PER_DAY`. */
function fits(a: Reading, b: Reading): boolean {
  return b.km >= a.km && b.km - a.km <= MAX_KM_PER_DAY * (daysBetween(a.date, b.date) + 1)
}

/**
 * Разбор показаний, уже стоящих по порядку. Каждое один раз встаёт во
 * взятые и не больше раза оттуда уходит — проход линейный.
 */
function check(all: Reading[]): Odometer {
  const taken: Reading[] = []
  const suspects = new Set<string>()
  all.forEach((reading, i) => {
    const next = all[i + 1]
    for (;;) {
      const last = taken.at(-1)
      if (!last || fits(last, reading)) break
      // Без этого показания соседние сходятся — не берётся оно: подходят оба — позднее.
      if (!next || fits(last, next)) {
        suspects.add(reading.id)
        return
      }
      const before = taken.at(-2)
      // Не сходится ни без этого, ни без прошлого — новый отсчёт: оба остаются.
      if (before && !fits(before, reading)) break
      suspects.add(last.id)
      taken.pop()
    }
    taken.push(reading)
  })
  return { all, taken, suspects }
}

/** Показания каждой машины, у которой они есть, — по id машины. */
export function odometersOf(entries: readonly Entry[]): Map<string, Odometer> {
  const readings = new Map<string, Reading[]>()
  for (const entry of entries) {
    const km = entry.odometer
    // С кривой датой показание не встать ни до, ни после: в расчёт не идёт.
    if (entry.deleted || typeof km !== 'number' || !Number.isFinite(km) || !isDateStr(entry.date)) continue
    const own = readings.get(entry.carId) ?? []
    own.push({ id: entry.id, date: entry.date, km })
    readings.set(entry.carId, own)
  }
  return new Map([...readings].map(([carId, own]) => [carId, check(own.sort(byReading))]))
}

/**
 * Взятые показания с последнего нового отсчёта одометра (заменили щиток):
 * километры до него и после — разные. Щиток не меняли — все.
 */
export function sinceReset(taken: readonly Reading[]): Reading[] {
  let start = 0
  taken.forEach((reading, i) => {
    const before = taken[i - 1]
    if (before && !fits(before, reading)) start = i
  })
  return taken.slice(start)
}

/** Вписанное в форму показание не сходится с соседними. */
export type Conflict = {
  /** Что не войдёт в расчёт: само вписанное — или соседние, которые без него входили. */
  dropped: 'own' | 'neighbours'
  /** С какими записями не сходится — по порядку показаний. */
  neighbours: Reading[]
}

/**
 * Сойдётся ли показание с записями машины, когда его сохранят (Р-33): общее
 * правило по ряду без правящейся записи (`own.id`), но с тем, что в форме.
 * Правило не всегда отбрасывает вписанное: из двух спорных оно берёт раннее,
 * и опечатка задним числом выбивает верную соседнюю запись — это тоже повод
 * предупредить. Сходится или соседей нет — null.
 */
export function conflictOf(own: Reading, carId: string, entries: readonly Entry[]): Conflict | null {
  const rest = odometersOf(entries.filter((entry) => entry.carId === carId && entry.id !== own.id)).get(carId)
  if (!rest) return null
  const { all, suspects } = check([...rest.all, own].sort(byReading))
  const index = all.indexOf(own)

  if (suspects.has(own.id)) {
    const isTaken = (reading: Reading) => !suspects.has(reading.id)
    const before = all.slice(0, index).filter(isTaken).at(-1)
    const after = all.slice(index + 1).find(isTaken)
    return { dropped: 'own', neighbours: [before, after].filter((each) => each !== undefined) }
  }

  const neighbours = [all[index - 1], all[index + 1]]
    .filter((each) => each !== undefined)
    .filter((each) => suspects.has(each.id) && !rest.suspects.has(each.id))
  return neighbours.length > 0 ? { dropped: 'neighbours', neighbours } : null
}

/** Предупреждение под полем пробега; `day` — сегодня: год у дат — только чужой. */
export function conflictText({ dropped, neighbours }: Conflict, day: DateStr): string {
  const one = neighbours.length === 1
  const list = neighbours.map((each) => `${readingDay(each.date, day)} — ${formatNumber(each.km)} км`).join(', ')
  const out =
    dropped === 'own' ? 'не войдёт' : one ? 'не войдёт соседняя запись' : 'не войдут соседние записи'
  return (
    `Не сходится с ${one ? 'соседней записью' : 'соседними записями'}: ${list}. ` +
    `Проверьте; сохранится, как введено, но в расчёт ${out}. ` +
    'Заменили щиток — сохраняйте: после следующей записи отсчёт пойдёт заново.'
  )
}

export type PeriodOdometer = {
  /**
   * Отрезок периода (Р-35) — взятые показания по порядку: от последнего до
   * периода, а без такого — от первого в периоде, до последнего в периоде.
   * Null — взятых меньше двух.
   */
  segment: Reading[] | null
  /** Пробег по отрезку. Прирост через новый отсчёт не входит. Null — отрезка нет. */
  distance: number | null
  /** Внутри отрезка — новый отсчёт одометра (заменили щиток). */
  reset: boolean
  /** Сколько показаний периода взято. */
  taken: number
  /** Сколько показаний периода не взято. */
  suspects: number
}

/** Отрезок машины за период, пробег по нему и сколько показаний взято. Null вместо периода — всё время. */
export function odometerIn(odometer: Odometer | undefined, range: Period | null): PeriodOdometer {
  if (!odometer) return { segment: null, distance: null, reset: false, taken: 0, suspects: 0 }
  const isInside = (reading: Reading) => range === null || inPeriod(reading.date, range)
  const inside = odometer.taken.filter(isInside)
  const before = range === null ? undefined : odometer.taken.filter((reading) => reading.date < range.from).at(-1)
  const readings = before && inside.length > 0 ? [before, ...inside] : inside
  const segment = readings.length < 2 ? null : readings
  return {
    segment,
    distance: segment && distanceOver(segment),
    reset: segment !== null && sinceReset(segment).length < segment.length,
    taken: inside.length,
    suspects: odometer.all.filter((reading) => odometer.suspects.has(reading.id) && isInside(reading)).length,
  }
}

/** Пробег по взятым показаниям: сумма по отрезкам между новыми отсчётами одометра. */
function distanceOver(readings: readonly Reading[]): number | null {
  let start = readings[0]
  let last = start
  if (!start || !last || readings.length < 2) return null
  let total = 0
  for (const reading of readings.slice(1)) {
    if (!fits(last, reading)) {
      total += last.km - start.km
      start = reading
    }
    last = reading
  }
  return total + (last.km - start.km)
}

/** `пробег 2 записей не сходится с соседними — не взят`. Все взяты — пусто. */
export function suspectsText(count: number): string {
  if (count === 0) return ''
  return `пробег ${count} ${plural(count, ['записи', 'записей', 'записей'])} не сходится с соседними — не взят`
}
