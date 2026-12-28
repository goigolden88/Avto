/**
 * Данные для «Спросить ИИ» (Р-41; экран — Я-50 «FamilyCore»): машины, год по
 * месяцам, АЗС подешевле, планы, записи за период и ремонты до него — одним
 * markdown.
 *
 * Своих расчётов здесь нет: числа и слова — те же функции, что у журнала,
 * «Итогов» и «Планов». Месяцы — двенадцать последних, шире выбранного
 * периода: за неделю у машины одна-две записи, по ним ответить не на чем.
 *
 * Читает машины, журнал, планы и валюту — остального нет уже в типе
 * `AskData`. Госномера, причины паузы (Р-50) и «где делал» в тексте нет никогда, заметки плана —
 * пока он не сделан: «Сделано» с записью кладёт её в заметку записи. Имя
 * машины, АЗС, «что делали», нарушение, заметка записи и «что сделать»
 * уходят как вписаны.
 *
 * Чистые функции, без React и без базы.
 */

import type { Car, Entry, EntryKind, Plan, StoreRecord } from '../app/model.ts'
import { sortCars } from '../modules/log/cars.ts'
import { entryDetails, KIND_LABELS, sortEntries } from '../modules/log/entries.ts'
import { formatMoney, formatNumber } from '../modules/log/numbers.ts'
import { odometersOf, readingDay, SUSPECT_TEXT, suspectsText } from '../modules/log/odometer.ts'
import { mileagesOf, PACE_FLAT_TEXT, PACE_NEED_TEXT, PACE_WHY, paceText, type Mileage } from '../modules/log/pace.ts'
import { pauseOn, pauseText } from '../modules/log/pauses.ts'
import {
  basisText,
  CHEAP_SPAN,
  cheapStations,
  EARLY_TEXT,
  fillsCount,
  isNumber,
  kmCostNotes,
  perKmText,
  periodStats,
} from '../modules/log/stats.ts'
import { carLabel, doneText, listPlans, odometerText, planState, STATE_LABELS, termText, type Mileages } from '../modules/plans/plans.ts'
import { readCurrency } from '../modules/prefs/prefs.ts'
import {
  addMonths,
  formatDateLoose,
  formatMonth,
  inPeriod,
  isDateStr,
  monthOf,
  MONTHS_PER_YEAR,
  plural,
  type DateStr,
  type MonthStr,
  type Period,
} from '../shared/core/dates.ts'

/** Что текст читает из слепка базы. Точек, маршрутов, поездок и мест здесь нет нарочно. */
export type AskData = Pick<
  { readonly [S in keyof StoreRecord]: readonly StoreRecord[S][] },
  'cars' | 'entries' | 'plans' | 'prefs'
>

/** Сколько месяцев в таблице, вместе с идущим; за столько же — ремонты. */
export const ASK_MONTHS = MONTHS_PER_YEAR

/** `за последние 12 месяцев` — из константы, а не цифрой в тексте. */
export const ASK_MONTHS_TEXT = `за последние ${ASK_MONTHS} ${plural(ASK_MONTHS, ['месяц', 'месяца', 'месяцев'])}`

/** Столбцы видов — в этом порядке. */
const KIND_COLUMNS: readonly { kind: EntryKind; title: string }[] = [
  { kind: 'fuel', title: 'топливо' },
  { kind: 'repair', title: 'ремонт' },
  { kind: 'wash', title: 'мойка' },
  { kind: 'fine', title: 'штрафы' },
  { kind: 'other', title: 'прочее' },
]

const COLUMNS = ['месяц', 'траты всего', ...KIND_COLUMNS.map((each) => each.title), 'пройдено', 'цена километра', 'основание']

/** Нет записей вида: не ноль. */
const NONE = '—'

// ─── Строки markdown ───────────────────────────────────────────────────────

/** Перенос строки в заметке или названии рвёт и список, и таблицу. */
const oneLine = (text: string) => text.replace(/\s*[\r\n\p{Zl}\p{Zp}]+\s*/gu, ' ').trim()

/** Пункт списка: пустые части не видны. */
const item = (parts: readonly string[]) => `- ${oneLine(parts.filter(Boolean).join(' · '))}`

/** Строка таблицы. Черта бывает в валюте — она строка человека (Р-17). */
const row = (cells: readonly string[]) => `| ${cells.map((cell) => oneLine(cell).replace(/\|/g, '\\|')).join(' | ')} |`

