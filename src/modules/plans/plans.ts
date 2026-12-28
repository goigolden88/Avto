/**
 * Планы ремонта и ТО по машине (Р-28): форма плана, пришёл ли срок,
 * порядок списка, примерная дата по пробегу (Р-36), что впереди, у чего
 * проверить одометр (Р-42) и «Сделано» — записью журнала или без траты, — и обратный ход, «Вернуть в
 * планы» (Р-34).
 *
 * Срок — дата, «с… по…», регулярный или без срока. Пришёл, когда дата (у
 * «с… по…» — «с») не позже сегодня: в сам день — «пора», после даты (у
 * «с… по…» — после «по») — «просрочено». Регулярный (Р-29) — срок датой с
 * повтором каждые N месяцев: «Сделано» заводит следующий план от своего
 * дня. Ориентир по пробегу (Р-36): «пора» — когда до него дошло показание
 * журнала, а не расчёт; до того — примерная дата по темпу езды
 * (`log/pace.ts`), она не хранится. Есть и дата, и пробег — «пора» по тому,
 * что раньше. Машина на паузе (Р-50) — ориентир молчит, остаётся срок. О сроке говорят «Планы» и строки на «Главной», а включены
 * напоминания — и уведомление в день срока (Р-39): о чём оно — здесь, звонок —
 * `src/notify.ts`.
 *
 * Чистые функции, без React и без базы.
 */

import type { Car, Entry, Plan } from '../../app/model.ts'
import {
  addDays,
  addMonths,
  days,
  daysBetween,
  formatDateLoose,
  isDateStr,
  lastDayOf,
  monthName,
  monthOf,
  plural,
  toDateStr,
  type DateStr,
} from '../../shared/core/dates.ts'
import type { FieldOf } from '../../shared/core/edited.ts'
import { activeCars, MISSING_CAR } from '../log/cars.ts'
import { KIND_LABELS, newDraft, withKind, type EntryDraft } from '../log/entries.ts'
import type { FormDate } from '../log/far.ts'
import { formatNumber, numberInput, parseNumber } from '../log/numbers.ts'
import { parseOdometer, readingDay } from '../log/odometer.ts'
import { dayOfKm, kmAt, PACE_WHY, paceText, pausedNote, type Mileage } from '../log/pace.ts'

// ─── Форма ─────────────────────────────────────────────────────────────────

/** Вид срока в форме: дата, «с… по…», регулярный (Р-29) или без срока. */
export type Term = 'date' | 'range' | 'every' | 'none'

/** Порядок и подписи кнопок срока. */
export const TERMS: readonly Term[] = ['date', 'range', 'every', 'none']

export const TERM_LABELS: Record<Term, string> = {
  date: 'К дате',
  range: 'С… по…',
  every: 'Регулярно',
  none: 'Без срока',
}

/** Повтор регулярного плана, месяцев: целое от и до (Р-29). */
export const EVERY_MIN = 1
export const EVERY_MAX = 120

/** Поля формы плана — строками, как в полях ввода. */
export type PlanDraft = {
  carId: string
  what: string
  term: Term
  /** срок, «с» или первый срок регулярного */
  date: string
  /** «по» */
  until: string
  /** «каждые, мес.» регулярного */
  every: string
  odometer: string
  note: string
}

/** Новый план: машина подставлена (Р-21), без срока — обязательно только «что сделать». */
export function newPlanDraft(carId: string): PlanDraft {
  return { carId, what: '', term: 'none', date: '', until: '', every: '', odometer: '', note: '' }
}

/** Годится ли число повтором: целое от `EVERY_MIN` до `EVERY_MAX`. */
function isEvery(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= EVERY_MIN && value <= EVERY_MAX
}

/**
 * Повтор плана, месяцев, — только у срока одной датой. Испорченный (приехал
 * синхронизацией: дробь, ноль, минус) или рядом с «по» — повтора нет: план
 * работает как срок датой и следующего не заводит.
 */
export function everyOf(plan: Plan): number | undefined {
  if (plan.date === undefined || plan.until !== undefined) return undefined
  return isEvery(plan.everyMonths) ? plan.everyMonths : undefined
}

/** Вид срока записанного плана: «по» без «с» не бывает — такой план без срока. */
export function termOf(plan: Plan): Term {
  if (plan.date === undefined) return 'none'
  if (plan.until !== undefined) return 'range'
  return everyOf(plan) === undefined ? 'date' : 'every'
}

export function planDraftOf(plan: Plan): PlanDraft {
  const every = everyOf(plan)
  return {
    carId: plan.carId,
    what: plan.what,
    term: termOf(plan),
    date: plan.date ?? '',
    until: plan.until ?? '',
    every: every === undefined ? '' : String(every),
    odometer: numberInput(plan.odometer),
    note: plan.note ?? '',
  }
}

export const WHAT_MISSING = 'Впишите, что сделать'

export const UNTIL_BEFORE = '«По» раньше, чем «с»: конец срока не может быть до его начала'

