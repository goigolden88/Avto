/**
 * Пауза машины (Р-50): машина стоит — о пробеге не спрашиваем, дни стоянки —
 * не дни езды. Лежит в самой машине (`Car.pauses`), необязательным списком:
 * первый день, последний день (нет его — пока не снимут) и причина. Паузы
 * одной машины не пересекаются.
 *
 * Здесь — что считать паузой, на паузе ли машина, сколько дней ездили без
 * стоянок (их берёт темп, `pace.ts`), форма паузы, правка списка поверх
 * свежей машины и вопрос у заправки на паузе (Р-51). Испорченная пауза (приехала синхронизацией: не дата, конец
 * раньше начала) — не пауза: не видна и не считается, но в записи остаётся.
 *
 * Чистые функции, без React и без базы.
 */

import type { Car, Entry, Pause } from '../../app/model.ts'
import { addDays, daysBetween, formatDate, isDateStr, type DateStr, type Period } from '../../shared/core/dates.ts'
import { sameValue } from '../../shared/core/edited.ts'
import type { FormDate } from './far.ts'

// ─── Паузы машины ──────────────────────────────────────────────────────────

/** Список как лежит в записи, вместе с испорченным. */
function storedOf(car: Car): readonly unknown[] {
  return Array.isArray(car.pauses) ? car.pauses : []
}

function isPause(value: unknown): value is Pause {
  if (typeof value !== 'object' || value === null) return false
  const { from, to } = value as Record<string, unknown>
  if (typeof from !== 'string' || !isDateStr(from)) return false
  return to === undefined || (typeof to === 'string' && isDateStr(to) && to >= from)
}

/** Паузы машины от ранних к поздним, без испорченных. */
export function pausesOf(car: Car): Pause[] {
  return storedOf(car)
    .filter(isPause)
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0))
}

/** Стоит ли машина в день `day`: последний день паузы — ещё стоит. */
const isOn = ({ from, to }: Pause, day: DateStr) => from <= day && (to === undefined || to >= day)

/** Пауза, на которой машина в день `day`. Не на паузе — null. */
export function pauseOn(car: Car, day: DateStr): Pause | null {
  return pausesOf(car).find((pause) => isOn(pause, day)) ?? null
}

/** «с 01.11.2026», с концом — «с 01.11.2026 по 15.03.2027». */
export function pauseSpan({ from, to }: Pause): string {
  return `с ${formatDate(from)}${to === undefined ? '' : ` по ${formatDate(to)}`}`
}

/** «на паузе с 01.11.2026» — без причины: этот текст уходит и в «Спросить ИИ». */
export function pauseText(pause: Pause): string {
  return `на паузе ${pauseSpan(pause)}`
}

// ─── Дни езды ──────────────────────────────────────────────────────────────

/** Стоянки машины по день `day` включительно: по порядку, без наложений. */
export function standsOf(car: Car, day: DateStr): Period[] {
  const stands: Period[] = []
  for (const { from, to = day } of pausesOf(car)) {
    // Начало впереди — часы другого устройства: сегодня машина ещё ездит.
    if (from > day) continue
    const end = to < day ? to : day
    const last = stands.at(-1)
    if (!last || from > last.to) stands.push({ from, to: end })
    else if (end > last.to) last.to = end
  }
  return stands
}

/**
 * Дни езды от `from` до `to` — без дней стоянок. День `from` входит, `to` —
 * нет: в день снятия паузы их столько же, сколько было в день, когда её
 * поставили. Стоянок нет — обычная разница дней.
 */
export function ridingDays(from: DateStr, to: DateStr, stands: readonly Period[]): number {
  return stands.reduce((left, stand) => {
    const start = stand.from > from ? stand.from : from
    const next = addDays(stand.to, 1)
    const end = next < to ? next : to
    return start < end ? left - daysBetween(start, end) : left
  }, daysBetween(from, to))
}

/** День, когда от `from` пройдёт `count` дней езды: стоянки по пути его отодвигают. */
export function dayAfterRiding(from: DateStr, count: number, stands: readonly Period[]): DateStr {
  let day = addDays(from, count)
  for (const stand of stands) {
    if (stand.to < from || stand.from > day) continue
    day = addDays(day, daysBetween(stand.from > from ? stand.from : from, stand.to) + 1)
  }
  return day
}

// ─── Форма ─────────────────────────────────────────────────────────────────

/** Поля формы паузы — строками, как в полях ввода. */
export type PauseDraft = { from: string; to: string; why: string }

/** Новая пауза: с сегодня, пока не снимут. */
export function newPauseDraft(day: DateStr): PauseDraft {
  return { from: day, to: '', why: '' }
}

export function pauseDraftOf({ from, to, why }: Pause): PauseDraft {
  return { from, to: to ?? '', why: why ?? '' }
}

export const FROM_MISSING = 'Укажите, с какого дня машина стоит'

export const FROM_AHEAD = '«С» — сегодня или раньше: поставить на паузу заранее нельзя'

export const TO_WRONG = '«По» — нет такой даты'

export const TO_BEFORE = '«По» раньше, чем «С»: последний день стоянки не может быть до первого'

/** Паузу изменили или удалили, пока форма была открыта. */
export const PAUSE_CHANGED =
  'Пока форма была открыта, эту паузу изменили или удалили — в другом окне или на другом устройстве. Набранное не записано: откройте паузу заново.'