/** Список или строка «чего нет». */
const listOr = (lines: readonly string[], empty: string) => (lines.length === 0 ? [empty] : lines)

// ─── Машины ────────────────────────────────────────────────────────────────

/** Последний пробег с днём и темп с основанием; темпа нет — почему. О паузе скажет `carLine`. */
function mileageParts(mileage: Mileage | undefined, day: DateStr): string[] {
  if (!mileage) return ['пробега в журнале нет']
  const { last } = mileage
  const known = `последний пробег ${formatNumber(last.km, 0)} км (${readingDay(last.date, day)})`
  if (mileage.why === 'paused') return [known]
  if (mileage.pace) return [known, `темп — ${paceText(mileage.pace, day)}`]
  // «Дата появится…» и «даты нет» из `PACE_WHY` — о плане; у машины — сразу, чего не хватает.
  const reasons = { few: `нужно ${PACE_NEED_TEXT}`, flat: PACE_FLAT_TEXT, stale: PACE_WHY.stale }
  return [known, `темпа нет: ${reasons[mileage.why]}`]
}

function carLine(carId: string, cars: readonly Car[], mileages: Mileages, day: DateStr): string {
  const car = cars.find((each) => each.id === carId)
  const fuel = !car ? '' : car.fuel ? `топливо ${car.fuel}` : 'топливо не вписано'
  // Без причины: она остаётся в приложении (Р-50).
  const pause = car && pauseOn(car, day)
  return item([carLabel(carId, cars), fuel, ...mileageParts(mileages.get(carId), day), pause ? pauseText(pause) : ''])
}

// ─── По месяцам ────────────────────────────────────────────────────────────

/** Месяцы таблицы по порядку, последний — идущий. */
function askMonths(day: DateStr): MonthStr[] {
  return Array.from({ length: ASK_MONTHS }, (_, index) => addMonths(monthOf(day), index - ASK_MONTHS + 1))
}

/** Строка месяца — теми же числами, что «Итоги». `own` — записи машины не позже `day`. */
function monthRow(own: readonly Entry[], carId: string, month: MonthStr, day: DateStr, currency: string): string {
  const title = month === monthOf(day) ? `${formatMonth(month)} — идёт, по ${readingDay(day, day)}` : formatMonth(month)
  const stats = periodStats(own, { carId, kind: null, period: { kind: 'month', month } }, day)
  const [cost] = stats.cars
  if (!cost) return row([title, 'записей нет', ...COLUMNS.slice(2).map(() => NONE)])

  const kinds = KIND_COLUMNS.map(({ kind }) => {
    const total = stats.kinds.find((each) => each.kind === kind)
    return total ? formatMoney(total.amount, currency) : NONE
  })
  // «От прошлого показания» — почти у каждого месяца: об этом сказано один раз, над таблицами.
  const notes = kmCostNotes(cost).filter((note) => note !== EARLY_TEXT)
  return row([
    title,
    formatMoney(stats.total, currency),
    ...kinds,
    cost.distance === null ? 'мало данных' : `${formatNumber(cost.distance, 0)} км`,
    perKmText(cost.allMoney, cost.distance, currency),
    [basisText(cost, day), ...notes, suspectsText(cost.suspects)].filter(Boolean).join('; '),
  ])
}

function monthsTable(own: readonly Entry[], carId: string, day: DateStr, currency: string): string[] {
  return [row(COLUMNS), row(COLUMNS.map(() => '---')), ...askMonths(day).map((month) => monthRow(own, carId, month, day, currency))]
}

// ─── АЗС ───────────────────────────────────────────────────────────────────

function stationLines(entries: readonly Entry[], day: DateStr, currency: string): string[] {
  return cheapStations(entries, day).flatMap((group) =>
    group.stations.map((station) =>
      item([
        `${group.fuel}: ${station.name}`,
        `${formatMoney(station.price, currency)}/л`,
        fillsCount(station.count),
        group.stations.length === 1 ? 'сравнить не с чем' : '',
      ]),
    ),
  )
}

// ─── Планы и записи ────────────────────────────────────────────────────────

/** Несделанный план — как на «Планах», но без заметки. */
function planLine(plan: Plan, cars: readonly Car[], mileages: Mileages, day: DateStr): string {
  const odometer = odometerText(plan, mileages.get(plan.carId), day)
  return item([
    plan.what,
    carLabel(plan.carId, cars),
    STATE_LABELS[planState(plan, day, mileages)] ?? '',
    termText(plan, day),
    odometer.text,
    odometer.note,
  ])
}