export const EVERY_MISSING = 'Укажите, каждые сколько месяцев повторять'

export const EVERY_WRONG = `Повтор — целое число месяцев от ${EVERY_MIN} до ${EVERY_MAX}`

export type PlanResult = { ok: true; plan: Plan } | { ok: false; errors: string[] }

/**
 * План из формы. Что сделать и машина обязательны; срок — по виду: у даты —
 * дата, у «с… по…» — оба дня, «по» не раньше «с», у регулярного — первый
 * срок и повтор, целое число месяцев. Ориентир по пробегу — число, по
 * желанию. Повтор есть только у регулярного: другой вид срока его снимает.
 * У правки «сделано» и запись ремонта остаются: форма их не показывает.
 */
export function buildPlan(draft: PlanDraft, base: Plan | undefined, id: string, at: string): PlanResult {
  const errors: string[] = []
  const what = draft.what.trim()
  if (!what) errors.push(WHAT_MISSING)
  if (draft.carId === '') errors.push('Выберите машину')

  if (draft.term === 'date' && !isDateStr(draft.date)) errors.push('Укажите дату срока')
  if (draft.term === 'range') {
    if (!isDateStr(draft.date)) errors.push('Укажите, с какого дня')
    if (!isDateStr(draft.until)) errors.push('Укажите, по какой день')
    if (isDateStr(draft.date) && isDateStr(draft.until) && draft.until < draft.date) errors.push(UNTIL_BEFORE)
  }
  // Минус, дробь и текст — «не то число»: повтор — целые месяцы.
  const every = parseNumber(draft.every)
  if (draft.term === 'every') {
    if (!isDateStr(draft.date)) errors.push('Укажите дату первого срока')
    if (every === undefined) errors.push(EVERY_MISSING)
    else if (!isEvery(every)) errors.push(EVERY_WRONG)
  }

  // Тем же разбором, что пробег записи (Р-33): «120.000» — 120 000 км. Знака
  // минус он не принимает: «-5» — тоже «не число».
  const odometer = parseOdometer(draft.odometer)
  if (odometer !== undefined && Number.isNaN(odometer)) errors.push('Ориентир по пробегу — не число')

  if (errors.length > 0) return { ok: false, errors }

  const {
    date: _date,
    until: _until,
    everyMonths: _everyMonths,
    odometer: _odometer,
    note: _note,
    ...rest
  } = base ?? { id, updatedAt: at }
  const plan: Plan = { ...rest, id: base?.id ?? id, updatedAt: at, carId: draft.carId, what }
  if (draft.term !== 'none') plan.date = draft.date
  if (draft.term === 'range') plan.until = draft.until
  if (draft.term === 'every' && isEvery(every)) plan.everyMonths = every
  if (odometer !== undefined) plan.odometer = odometer
  const note = draft.note.trim()
  if (note) plan.note = note
  return { ok: true, plan }
}

/** Поля, верные только вместе (Р-49): вид срока — это «по» и повтор, с ними дата и пробег. */
export const PLAN_TOGETHER: readonly (readonly FieldOf<Plan>[])[] = [['date', 'until', 'everyMonths', 'odometer']]

/** Даты формы, о годе которых стоит переспросить (Р-46), — только поля выбранного срока. */
export function planDates(draft: PlanDraft, base: Plan | undefined): FormDate[] {
  if (draft.term === 'none') return []
  const dates: FormDate[] = [{ value: draft.date, was: base?.date, use: 'term' }]
  if (draft.term === 'range') dates.push({ value: draft.until, was: base?.until, use: 'term' })
  return dates
}

// ─── Срок ──────────────────────────────────────────────────────────────────

/** Пробег машин на сегодня — по id машины (`mileagesOf`, `log/pace.ts`). */
export type Mileages = ReadonlyMap<string, Mileage>

/** Журнала нет — планы только по датам. */
const NO_MILEAGES: Mileages = new Map()

/** Ориентир плана, км. Испорченный (приехал синхронизацией) — нет его. */
function targetOf(plan: Plan): number | undefined {
  return typeof plan.odometer === 'number' && Number.isFinite(plan.odometer) ? plan.odometer : undefined
}

/** Показание журнала, которое дошло до ориентира плана. Не дошло, нет его или машина на паузе (Р-50) — null. */
function reachedAt(plan: Plan, mileage: Mileage | undefined): { date: DateStr; km: number } | null {
  if (mileage?.why === 'paused') return null
  const target = targetOf(plan)
  return target !== undefined && mileage !== undefined && mileage.last.km >= target ? mileage.last : null
}

/**
 * Примерная дата плана по пробегу (Р-36): когда машина дойдёт до ориентира,
 * если ехать нынешним темпом. Не хранится. Нет ориентира, пробега или темпа
 * и когда журнал уже дошёл — null. Не позже сегодня — по расчёту проехали,
 * а в журнале этого ещё нет.
 */
