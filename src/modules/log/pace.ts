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
 * Все дни здесь — дни езды: дни паузы машины (Р-50, `pauses.ts`) не входят ни в
 * делитель, ни в отрезок, ни в давность показания. Сейчас на паузе — темпа нет.
 *
 * Чистые функции, без React и без базы.
 */

import type { Car, Entry } from '../../app/model.ts'
import { daysBetween, plural, type DateStr, type Period } from '../../shared/core/dates.ts'
import { formatNumber } from './numbers.ts'
import { odometersOf, readingDay, sinceReset, type Reading } from './odometer.ts'
import { dayAfterRiding, pauseOn, ridingDays, standsOf } from './pauses.ts'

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

/**
 * Темп и его основание: по скольким показаниям и с какого дня. `stood` — сколько
 * дней паузы между крайними показаниями в делитель не вошло; их нет — нет и поля.
 */
export type Pace = { perDay: number; count: number; from: DateStr; stood?: number }

/** Последнее взятое показание, темп и стоянки машины: по ним — пробег и день. */
export type Paced = { last: Reading; pace: Pace; stands: readonly Period[]; why?: undefined }

/**
 * Пробег машины на сегодня. Темпа нет — почему: `few` — показаний мало, `flat` —
 * хватает, но пробег между ними не вырос, `stale` — последнее давно, `paused` —
 * машина на паузе с дня `since`: о пробеге не спрашивают, и ориентир планов
 * молчит.
 */
export type Mileage =
  | Paced
  | { last: Reading; pace: null; why: NoPace }
  | { last: Reading; pace: null; why: 'paused'; since: DateStr }

/** Почему темпа нет у машины, которая ездит. */
export type NoPace = 'few' | 'flat' | 'stale'

/** Темп по показаниям одного отсчёта одометра, стоящим по порядку. Нет его — почему. */
function paceOf(readings: readonly Reading[], stands: readonly Period[]): Pace | 'few' | 'flat' {
  const last = readings.at(-1)
  if (!last) return 'few'
  const daysOf = (first: Reading | undefined) => (first ? ridingDays(first.date, last.date, stands) : 0)
  const within = (span: number) => readings.filter((reading) => daysOf(reading) <= span)

  const near = within(PACE_SPAN_DAYS)
  const segment = daysOf(near[0]) < PACE_MIN_DAYS ? within(PACE_LONG_DAYS) : near
  const [first] = segment
  const spent = daysOf(first)
  if (!first || segment.length < PACE_MIN_READINGS || spent < PACE_MIN_DAYS) return 'few'
  if (last.km <= first.km) return 'flat'
  const stood = daysBetween(first.date, last.date) - spent
  return { perDay: (last.km - first.km) / spent, count: segment.length, from: first.date, ...(stood > 0 && { stood }) }
}

/** Пробег машины по взятым показаниям `taken` на день `day`. Машины нет: ещё не приехала — пауз не знаем. */
function mileageOf(last: Reading, taken: readonly Reading[], car: Car | undefined, day: DateStr): Mileage {
  const pause = car && pauseOn(car, day)
  if (pause) return { last, pace: null, why: 'paused', since: pause.from }
  const stands = car ? standsOf(car, day) : []
  if (ridingDays(last.date, day, stands) > PACE_STALE_DAYS) return { last, pace: null, why: 'stale' }
  const pace = paceOf(sinceReset(taken), stands)
  return typeof pace === 'string' ? { last, pace: null, why: pace } : { last, pace, stands }
}

/**
 * Пробег и темп каждой машины, у которой есть показания, на день `day` — по id
 * машины. Машины нужны ради пауз (Р-50): без них стоянка сошла бы за езду.
 */
export function mileagesOf(entries: readonly Entry[], cars: readonly Car[], day: DateStr): Map<string, Mileage> {
  const mileages = new Map<string, Mileage>()
  for (const [carId, { taken }] of odometersOf(entries)) {
    const last = taken.at(-1)
    if (last) mileages.set(carId, mileageOf(last, taken, cars.find((car) => car.id === carId), day))
  }
  return mileages
}

/** Пробег по расчёту на день `day`: последнее показание и темп с его дня. */
export function kmAt({ last, pace, stands }: Paced, day: DateStr): number {
  return last.km + pace.perDay * Math.max(0, ridingDays(last.date, day, stands))
}

/** Дальше даты не нужны, а календарь машины и вовсе кончился бы: сто лет. */
const FAREST_DAYS = 36_500

/** День, когда машина проедет `km`, если ехать тем же темпом. */
export function dayOfKm(km: number, { last, pace, stands }: Paced): DateStr {
  return dayAfterRiding(last.date, Math.min(FAREST_DAYS, Math.ceil((km - last.km) / pace.perDay)), stands)
}

/** Рядом с темпом, в отрезок которого попала пауза: «без 134 дней паузы» — после «без» родительный. */
function stoodText(stood: number): string {
  return `без ${stood} ${plural(stood, ['дня', 'дней', 'дней'])} паузы`
}

/** Основание темпа; попала стоянка — сказано и о ней, иначе число не сойдётся с ручным счётом:«по 14 показаниям с 03.06, 38 км в день». */
export function paceText({ perDay, count, from, stood }: Pace, day: DateStr): string {
  const speed = perDay < 1 ? 'меньше 1' : formatNumber(perDay, 0)
  const known = `по ${count} ${plural(count, ['показанию', 'показаниям', 'показаниям'])} с ${readingDay(from, day)}, ${speed} км в день`
  return stood === undefined ? known : `${known}, ${stoodText(stood)}`
}

/** Показаний хватает, а машина по ним стояла. */
export const PACE_FLAT_TEXT = 'пробег между показаниями не вырос'

/** Почему темпа, а с ним и даты, нет — и что сделать. */
export const PACE_WHY: Record<NoPace, string> = {
  few: `дата появится, когда будет ${PACE_NEED_TEXT}`,
  flat: `${PACE_FLAT_TEXT} — даты нет`,
  stale: 'последний пробег давно — впишите свежий',
}

/** Вместо причины у машины на паузе: просить нечего. */
export function pausedNote(since: DateStr, day: DateStr): string {
  return `машина на паузе с ${readingDay(since, day)}`
}
