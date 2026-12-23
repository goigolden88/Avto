/**
 * Показания одометра (Р-32): порядок, какие не сходятся с соседними и пробег
 * за период. Правило одно на всех: его берут строка заправки и «Итоги»
 * (`stats.ts`), планы (`plans.ts`) и срез итогов (`summary/slice.ts`).
 *
 * Показание — запись любого вида с пробегом и нормальной датой. Порядок —
 * по дате, в один день — по километрам, при равных — по внесению (id — ULID).
 * Показание, без которого соседние сходятся, — опечатка: в расчёт не идёт,
 * запись при этом не меняется. Не лечится удалением одного — это новый
 * отсчёт одометра (заменили щиток): пробег складывается по отрезкам.
 *
 * Чистые функции, без React и без базы.
 */

import type { Entry } from '../../app/model.ts'
import { daysBetween, inPeriod, isDateStr, plural, type DateStr, type Period } from '../../shared/core/dates.ts'

/** Больше этого за день машина не проезжает: прирост быстрее — опечатка. */
export const MAX_KM_PER_DAY = 1000

/** Пометка под записью, чьё показание не взято. */
export const SUSPECT_TEXT = 'пробег не сходится с соседними записями — проверьте; в расчёт не взят'

export type Reading = { id: string; date: DateStr; km: number }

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

/** Последнее взятое показание машины. Нет — null. */
export function lastTaken(carId: string, entries: readonly Entry[]): Reading | null {
  return odometersOf(entries.filter((entry) => entry.carId === carId)).get(carId)?.taken.at(-1) ?? null
}

export type PeriodOdometer = {
  /**
   * Пробег за период: от последнего взятого показания до него, а без
   * такого — от первого в периоде, до последнего в периоде. Прирост через
   * новый отсчёт не входит. Null — взятых меньше двух.
   */
  distance: number | null
  /** Сколько показаний периода взято. */
  taken: number
  /** Сколько показаний периода не взято. */
  suspects: number
}

/** Пробег машины за период и на скольких показаниях он стоит. Null вместо периода — всё время. */
export function odometerIn(odometer: Odometer | undefined, range: Period | null): PeriodOdometer {
  if (!odometer) return { distance: null, taken: 0, suspects: 0 }
  const isInside = (reading: Reading) => range === null || inPeriod(reading.date, range)
  const inside = odometer.taken.filter(isInside)
  const before = range === null ? undefined : odometer.taken.filter((reading) => reading.date < range.from).at(-1)
  return {
    distance: inside.length === 0 ? null : distanceOver(before ? [before, ...inside] : inside),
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