export function odometerDate(plan: Plan, mileage: Mileage | undefined): DateStr | null {
  const target = targetOf(plan)
  if (target === undefined || !mileage?.pace || reachedAt(plan, mileage)) return null
  return dayOfKm(target, mileage)
}

/** Когда план: срок — точный, дата по пробегу — примерная (`about`). */
export type When = { date: DateStr; about: boolean }

/** Ближайшее из срока и расчётной даты. Испорченный срок — не срок. Нет ни того, ни другого — null. */
export function whenOf(plan: Plan, mileage: Mileage | undefined): When | null {
  const term = plan.date !== undefined && isDateStr(plan.date) ? plan.date : null
  const about = odometerDate(plan, mileage)
  if (about !== null && (term === null || about < term)) return { date: about, about: true }
  return term === null ? null : { date: term, about: false }
}

/**
 * Где план в списке: `overdue` и `due` — срок или пробег пришёл; `later` —
 * срок или расчётная дата впереди; `none` — ни того, ни другого; `done` —
 * сделан.
 */
export type PlanState = 'overdue' | 'due' | 'later' | 'none' | 'done'

/** Пометка у плана, срок которого пришёл. */
export const STATE_LABELS: Partial<Record<PlanState, string>> = {
  due: 'пора',
  overdue: 'просрочено',
}

/**
 * Состояние плана в день `day`. Испорченная дата (приехала синхронизацией)
 * срока не даёт; испорченное «по» — срок одной датой. «Пора» по пробегу —
 * только по показанию журнала: расчётная дата, и прошедшая, — это `later`.
 */
export function planState(plan: Plan, day: DateStr, mileages: Mileages = NO_MILEAGES): PlanState {
  if (plan.doneDate !== undefined) return 'done'
  if (plan.date !== undefined && isDateStr(plan.date) && plan.date <= day) {
    const end = plan.until !== undefined && isDateStr(plan.until) ? plan.until : plan.date
    return end < day ? 'overdue' : 'due'
  }
  const mileage = mileages.get(plan.carId)
  if (reachedAt(plan, mileage)) return 'due'
  return whenOf(plan, mileage) ? 'later' : 'none'
}

/** Пришёл ли срок несделанного плана: дата, у «с… по…» — «с», не позже `day`, или пробег по журналу. */
export function isDue(plan: Plan, day: DateStr, mileages: Mileages = NO_MILEAGES): boolean {
  const state = planState(plan, day, mileages)
  return state === 'due' || state === 'overdue'
}

/** Сколько живых несделанных планов, у которых пришёл срок или пробег, — для строки на «Главной». */
export function dueCount(plans: readonly Plan[], day: DateStr, mileages: Mileages = NO_MILEAGES): number {
  return plans.filter((plan) => !plan.deleted && isDue(plan, day, mileages)).length
}

/** Строка на «Главной»: «Планы: пора — 2». */
export function dueLineText(count: number): string {
  return `Планы: ${STATE_LABELS.due} — ${count}`
}

const byId = (a: Plan, b: Plan) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** По дате, которую даёт `dateOf`; в один день — по заведению. */
const byDate = (dateOf: (plan: Plan) => DateStr) => (a: Plan, b: Plan) => {
  const left = dateOf(a)
  const right = dateOf(b)
  return left !== right ? (left < right ? -1 : 1) : byId(a, b)
}

/** Список «Планов»: несделанные по порядку показа и сделанные отдельно. */
export type PlanList = { open: Plan[]; done: Plan[] }

/**
 * Порядок списка. Сверху — просроченные, за ними «пора» — по сроку и по
 * пробегу, у которого дата — день показания; дальше — по ближайшему из срока
 * и расчётной даты; внизу — без того и другого, в порядке заведения.
 * Сделанные — свежие сверху.
 */
export function listPlans(plans: readonly Plan[], day: DateStr, mileages: Mileages = NO_MILEAGES): PlanList {
  const live = plans.filter((plan) => !plan.deleted)
  const of = (state: PlanState) => live.filter((plan) => planState(plan, day, mileages) === state)
  const byTerm = byDate((plan) => plan.date ?? '')
  const bySince = byDate((plan) => {
    const reached = reachedAt(plan, mileages.get(plan.carId))?.date
    const term = plan.date !== undefined && isDateStr(plan.date) ? plan.date : undefined
    return [term, reached].filter((each) => each !== undefined).sort()[0] ?? ''
  })
  const byWhen = byDate((plan) => whenOf(plan, mileages.get(plan.carId))?.date ?? '')
  const done = of('done').sort((a, b) => {
    const left = a.doneDate ?? ''
    const right = b.doneDate ?? ''
    return left !== right ? (left < right ? 1 : -1) : byId(b, a)
  })
  return {
    open: [...of('overdue').sort(byTerm), ...of('due').sort(bySince), ...of('later').sort(byWhen), ...of('none').sort(byId)],
    done,
  }
}

// ─── Когда — словами ───────────────────────────────────────────────────────

/** Дальше стольких дней у срока — только дата, без «через… дней». */
export const COUNTDOWN_DAYS = 90

