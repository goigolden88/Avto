/**
 * Далёкий год (Р-46): 1026 вместо 2026 — настоящий день, и проверка «есть ли
 * такая дата» его пропускает. Поэтому дата далеко от сегодня — вопрос перед
 * записью, а не отказ: старая машина тоже бывает. Правило одно на все формы
 * и импорт; вопрос на экране — `screens/useYearAsk.tsx`.
 *
 * Чистые функции, без React и без базы.
 */

import { isDateStr, type DateStr } from '../../shared/core/dates.ts'

/** Раньше, чем столько лет назад, — далеко у любой даты. */
export const FAR_BACK_YEARS = 50

/**
 * Позже, чем через столько лет, — далеко: у того, что уже было (`past` —
 * запись, оплата, поездка, отметка), и у срока плана (`term`).
 */
export const FAR_AHEAD_YEARS = { past: 1, term: 10 } as const

export type DateUse = keyof typeof FAR_AHEAD_YEARS

/** Дата формы: что в поле, что лежало в записи до правки и чья это дата. */
export type FormDate = { value: string; was?: string | undefined; use: DateUse }

/**
 * Тот же день через `years` лет — для сравнения строк. 29 февраля остаётся
 * и в невисокосном году: дня нет, а порядок верный.
 */
const shifted = (day: DateStr, years: number) => `${Number(day.slice(0, 4)) + years}${day.slice(4)}`

/** Далеко ли дата от `day` — сегодня. Ровно на границе — нет; не дата — тоже нет. */
export function isFar(value: string, use: DateUse, day: DateStr): boolean {
  if (!isDateStr(value)) return false
  return value < shifted(day, -FAR_BACK_YEARS) || value > shifted(day, FAR_AHEAD_YEARS[use])
}

/** Далёкие даты формы, по разу каждая. Дату записи не трогали — о ней не спрашивают. */
export function farDates(dates: readonly FormDate[], day: DateStr): DateStr[] {
  const far = dates.filter(({ value, was, use }) => value !== was && isFar(value, use, day))
  return [...new Set(far.map(({ value }) => value))]
}

/** Год — как в поле, четырьмя цифрами: «0202», а не «202». */
export const yearText = (date: DateStr) => date.slice(0, 4)

const yearsOf = (dates: readonly DateStr[]) => [...new Set(dates.map(yearText))]

const listed = (parts: readonly string[]) => parts.join(' и ')

/** «15.12.1026 — год верный?»; дат две — в вопросе обе. */
export function farQuestion(dates: readonly DateStr[]): string {
  const days = listed(dates.map((date) => date.split('-').reverse().join('.')))
  return `${days} — ${yearsOf(dates).length > 1 ? 'годы верные' : 'год верный'}?`
}

/** Подпись галочки: «Да, 1026 год»; годов два — «Да, 1026 и 2062 годы». */
export function farAgreeText(dates: readonly DateStr[]): string {
  const years = yearsOf(dates)
  return `Да, ${listed(years)} ${years.length > 1 ? 'годы' : 'год'}`
}
