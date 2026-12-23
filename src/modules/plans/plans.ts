/**
 * Планы ремонта и ТО по машине (Р-28): форма плана, пришёл ли срок,
 * порядок списка, ориентир по пробегу рядом с последним пробегом журнала
 * и «Сделано» — записью журнала или без траты, — и обратный ход, «Вернуть в
 * планы» (Р-34).
 *
 * Срок — дата, «с… по…», регулярный или без срока. Пришёл, когда дата (у
 * «с… по…» — «с») не позже сегодня: в сам день — «пора», после даты (у
 * «с… по…» — после «по») — «просрочено». Регулярный (Р-29) — срок датой с
 * повтором каждые N месяцев: «Сделано» заводит следующий план от своего
 * дня. Ориентир по пробегу справочный: на срок не влияет (Р-11).
 * Напоминаний нет — о сроке говорят «Планы» и строка на «Главной», когда
 * приложение открыто.
 *
 * Чистые функции, без React и без базы.
 */

import type { Car, Entry, Plan } from '../../app/model.ts'
import { addMonths, formatDateLoose, isDateStr, lastDayOf, monthOf, type DateStr } from '../../shared/core/dates.ts'
import { activeCars, MISSING_CAR } from '../log/cars.ts'
import { KIND_LABELS, newDraft, withKind, type EntryDraft } from '../log/entries.ts'
import { formatNumber, numberInput, parseNumber } from '../log/numbers.ts'
import { lastTaken, parseOdometer, readingDay } from '../log/odometer.ts'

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

// ─── Срок ──────────────────────────────────────────────────────────────────

/**
 * Где план в списке: `overdue` и `due` — срок пришёл; `later` — срок
 * впереди; `none` — без срока; `done` — сделан.
 */
export type PlanState = 'overdue' | 'due' | 'later' | 'none' | 'done'

/** Пометка у плана, срок которого пришёл. */
export const STATE_LABELS: Partial<Record<PlanState, string>> = {
  due: 'пора',
  overdue: 'просрочено',
}

/**
 * Состояние плана в день `day`. Испорченная дата (приехала синхронизацией)
 * срока не даёт — план без срока; испорченное «по» — срок одной датой.
 */
export function planState(plan: Plan, day: DateStr): PlanState {
  if (plan.doneDate !== undefined) return 'done'
  if (plan.date === undefined || !isDateStr(plan.date)) return 'none'
  if (plan.date > day) return 'later'
  const end = plan.until !== undefined && isDateStr(plan.until) ? plan.until : plan.date
  return end < day ? 'overdue' : 'due'
}

/** Пришёл ли срок несделанного плана: дата, у «с… по…» — «с», не позже `day`. */
export function isDue(plan: Plan, day: DateStr): boolean {
  const state = planState(plan, day)
  return state === 'due' || state === 'overdue'
}

/** Сколько живых несделанных планов, у которых пришёл срок, — для строки на «Главной». */
export function dueCount(plans: readonly Plan[], day: DateStr): number {
  return plans.filter((plan) => !plan.deleted && isDue(plan, day)).length
}

/** Строка на «Главной»: «Планы: пора — 2». */
export function dueLineText(count: number): string {
  return `Планы: ${STATE_LABELS.due} — ${count}`
}

const byId = (a: Plan, b: Plan) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

const byDate = (a: Plan, b: Plan) => {
  const left = a.date ?? ''
  const right = b.date ?? ''
  return left !== right ? (left < right ? -1 : 1) : byId(a, b)
}

/** Список «Планов»: несделанные по порядку показа и сделанные отдельно. */
export type PlanList = { open: Plan[]; done: Plan[] }

/**
 * Порядок списка. Сверху — срок пришёл: просроченные, за ними «пора», по дате;
 * дальше — со сроком впереди, от ближайшего; внизу — без срока, в порядке
 * заведения. Сделанные — свежие сверху.
 */
export function listPlans(plans: readonly Plan[], day: DateStr): PlanList {
  const live = plans.filter((plan) => !plan.deleted)
  const of = (state: PlanState) => live.filter((plan) => planState(plan, day) === state)
  const done = of('done').sort((a, b) => {
    const left = a.doneDate ?? ''
    const right = b.doneDate ?? ''
    return left !== right ? (left < right ? 1 : -1) : byId(b, a)
  })
  return {
    open: [...of('overdue').sort(byDate), ...of('due').sort(byDate), ...of('later').sort(byDate), ...of('none').sort(byId)],
    done,
  }
}

/**
 * Срок словами: «срок 12.10.2026», «срок 20.04.2027 · каждые 6 мес.»,
 * «с 01.10.2026 по 31.10.2026», «без срока».
 */
export function termText(plan: Plan): string {
  if (plan.date === undefined) return 'без срока'
  if (plan.until !== undefined) return `с ${formatDateLoose(plan.date)} по ${formatDateLoose(plan.until)}`
  const every = everyOf(plan)
  const term = `срок ${formatDateLoose(plan.date)}`
  return every === undefined ? term : `${term} · каждые ${every} мес.`
}

/** «сделано 12.10.2026», без записи журнала — «… · без траты»; в блоке «Сделано». */
export function doneText(plan: Plan): string {
  if (plan.doneDate === undefined) return ''
  const done = `сделано ${formatDateLoose(plan.doneDate)}`
  return plan.entryId === undefined ? `${done} · без траты` : done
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

/** Последний известный пробег машины: показание и день записи. */
export type Reading = { odometer: number; date: DateStr }

/**
 * Последний пробег машины по журналу — последнее взятое показание, тем же
 * правилом, что «Итоги» (Р-32, `log/odometer.ts`): самое позднее по дате, в
 * один день — большее; не сошедшееся с соседними не берётся. Нет — null.
 */
export function lastReading(carId: string, entries: readonly Entry[]): Reading | null {
  const last = lastTaken(carId, entries)
  return last && { odometer: last.km, date: last.date }
}

/**
 * Ориентир по пробегу словами: «к 120 000 км · сейчас 112 340 км (12.10)».
 * Пробега в журнале нет — только «к 120 000 км». Ориентира нет — пусто.
 */
export function odometerText(plan: Plan, reading: Reading | null, day: DateStr): string {
  if (plan.odometer === undefined) return ''
  // Неразрывный пробел: число не отрывается от «км» на узком экране.
  const target = `к ${formatNumber(plan.odometer, 0)} км`
  if (!reading) return target
  return `${target} · сейчас ${formatNumber(reading.odometer, 0)} км (${readingDay(reading.date, day)})`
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