/** Меньше стольких дней до расчётной даты — «через… недели», дальше — месяц. */
export const ABOUT_SOON_DAYS = 45

/** Дальше стольких месяцев расчётная дата — «больше чем через два года». */
export const ABOUT_FAR_MONTHS = 24

/** `ABOUT_FAR_MONTHS` словами: поменялось оно — меняется и фраза. */
export const ABOUT_FAR_TEXT = 'больше чем через два года'

const DAYS_PER_WEEK = 7

/** До точного срока: «сегодня», «завтра», «через 28 дней» — с неразрывным пробелом после числа. */
function countdownText(date: DateStr, day: DateStr): string {
  const left = daysBetween(day, date)
  if (left === 0) return 'сегодня'
  return left === 1 ? 'завтра' : `через ${left} ${plural(left, ['день', 'дня', 'дней'])}`
}

/** «в мае», а в другой год — «в феврале 2027». */
function inMonth(date: DateStr, day: DateStr): string {
  // Предложный падеж: «январь» → «январе», «май» → «мае», «март» → «марте».
  const month = `${monthName(Number(date.slice(5, 7))).replace(/[ьй]$/, '')}е`
  return date.slice(0, 4) === day.slice(0, 4) ? `в ${month}` : `в ${month} ${date.slice(0, 4)}`
}

/** Расчётная дата словами: дни, недели, месяц или «больше чем через два года». Прошла — пусто. */
function aboutText(date: DateStr, day: DateStr): string {
  const left = daysBetween(day, date)
  if (left <= 0) return ''
  if (date > addMonthsToDay(day, ABOUT_FAR_MONTHS)) return ABOUT_FAR_TEXT
  if (left >= ABOUT_SOON_DAYS) return `примерно ${inMonth(date, day)}`
  if (left < DAYS_PER_WEEK) return `примерно ${countdownText(date, day)}`
  const weeks = Math.round(left / DAYS_PER_WEEK)
  return `примерно через ${weeks === 1 ? 'неделю' : `${weeks} ${plural(weeks, ['неделю', 'недели', 'недель'])}`}`
}

/**
 * Срок словами: «срок 12.10.2026», «срок 20.04.2027 · каждые 6 мес.»,
 * «с 01.10.2026 по 31.10.2026», «без срока». С `day` — сегодня — рядом
 * со сроком, который сегодня или впереди не дальше `COUNTDOWN_DAYS`, ещё и
 * «через 28 дней»; у «с… по…» — до «с».
 */
export function termText(plan: Plan, day?: DateStr): string {
  if (plan.date === undefined) return 'без срока'
  const left = day !== undefined && isDateStr(plan.date) ? daysBetween(day, plan.date) : -1
  const soon = day !== undefined && left >= 0 && left <= COUNTDOWN_DAYS ? ` · ${countdownText(plan.date, day)}` : ''
  if (plan.until !== undefined) return `с ${formatDateLoose(plan.date)} по ${formatDateLoose(plan.until)}${soon}`
  const every = everyOf(plan)
  const term = `срок ${formatDateLoose(plan.date)}${soon}`
  return every === undefined ? term : `${term} · каждые ${every} мес.`
}

// ─── «Проверьте одометр» и «Что впереди» ───────────────────────────────────

/** На сколько дней вперёд смотрит «Главная» и сколько планов называет. */
export const AHEAD_DAYS = 30
export const AHEAD_MAX = 2

export const AHEAD_TITLE = 'Что впереди'

/** Сколько планов назвать в «Проверьте одометр», остальные — «и ещё N». */
export const CHECK_MAX = 2

export const CHECK_TITLE = 'Проверьте одометр'

/** Почему просим проверить одометр. */
export const PASSED_TEXT = 'по расчёту уже проехали'

/**
 * Планы для строк «Главной» под «пора» и для среза (`summary/ahead.ts`): ни
 * срок, ни пробег по журналу ещё не пришли. Те, у которых «пора», — в своей
 * строке; машины в архиве — ни в одной.
 */
export function plansLater(plans: readonly Plan[], cars: readonly Car[], day: DateStr, mileages: Mileages): Plan[] {
  const archived = new Set(cars.filter((car) => car.archived).map((car) => car.id))
  return plans.filter((plan) => !plan.deleted && !archived.has(plan.carId) && planState(plan, day, mileages) === 'later')
}

/** Ориентир по расчёту уже проехали, а в журнале такого пробега ещё нет: день, когда проехали. Иначе null. */
function passedOn(plan: Plan, day: DateStr, mileages: Mileages): DateStr | null {
  const about = odometerDate(plan, mileages.get(plan.carId))
  return about !== null && about <= day ? about : null
}

/**
 * Планы, у которых пора проверить одометр (Р-42): по расчёту до ориентира уже
 * доехали, а «пора» — только по пробегу из журнала (Р-36). Раньше проехали —
 * раньше в строке.
 */