/** Запись — списком, а не таблицей: в заметке бывает что угодно. */
function entryLine(entry: Entry, cars: readonly Car[], suspects: ReadonlySet<string> | undefined, currency: string): string {
  const suspect = suspects?.has(entry.id) ? ` (${SUSPECT_TEXT})` : ''
  return item([
    formatDateLoose(entry.date),
    carLabel(entry.carId, cars),
    KIND_LABELS[entry.kind] ?? entry.kind,
    formatMoney(entry.amount, currency),
    isNumber(entry.odometer) ? `пробег ${formatNumber(entry.odometer)} км${suspect}` : '',
    entryDetails(entry, currency),
    entry.note ? `заметка: ${entry.note}` : '',
  ])
}

// ─── Текст ─────────────────────────────────────────────────────────────────

/**
 * Данные для ИИ на день `day` за период `period`. Слепок `data` несёт и
 * надгробия — здесь они отсеиваются. Запись с датой позже `day` не входит
 * ни в месяцы, ни в записи; последний пробег, темп и пометки «не сходится» —
 * по всему журналу, как на «Планах» и в журнале.
 */
export function askMarkdown(data: AskData, day: DateStr, period: Period): string {
  const cars = sortCars(data.cars)
  const entries = data.entries.filter((entry) => !entry.deleted)
  const currency = readCurrency(data.prefs)
  const mileages = mileagesOf(entries, cars, day)
  const odometers = odometersOf(entries)

  // Месяц в отборе журнала — до последнего числа: будущее отсеяно до расчёта.
  const past = entries.filter((entry) => isDateStr(entry.date) && entry.date <= day)
  const span: Period = { from: `${addMonths(monthOf(day), 1 - ASK_MONTHS)}-01`, to: day }
  const recent = new Set(past.filter((entry) => inPeriod(entry.date, span)).map((entry) => entry.carId))
  // Машина записи ещё не приехала синхронизацией — её траты всё равно есть.
  const lost = [...recent].filter((id) => !cars.some((car) => car.id === id)).sort()
  const carIds = [...cars.filter((car) => !car.archived || recent.has(car.id)).map((car) => car.id), ...lost]

  const line = (entry: Entry) => entryLine(entry, cars, odometers.get(entry.carId)?.suspects, currency)
  const inside = past.filter((entry) => inPeriod(entry.date, period))
  const repairs = past.filter((entry) => entry.kind === 'repair' && entry.date >= span.from && entry.date < period.from)
  const plans = listPlans(data.plans, day, mileages)
  const done = plans.done.filter((plan) => plan.doneDate !== undefined && inPeriod(plan.doneDate, period))

  const noMonths = `Записей ${ASK_MONTHS_TEXT} нет.`
  const months = carIds.flatMap((carId) => [
    '',
    `### ${oneLine(carLabel(carId, cars))}`,
    '',
    ...(recent.has(carId) ? monthsTable(past.filter((entry) => entry.carId === carId), carId, day, currency) : [noMonths]),
  ])

  return [
    '## Машины',
    '',
    ...listOr(carIds.map((carId) => carLine(carId, cars, mileages, day)), 'Машин нет.'),
    '',
    `## По месяцам, ${ASK_MONTHS_TEXT}`,
    '',
    ...(carIds.length === 0
      ? [noMonths]
      : [
          `Шире выбранного периода. «${NONE}» — записей этого вида нет. Пройдено и цена километра — за отрезок между показаниями одометра, его даты — в «основании».`,
          ...months,
        ]),
    '',
    `## АЗС подешевле: средняя цена литра ${CHEAP_SPAN}, по всем машинам`,
    '',
    ...listOr(stationLines(entries, day, currency), `Заправок с АЗС, топливом и литрами ${CHEAP_SPAN} нет.`),
    '',
    '## Планы',
    '',
    ...listOr(plans.open.map((plan) => planLine(plan, cars, mileages, day)), 'Несделанных планов нет.'),
    '',
    '### Сделано за период',
    '',
    ...listOr(done.map((plan) => item([plan.what, carLabel(plan.carId, cars), doneText(plan)])), 'Сделанных за период нет.'),
    '',
    '## Записи за период',
    '',
    ...listOr(sortEntries(inside).map(line), 'Записей за период нет.'),
    '',
    `## Ремонты раньше периода, ${ASK_MONTHS_TEXT}`,
    '',
    ...listOr(sortEntries(repairs).map(line), 'Ремонтов раньше периода нет.'),
  ].join('\n')
}