/**
 * Почему паузу `pause` в машину `car` не записать; `was` — она сама до правки.
 * Можно — пусто. Прежней уже нет — раньше пересечения: поправленная в другом
 * окне, она пересекалась бы сама с собой.
 */
function refusal(car: Car, was: Pause | undefined, pause: Pause): string {
  if (was && !storedOf(car).some((each) => sameValue(each, was))) return PAUSE_CHANGED
  const other = pausesOf(car).find(
    (each) =>
      !(was && sameValue(each, was)) &&
      (each.to === undefined || pause.from <= each.to) &&
      (pause.to === undefined || each.from <= pause.to),
  )
  return other ? `Дни пересекаются с другой паузой этой машины — ${pauseSpan(other)}` : ''
}

export type PauseResult = { ok: true; pause: Pause } | { ok: false; errors: string[] }

/**
 * Пауза из формы: «С» — не позже сегодня (`day`), «По» — по желанию, не раньше
 * «С», дни не пересекаются с другими паузами машины `car`. `was` — пауза,
 * какой её открыли; у новой нет.
 */
export function buildPause(draft: PauseDraft, was: Pause | undefined, car: Car, day: DateStr): PauseResult {
  const errors: string[] = []
  const hasFrom = isDateStr(draft.from)
  const hasTo = isDateStr(draft.to)
  if (!hasFrom) errors.push(FROM_MISSING)
  else if (draft.from > day) errors.push(FROM_AHEAD)
  if (draft.to !== '' && !hasTo) errors.push(TO_WRONG)
  if (hasFrom && hasTo && draft.to < draft.from) errors.push(TO_BEFORE)
  if (errors.length > 0) return { ok: false, errors }

  const { to: _to, why: _why, ...rest } = was ?? { from: draft.from }
  const pause: Pause = { ...rest, from: draft.from }
  if (hasTo) pause.to = draft.to
  const why = draft.why.trim()
  if (why) pause.why = why

  const refused = refusal(car, was, pause)
  return refused ? { ok: false, errors: [refused] } : { ok: true, pause }
}

/** Даты формы, о годе которых стоит переспросить (Р-46): начало уже было, конец — как срок. */
export function pauseDates(draft: PauseDraft, was: Pause | undefined): FormDate[] {
  return [
    { value: draft.from, was: was?.from, use: 'past' },
    { value: draft.to, was: was?.to, use: 'term' },
  ]
}

// ─── Правка машины ─────────────────────────────────────────────────────────

/** Машина, у которой вместо паузы `was` стоит `next`; нет `was` — `next` добавлена, нет `next` — `was` убрана. */
function replaced(car: Car, was: Pause | undefined, next: Pause | undefined): Car {
  const added = next ? [next] : []
  const list = was ? storedOf(car).flatMap((each) => (sameValue(each, was) ? added : [each])) : [...storedOf(car), ...added]
  const { pauses: _pauses, ...rest } = car
  // Испорченные паузы остаются, какими приехали: правка одной другие не трогает.
  return list.length === 0 ? rest : { ...rest, pauses: list as Pause[] }
}

/**
 * Записать паузу в машину `car` — какая лежит в базе сейчас, а не какой её
 * открыли: паузу могли поправить, а рядом завести другую. Не вышло — словами.
 */
export function savePause(car: Car, was: Pause | undefined, pause: Pause): Car | string {
  return refusal(car, was, pause) || replaced(car, was, pause)
}

/** Удалить паузу `was`. Её тем временем изменили — словами. */
export function dropPause(car: Car, was: Pause): Car | string {
  return storedOf(car).some((each) => sameValue(each, was)) ? replaced(car, was, undefined) : PAUSE_CHANGED
}

/**
 * «Снять паузу» в день `day`: последний день стоянки — днём раньше; началась в
 * этот же день — паузы не было. Снимается пауза, которая идёт сегодня (`now`):
 * по заправке `day` бывает и раньше (Р-51). Не на паузе — машина прежняя.
 */
export function endPause(car: Car, day: DateStr, now: DateStr = day): Car {
  const end = addDays(day, -1)
  return pausesOf(car)
    .filter((pause) => isOn(pause, day) && isOn(pause, now))
    .reduce((next, pause) => replaced(next, pause, pause.from > end ? undefined : { ...pause, to: end }), car)
}

// ─── Заправка на паузе (Р-51) ──────────────────────────────────────────────

/** Ответ на вопрос: снять паузу или оставить. Запись сохраняют оба. */
export type PauseAnswer = 'end' | 'keep'

export const PAUSE_ANSWERS: readonly { answer: PauseAnswer; label: string }[] = [
  { answer: 'end', label: 'Сохранить и снять паузу' },
  { answer: 'keep', label: 'Сохранить, пауза остаётся' },
]

/**
 * Пауза, о которой спросить перед новой записью: заправка датой внутри паузы,
 * которая идёт сегодня (`now`), — скорее всего, машина снова ездит. Другой вид,
 * день вне паузы, пауза уже кончилась, машина в архиве — null.
 */
export function pauseToAsk(entry: Pick<Entry, 'kind' | 'date'>, car: Car | undefined, now: DateStr): Pause | null {
  if (entry.kind !== 'fuel' || !car || car.archived) return null
  return pausesOf(car).find((pause) => isOn(pause, entry.date) && isOn(pause, now)) ?? null
}

/** ««Солярис» на паузе с 01.11.2026. Снять паузу?» */
export function pauseQuestion(car: Car, pause: Pause): string {
  return `«${car.name}» ${pauseText(pause)}. Снять паузу?`
}