export function plansToCheck(plans: readonly Plan[], cars: readonly Car[], day: DateStr, mileages: Mileages): Plan[] {
  return plansLater(plans, cars, day, mileages)
    .filter((plan) => passedOn(plan, day, mileages) !== null)
    .sort(byDate((plan) => passedOn(plan, day, mileages) ?? ''))
}

/**
 * «Проверьте одометр: Масло · Свечи и ещё 2 — по расчёту уже проехали»: до
 * `CHECK_MAX` названий, причина одна на всех. Планов нет — пусто.
 */
export function checkLineText(plans: readonly Plan[]): string {
  if (plans.length === 0) return ''
  const shown = plans.slice(0, CHECK_MAX)
  const rest = plans.length > shown.length ? ` и ещё ${plans.length - shown.length}` : ''
  return `${CHECK_TITLE}: ${shown.map((plan) => plan.what).join(' · ')}${rest} — ${PASSED_TEXT}`
}

/**
 * Ближайший день плана, который ещё не наступил. Ориентир по расчёту уже
 * проехали — остаётся срок: прошедший расчёт его не закрывает (Р-42).
 */
export function aheadWhen(plan: Plan, day: DateStr, mileages: Mileages): When | null {
  const mileage = passedOn(plan, day, mileages) === null ? mileages.get(plan.carId) : undefined
  return whenOf(plan, mileage)
}

/**
 * Ближайшие планы для «Главной»: до `AHEAD_MAX` на `AHEAD_DAYS` дней вперёд, по
 * сроку или расчётной дате, чей день ещё не наступил.
 */
export function plansAhead(plans: readonly Plan[], cars: readonly Car[], day: DateStr, mileages: Mileages): Plan[] {
  return plansLater(plans, cars, day, mileages)
    .filter((plan) => {
      const when = aheadWhen(plan, day, mileages)
      return when !== null && daysBetween(day, when.date) <= AHEAD_DAYS
    })
    .sort(byDate((plan) => aheadWhen(plan, day, mileages)?.date ?? ''))
    .slice(0, AHEAD_MAX)
}

/** «Что впереди: ОСАГО — через 12 дней · Масло — примерно через 3 недели». Планов нет — пусто. */
export function aheadLineText(plans: readonly Plan[], day: DateStr, mileages: Mileages): string {
  const items = plans.flatMap((plan) => {
    const when = aheadWhen(plan, day, mileages)
    if (!when) return []
    return [`${plan.what} — ${when.about ? aboutText(when.date, day) : countdownText(when.date, day)}`]
  })
  return items.length === 0 ? '' : `${AHEAD_TITLE}: ${items.join(' · ')}`
}

/** «сделано 12.10.2026», без записи журнала — «… · без траты»; в блоке «Сделано». */
export function doneText(plan: Plan): string {
  if (plan.doneDate === undefined) return ''
  const done = `сделано ${formatDateLoose(plan.doneDate)}`
  return plan.entryId === undefined ? `${done} · без траты` : done
}

// ─── Напоминание о сроке (Р-39) ────────────────────────────────────────────

/**
 * Тема «Срок плана». Имя уходит на сервер звонков, поэтому условное; после
 * выпуска не меняется и другой теме не достаётся.
 */
export const REMIND_TOPIC = 't1'

/** За сколько дней до срока зовёт ещё раз план с редким повтором. */
export const EARLY_DAYS = 14

/** С какого повтора, месяцев, он редкий: раз в год и реже. */
export const EARLY_FROM_MONTHS = 12

/** На сколько дней вперёд ставятся звонки: дальше сервер их не берёт. */
export const REMIND_DAYS = 60

/** Сколько планов назвать в одном уведомлении, остальные — «и ещё N». */
export const REMIND_MAX = 3

/** Сколько дней спустя запоздавший звонок ещё говорит о своём сроке. */
const LATE_DAYS = 1

const EARLY_WEEKS = EARLY_DAYS / DAYS_PER_WEEK

/** `EARLY_DAYS` словами: «2 недели» — после «через» и «за». */
export const REMIND_EARLY_TEXT = `${EARLY_WEEKS} ${plural(EARLY_WEEKS, ['неделю', 'недели', 'недель'])}`

/**
 * О каких планах напомнить в день `day`: срок (у «с… по…» — первый день) —
 * в этот день, у повтора раз в год и реже — ещё и через `EARLY_DAYS` дней.
 * Прошедший срок не зовёт: о нём строка на «Главной». Сделанный, удалённый,
 * без срока, с испорченной датой — молчит; планы машины в архиве и удалённой —
 * тоже. По ориентиру пробега не зовёт: его день — расчёт, а не срок.
 */
