/**
 * Темп езды (Р-36): сколько километров в день проезжает машина — по взятым
 * показаниям одометра из журнала (`odometer.ts`, Р-32). По нему план
 * с ориентиром по пробегу получает примерную дату (`plans.ts`).
 *
 * Темп — прирост между крайними показаниями отрезка ÷ дни между ними.
 * Отрезок — от последнего показания назад на `PACE_SPAN_DAYS`; если внутри
 * меньше `PACE_MIN_DAYS` — до самого раннего не старше `PACE_LONG_DAYS`.
 * Замена щитка — считается только после неё. Показаний меньше
 * `PACE_MIN_READINGS`, дней меньше `PACE_MIN_DAYS` или прироста нет — темпа нет.
 * Последнее показание старше `PACE_STALE_DAYS` — тоже нет: машина могла
 * стоять, и километры вышли бы выдуманными.
 *
 * Чистые функции, без React и без базы.
 */

import type { Entry } from '../../app/model.ts'
import { addDays, daysBetween, plural, type DateStr } from '../../shared/core/dates.ts'
import { formatNumber } from './numbers.ts'
import { odometersOf, readingDay, sinceReset, type Reading } from './odometer.ts'

/** На сколько дней назад от последнего показания смотрит темп. */
export const PACE_SPAN_DAYS = 180

/** А если за них показания легли слишком тесно — на столько. */
export const PACE_LONG_DAYS = 365

/** Меньше стольких дней между крайними показаниями — темпа нет. */
export const PACE_MIN_DAYS = 30

/** Меньше стольких показаний — темпа нет. */
export const PACE_MIN_READINGS = 3

/** `PACE_MIN_READINGS` и `PACE_MIN_DAYS` словами: поменялись они — меняется и фраза. */
export const PACE_NEED_TEXT = 'три показания за месяц'

/** Последнее показание старше стольких дней — темпа нет. */
export const PACE_STALE_DAYS = 45

/** Темп и его основание: по скольким показаниям и с какого дня. */
export type Pace = { perDay: number; count: number; from: DateStr }

/**
 * Пробег машины на сегодня: последнее взятое показание и темп. Темпа нет —
 * почему: `few` — показаний мало, `flat` — хватает, но пробег между ними не
 * вырос, `stale` — последнее давно.
 */
export type Mileage = { last: Reading; pace: Pace; why?: undefined } | { last: Reading; pace: null; why: NoPace }

/** Почему темпа нет. */
export type NoPace = 'few' | 'flat' | 'stale'

/** Темп по показаниям одного отсчёта одометра, стоящим по порядку. Нет его — почему. */
function paceOf(readings: readonly Reading[]): Pace | 'few' | 'flat' {
  const last = readings.at(-1)
  if (!last) return 'few'
  const within = (span: number) => readings.filter((reading) => daysBetween(reading.date, last.date) <= span)
  const daysOf = (first: Reading | undefined) => (first ? daysBetween(first.date, last.date) : 0)

  const near = within(PACE_SPAN_DAYS)
  const segment = daysOf(near[0]) < PACE_MIN_DAYS ? within(PACE_LONG_DAYS) : near
  const [first] = segment
  const spent = daysOf(first)
  if (!first || segment.length < PACE_MIN_READINGS || spent < PACE_MIN_DAYS) return 'few'
  if (last.km <= first.km) return 'flat'
  return { perDay: (last.km - first.km) / spent, count: segment.length, from: first.date }
}

/** Пробег и темп каждой машины, у которой есть показания, на день `day` — по id машины. */
export function mileagesOf(entries: readonly Entry[], day: DateStr): Map<string, Mileage> {
  const mileages = new Map<string, Mileage>()
  for (const [carId, { taken }] of odometersOf(entries)) {
    const last = taken.at(-1)
    if (!last) continue
    if (daysBetween(last.date, day) > PACE_STALE_DAYS) {
      mileages.set(carId, { last, pace: null, why: 'stale' })
      continue
    }
    const pace = paceOf(sinceReset(taken))
    mileages.set(carId, typeof pace === 'string' ? { last, pace: null, why: pace } : { last, pace })
  }
  return mileages
}

/** Пробег по расчёту на день `day`: последнее показание и темп с его дня. */
export function kmAt(last: Reading, pace: Pace, day: DateStr): number {
  return last.km + pace.perDay * Math.max(0, daysBetween(last.date, day))
}

/** Дальше даты не нужны, а календарь машины и вовсе кончился бы: сто лет. */
const FAREST_DAYS = 36_500

/** День, когда машина проедет `km`, если ехать тем же темпом. */
export function dayOfKm(km: number, last: Reading, pace: Pace): DateStr {
  return addDays(last.date, Math.min(FAREST_DAYS, Math.ceil((km - last.km) / pace.perDay)))
}

/** Основание темпа: «по 14 показаниям с 03.06, 38 км в день». */
export function paceText({ perDay, count, from }: Pace, day: DateStr): string {
  const speed = perDay < 1 ? 'меньше 1' : formatNumber(perDay, 0)
  return `по ${count} ${plural(count, ['показанию', 'показаниям', 'показаниям'])} с ${readingDay(from, day)}, ${speed} км в день`
}

/** Показаний хватает, а машина по ним стояла. */
export const PACE_FLAT_TEXT = 'пробег между показаниями не вырос'

/** Почему темпа, а с ним и даты, нет — и что сделать. */
export const PACE_WHY: Record<NoPace, string> = {
  few: `дата появится, когда будет ${PACE_NEED_TEXT}`,
  flat: `${PACE_FLAT_TEXT} — даты нет`,
  stale: 'последний пробег давно — впишите свежий',
}