export function plansToRemind(plans: readonly Plan[], cars: readonly Car[], day: DateStr): Plan[] {
  const silent = new Set(cars.filter((car) => car.archived || car.deleted).map((car) => car.id))
  const early = addDays(day, EARLY_DAYS)
  const now: Plan[] = []
  const soon: Plan[] = []
  for (const plan of [...plans].sort(byId)) {
    if (plan.deleted || plan.doneDate !== undefined || silent.has(plan.carId)) continue
    if (plan.date === day) now.push(plan)
    else if (plan.date === early && (everyOf(plan) ?? 0) >= EARLY_FROM_MONTHS) soon.push(plan)
  }
  return [...now, ...soon]
}

/**
 * Дни, в которые есть о чём напомнить: от вчера — звонок мог опоздать — на
 * `REMIND_DAYS` вперёд от `day`.
 */
export function remindDays(plans: readonly Plan[], cars: readonly Car[], day: DateStr): DateStr[] {
  const all = Array.from({ length: LATE_DAYS + REMIND_DAYS + 1 }, (_, index) => addDays(day, index - LATE_DAYS))
  return all.filter((each) => plansToRemind(plans, cars, each).length > 0)
}

/**
 * О каких днях говорит пришедший звонок. `waiting` — назначенные звонки, которые
 * ещё не звонили. Наступившие — их дни: опоздавший со вчера говорит о вчерашнем
 * сроке, а о сегодняшнем скажет его звонок; телефон молчал сутки — об обоих
 * сразу. О вчерашнем, если вчера уже звонило, — ни слова: второй раз не зовём.
 * Ни одного наступившего не помним — сегодня.
 */
export function daysOfRing(waiting: readonly Date[], now: Date): DateStr[] {
  const today = toDateStr(now)
  const come = waiting.filter((at) => at <= now).map(toDateStr)
  if (come.length === 0) return [today]
  const first = addDays(today, -LATE_DAYS)
  return [...new Set(come)].filter((each) => each >= first).sort()
}

/** «Пора», «Через 2 недели», а звонок опоздал — «Через 13 дней». */
function remindHead(plan: Plan, day: DateStr): string {
  const left = plan.date === undefined ? 0 : daysBetween(day, plan.date)
  if (left <= 0) return 'Пора'
  return `Через ${left === EARLY_DAYS ? REMIND_EARLY_TEXT : days(left)}`
}

/**
 * Уведомление о планах `plans` (из `plansToRemind`) в день `day`. Один — весь в
 * заголовке: «Пора: продлить ОСАГО». Несколько — сколько их в заголовке, до
 * `REMIND_MAX` названий ниже. Машина названа, когда их больше одной. Пусто — null.
 */
export function remindText(plans: readonly Plan[], cars: readonly Car[], day: DateStr): { title: string; body: string } | null {
  const active = activeCars(cars)
  const nameOf = (plan: Plan) => {
    const car = active.length > 1 ? active.find((each) => each.id === plan.carId) : undefined
    return car ? `${plan.what} (${car.name})` : plan.what
  }
  const [first] = plans
  if (!first) return null
  if (plans.length === 1) {
    const term = termText(first)
    return { title: `${remindHead(first, day)}: ${nameOf(first)}`, body: `${term.charAt(0).toUpperCase()}${term.slice(1)}` }
  }

  const count = `${plans.length} ${plural(plans.length, ['план', 'плана', 'планов'])}`
  const heads = [...new Set(plans.map((plan) => remindHead(plan, day)))]
  const shown = plans.slice(0, REMIND_MAX)
  const rest = plans.length > shown.length ? ` и ещё ${plans.length - shown.length}` : ''
  const names = (list: readonly Plan[]) => list.map(nameOf).join(', ')
  if (heads.length === 1) return { title: `${heads[0]}: ${count}`, body: `${names(shown)}${rest}` }
  const groups = heads.flatMap((head) => {
    const own = shown.filter((plan) => remindHead(plan, day) === head)
    return own.length === 0 ? [] : [`${head}: ${names(own)}`]
  })
  return { title: `Планы по машине: ${plans.length}`, body: `${groups.join('. ')}${rest}` }
}

// ─── Машина и пробег ───────────────────────────────────────────────────────

/** Имя машины у плана: в архиве — с пометкой; не найдена — «машина не найдена». */
export function carLabel(carId: string, cars: readonly Car[]): string {
  const car = cars.find((each) => each.id === carId && !each.deleted)
  if (!car) return MISSING_CAR
  return car.archived ? `${car.name} · в архиве` : car.name
}

/**
 * Машины для выбора в форме плана: активные. Машина плана, ушедшая в архив
 * или ещё не приехавшая, остаётся в выборе — иначе правка молча пересадила
 * бы план; новому плану архивную не выбрать.
 */
export function planCarOptions(cars: readonly Car[], carId: string): { id: string; name: string }[] {
  const options = activeCars(cars).map((car) => ({ id: car.id, name: car.name }))
  if (carId !== '' && !options.some((option) => option.id === carId)) {
    const car = cars.find((each) => each.id === carId && !each.deleted)
    options.push({ id: carId, name: car ? `${car.name} — в архиве` : MISSING_CAR })
  }
  return options
}

/** Пробег по расчёту округляется до стольких километров: точнее темп не знает. */
const ABOUT_KM = 100

/** Ориентир по пробегу: строка и под ней — основание расчёта или почему его нет. Пусто — нечего сказать. */
export type OdometerLines = { text: string; note: string }

/**
 * Ориентир по пробегу словами (Р-36): «к 120 000 км · сейчас около 113 100 км ·
 * примерно в мае», под ним — «по 14 показаниям с 03.06, 38 км в день». Темпа
 * нет — последний пробег журнала и почему нет даты; журнал дошёл до ориентира —
 * «пора по пробегу». Машина на паузе (Р-50) — последний пробег и «машина на
 * паузе с 01.11», даже если ориентир пройден. Пробега в журнале нет — только
 * «к 120 000 км». Ориентира нет — пусто.
 */
export function odometerText(plan: Plan, mileage: Mileage | undefined, day: DateStr): OdometerLines {
  const goal = targetOf(plan)
  if (goal === undefined) return { text: '', note: '' }
  // Неразрывный пробел: число не отрывается от «км» на узком экране.
  const km = (value: number) => `${formatNumber(value, 0)} км`
  const target = `к ${km(goal)}`
  if (!mileage) return { text: target, note: '' }

  const known = `${km(mileage.last.km)} (${readingDay(mileage.last.date, day)})`
  if (mileage.why === 'paused') return { text: `${target} · сейчас ${known}`, note: pausedNote(mileage.since, day) }
  if (reachedAt(plan, mileage)) return { text: `пора по пробегу: ${known}`, note: '' }
  if (!mileage.pace) return { text: `${target} · сейчас ${known}`, note: PACE_WHY[mileage.why] }

  const about = `около ${km(Math.round(kmAt(mileage, day) / ABOUT_KM) * ABOUT_KM)}`
  const when = aboutText(dayOfKm(goal, mileage), day) || 'по расчёту — уже, проверьте одометр'
  return { text: `${target} · сейчас ${about} · ${when}`, note: paceText(mileage.pace, day) }
}

// ─── «Сделано» ─────────────────────────────────────────────────────────────

/**
 * Черновик записи «Ремонт» из плана: машина плана, дата — `day`, «что
 * делали» — текст плана, примечание — заметка плана. Остаётся сумма.
 */
export function doneDraft(plan: Plan, carFuel: string | undefined, day: DateStr): EntryDraft {
  const draft = withKind(newDraft(plan.carId, carFuel, day), 'repair', carFuel)
  return { ...draft, what: plan.what, note: plan.note ?? '' }
}

/**
 * Чем закрыт план: день и запись журнала. Записи нет — сделано без траты
 * (Р-34): сам или по гарантии. Запись журнала (`Entry`) подходит как есть.
 */
export type DoneBy = { date: DateStr; id?: string }

/** Подсказка над «Сделано»: что будет с планом и как сменить вид записи. */
export function doneHint(plan: Plan): string {
  return (
    `«${plan.what}» — запись в журнал: впишите сумму. Не ремонт — выберите «${KIND_LABELS.other}»: «что» сохранится. ` +
    'Закроете без сохранения — план останется.'
  )
}

export const DONE_DAY_MISSING = 'Укажите дату, когда сделали'

export const DONE_DAY_FUTURE = 'Дата ещё не наступила: «Сделано» — сегодня или раньше'

/** Что не так с днём «Без траты»; `day` — сегодня. Годится — пусто. */
export function doneDayError(date: string, day: DateStr): string {
  if (!isDateStr(date)) return DONE_DAY_MISSING
  return date > day ? DONE_DAY_FUTURE : ''
}

/** План, сделанный `by`: день — его дата, ссылка — id записи; без траты ссылки нет. */
export function markDone(plan: Plan, by: DoneBy, at: string): Plan {
  const { entryId: _entryId, ...rest } = plan
  const done: Plan = { ...rest, updatedAt: at, doneDate: by.date }
  if (by.id !== undefined) done.entryId = by.id
  return done
}

/**
 * День через `months` месяцев: то же число, а нет его в том месяце —
 * последний день месяца. 31.08.2026 + 6 → 28.02.2027.
 */
export function addMonthsToDay(day: DateStr, months: number): DateStr {
  const month = addMonths(monthOf(day), months)
  const last = lastDayOf(month)
  return Number(day.slice(8, 10)) > Number(last.slice(8, 10)) ? last : `${month}-${day.slice(8, 10)}`
}

/**
 * Следующий регулярный план после «Сделано» (Р-29): та же машина, «что
 * сделать», заметка и повтор; срок — день «Сделано» плюс повтор, отсчёт от
 * дня работы, а не от прежнего срока. Ориентир по пробегу не переносится —
 * в новом плане он устарел бы. Повтора нет — null.
 */
export function nextPlan(plan: Plan, by: DoneBy, id: string, at: string): Plan | null {
  const every = everyOf(plan)
  if (every === undefined || !isDateStr(by.date)) return null
  const next: Plan = { id, updatedAt: at, carId: plan.carId, what: plan.what, date: addMonthsToDay(by.date, every), everyMonths: every }
  if (plan.note !== undefined) next.note = plan.note
  return next
}

/**
 * Что записать после «Сделано»: план — сделанным, у регулярного — и
 * следующий. `current` — план, каким он лежит в базе к моменту сохранения:
 * уже сделанный (приехал с другого устройства) или удалённый второго
 * следующего не заводит. Без траты такой план не меняется вовсе: иначе
 * пропала бы ссылка на запись, которой его сделали там.
 */
export function completePlan(current: Plan, by: DoneBy, nextId: string, at: string): Plan[] {
  if (current.doneDate !== undefined || current.deleted) return by.id === undefined ? [] : [markDone(current, by, at)]
  const done = markDone(current, by, at)
  const next = nextPlan(current, by, nextId, at)
  return next ? [done, next] : [done]
}

// ─── «Вернуть в планы» ─────────────────────────────────────────────────────

/**
 * Что стало со следующим планом, которого завело «Сделано»: `untouched` —
 * лежит, каким заведён; `changed` — его меняли или уже сделали; `none` —
 * его нет: план не регулярный или следующий удалён.
 */
export type NextAfterDone = { state: 'untouched'; plan: Plan } | { state: 'changed' | 'none' }

/**
 * Следующий план сделанного `done`. Ссылки между ними в базе нет, поэтому
 * нетронутый узнаётся по полям: всё ровно такое, каким его завело «Сделано».
 * Таких несколько (два устройства сделали план одновременно) — один, заведённый
 * первым. Изменённый — заведённый позже `done` план, у которого совпало два из
 * трёх: машина, «что сделать», срок с повтором.
 */
export function nextAfterDone(done: Plan, plans: readonly Plan[]): NextAfterDone {
  const made = done.doneDate === undefined ? null : nextPlan(done, { date: done.doneDate }, '', '')
  if (!made) return { state: 'none' }
  const others = plans.filter((each) => !each.deleted && each.id !== done.id).sort(byId)
  /** Что совпало из трёх: машина, «что сделать», срок с повтором. */
  const same = (each: Plan) =>
    [each.carId === made.carId, each.what === made.what, each.date === made.date && everyOf(each) === made.everyMonths].filter(Boolean).length
  const untouched = others.find(
    (each) => same(each) === 3 && (each.note ?? '') === (made.note ?? '') && each.odometer === undefined && each.doneDate === undefined,
  )
  if (untouched) return { state: 'untouched', plan: untouched }
  return { state: others.some((each) => each.id > done.id && same(each) >= 2) ? 'changed' : 'none' }
}

/**
 * Что записать по «Вернуть в планы» (Р-34): план снова несделанный, остальное
 * прежнее; нетронутый следующий — с меткой удаления, одной пачкой. `current`
 * и `plans` — из базы: план, который уже вернули или удалили на другом
 * устройстве, не меняется.
 */
export function reopenPlan(current: Plan | undefined, plans: readonly Plan[], at: string): Plan[] {
  if (!current || current.deleted || current.doneDate === undefined) return []
  const { doneDate: _doneDate, entryId: _entryId, ...rest } = current
  const open: Plan = { ...rest, updatedAt: at }
  const next = nextAfterDone(current, plans)
  return next.state === 'untouched' ? [open, { ...next.plan, updatedAt: at, deleted: true }] : [open]
}

export const ENTRY_STAYS = 'Запись в журнале останется — не нужна, удалите её там.'

export const NEXT_STAYS = 'Следующий план останется: вы его меняли.'

/**
 * Вопрос перед «Вернуть в планы» — по строке на то, что ещё случится: запись
 * журнала останется (если она есть), следующий план удалится или останется.
 */
export function reopenQuestion(done: Plan, plans: readonly Plan[], entries: readonly Entry[]): string[] {
  const lines = [`Вернуть «${done.what}» в планы?`]
  if (done.entryId !== undefined && entries.some((entry) => entry.id === done.entryId && !entry.deleted)) lines.push(ENTRY_STAYS)
  const next = nextAfterDone(done, plans)
  if (next.state === 'untouched') lines.push(`Следующий план, ${termText(next.plan)}, удалится: его завело «Сделано».`)
  if (next.state === 'changed') lines.push(NEXT_STAYS)
  return lines
}

/** Подсказка пустых «Планов»: что сюда писать. */
export const EMPTY_HINT =
  'Сюда — что по машине предстоит: ремонт, ТО, совет мастера, «сделать в ближайшее время». ' +
  `Срок — дата, «с… по…», «${TERM_LABELS.every}» — каждые сколько-то месяцев (от ${EVERY_MIN} до ${EVERY_MAX}) — или без срока; ` +
  'когда он придёт, «Главная» скажет об этом строкой. ' +
  'Сделали — «Сделано»: план станет записью в журнале, а «Без траты» закроет его без записи; ' +
  'у регулярного рядом сам появится следующий.'
