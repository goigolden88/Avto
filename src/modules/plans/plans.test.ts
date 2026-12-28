import { describe, expect, it } from 'vitest'
import type { Car, Entry, Plan } from '../../app/model.ts'
import { addDays } from '../../shared/core/dates.ts'
import { applyEdit } from '../../shared/core/edited.ts'
import { buildEntry, withKind } from '../log/entries.ts'
import { mileagesOf as mileagesWith } from '../log/pace.ts'
import {
  addMonthsToDay,
  buildPlan,
  carLabel,
  checkLineText,
  completePlan,
  daysOfRing,
  DONE_DAY_FUTURE,
  DONE_DAY_MISSING,
  doneDayError,
  doneDraft,
  doneHint,
  doneText,
  dueCount,
  dueLineText,
  EMPTY_HINT,
  ENTRY_STAYS,
  EVERY_MISSING,
  EVERY_WRONG,
  everyOf,
  isDue,
  aheadLineText,
  listPlans,
  markDone,
  newPlanDraft,
  NEXT_STAYS,
  nextPlan,
  odometerDate,
  odometerText,
  PLAN_TOGETHER,
  planCarOptions,
  planDates,
  planDraftOf,
  plansAhead,
  planState,
  plansToCheck,
  plansToRemind,
  remindDays,
  remindText,
  reopenPlan,
  reopenQuestion,
  TERM_LABELS,
  TERMS,
  termOf,
  termText,
  UNTIL_BEFORE,
  WHAT_MISSING,
  whenOf,
  type PlanDraft,
} from './plans.ts'

const at = '2026-10-18T10:00:00.000Z'
const day = '2026-10-18'

/** Неразрывные пробелы разрядов — обычными: так проще сравнивать. */
const plain = (text: string) => text.replace(/[  ]/g, ' ')

function plan(id: string, fields: Partial<Plan> = {}): Plan {
  return { id, updatedAt: at, carId: 'car-1', what: 'заменить колодки', ...fields }
}

function draft(fields: Partial<PlanDraft> = {}): PlanDraft {
  return { ...newPlanDraft('car-1'), what: 'ТО-4', ...fields }
}

function entry(id: string, fields: Partial<Entry> = {}): Entry {
  return { id, updatedAt: at, carId: 'car-1', kind: 'wash', date: '2026-10-01', amount: 500, ...fields }
}

/** Пробег машин; `cars` нужны только там, где есть паузы (Р-50). */
const mileagesOf = (entries: readonly Entry[], on: string, cars: readonly Car[] = []) => mileagesWith(entries, cars, on)

describe('форма плана', () => {
  it('новый — без срока: обязательно только «что сделать»', () => {
    const result = buildPlan(draft(), undefined, 'p-1', at)
    expect(result).toEqual({ ok: true, plan: { id: 'p-1', updatedAt: at, carId: 'car-1', what: 'ТО-4' } })
  })

  it('без «что сделать» и машины не сохранить', () => {
    const result = buildPlan(draft({ what: '  ', carId: '' }), undefined, 'p-1', at)
    expect(result).toEqual({ ok: false, errors: [WHAT_MISSING, 'Выберите машину'] })
  })

  it('к дате — дата обязательна', () => {
    expect(buildPlan(draft({ term: 'date' }), undefined, 'p-1', at)).toEqual({ ok: false, errors: ['Укажите дату срока'] })
    const result = buildPlan(draft({ term: 'date', date: '2026-11-01', until: '2026-12-01' }), undefined, 'p-1', at)
    expect(result.ok && result.plan).toMatchObject({ date: '2026-11-01' })
    expect(result.ok && result.plan.until).toBeUndefined()
  })

  it('«с… по…»: оба дня, «по» раньше «с» — понятная фраза, не сохраняется', () => {
    expect(buildPlan(draft({ term: 'range', date: '2026-11-01' }), undefined, 'p-1', at)).toEqual({
      ok: false,
      errors: ['Укажите, по какой день'],
    })
    expect(buildPlan(draft({ term: 'range', date: '2026-11-10', until: '2026-11-01' }), undefined, 'p-1', at)).toEqual({
      ok: false,
      errors: [UNTIL_BEFORE],
    })
    const same = buildPlan(draft({ term: 'range', date: '2026-11-01', until: '2026-11-01' }), undefined, 'p-1', at)
    expect(same.ok && same.plan).toMatchObject({ date: '2026-11-01', until: '2026-11-01' })
  })

  it('без срока — даты из полей не уходят в план', () => {
    const result = buildPlan(draft({ term: 'none', date: '2026-11-01', until: '2026-12-01' }), undefined, 'p-1', at)
    expect(result.ok && result.plan.date).toBeUndefined()
    expect(result.ok && result.plan.until).toBeUndefined()
  })

  it('о годе спрашивают только у полей выбранного срока (Р-46)', () => {
    const fields = { date: '1026-11-01', until: '1026-12-01' }
    const from = { value: '1026-11-01', was: undefined, use: 'term' }
    expect(planDates(draft({ term: 'none', ...fields }), undefined)).toEqual([])
    expect(planDates(draft({ term: 'date', ...fields }), undefined)).toEqual([from])
    expect(planDates(draft({ term: 'every', ...fields }), undefined)).toEqual([from])
    expect(planDates(draft({ term: 'range', ...fields }), plan('p-1', { date: '1026-11-01' }))).toEqual([
      { value: '1026-11-01', was: '1026-11-01', use: 'term' },
      { value: '1026-12-01', was: undefined, use: 'term' },
    ])
  })

  it('ориентир по пробегу — число с пробелами и запятой; текст и минус — нет', () => {
    const result = buildPlan(draft({ odometer: '120 000' }), undefined, 'p-1', at)
    expect(result.ok && result.plan.odometer).toBe(120_000)
    expect(buildPlan(draft({ odometer: 'скоро' }), undefined, 'p-1', at)).toEqual({ ok: false, errors: ['Ориентир по пробегу — не число'] })
    expect(buildPlan(draft({ odometer: '-5' }), undefined, 'p-1', at).ok).toBe(false)
  })

  it('ориентир — тем же разбором, что пробег записи: «120.000» — 120 000 км (Р-33)', () => {
    for (const odometer of ['120.000', '120,000']) {
      const result = buildPlan(draft({ odometer }), undefined, 'p-1', at)
      expect(result.ok && result.plan.odometer, odometer).toBe(120_000)
    }
    expect(buildPlan(draft({ odometer: '120.0005' }), undefined, 'p-1', at).ok).toBe(false)
  })

  it('правка: id и «сделано» прежние, стёртое поле уходит', () => {
    const base = plan('p-1', { date: '2026-11-01', until: '2026-11-30', odometer: 90_000, note: 'совет мастера', doneDate: '2026-10-10', entryId: 'e-1' })
    const edited = planDraftOf(base)
    expect(edited).toMatchObject({ term: 'range', date: '2026-11-01', until: '2026-11-30', odometer: '90000', note: 'совет мастера' })
    const result = buildPlan({ ...edited, term: 'date', odometer: '', note: '' }, base, 'p-2', '2026-10-19T00:00:00.000Z')
    expect(result).toEqual({
      ok: true,
      plan: { id: 'p-1', updatedAt: '2026-10-19T00:00:00.000Z', carId: 'car-1', what: 'заменить колодки', date: '2026-11-01', doneDate: '2026-10-10', entryId: 'e-1' },
    })
  })
})

describe('правка поверх свежего плана — Р-49', () => {
  const later = '2026-10-19T00:00:00.000Z'
  const build = (from: PlanDraft, base: Plan): Plan => {
    const result = buildPlan(from, base, 'другой', later)
    if (!result.ok) throw new Error(result.errors.join('; '))
    return result.plan
  }

  it('нетронутая форма ничего не пишет, хотя сборка поля приводит', () => {
    const opened = plan('p-1', { what: ' ТО-4 ', date: '2026-11-01', everyMonths: 0, note: '' })
    const same = build(planDraftOf(opened), opened)
    expect(same).toMatchObject({ what: 'ТО-4' })
    expect(same.everyMonths).toBeUndefined()
    const result = applyEdit(opened, opened, same, { untouched: same, together: PLAN_TOGETHER })
    expect(result).toEqual({ kind: 'saved', record: opened })
  })

  it('там сменили вид срока, здесь — дату: срок из формы целиком, «сделано» — свежее', () => {
    const opened = plan('p-1', { date: '2026-11-01' })
    const lying = { ...opened, until: '2026-11-30', doneDate: '2026-10-18' }
    const edited = build({ ...planDraftOf(opened), date: '2026-12-01' }, opened)
    const result = applyEdit(lying, opened, edited, { untouched: build(planDraftOf(opened), opened), together: PLAN_TOGETHER })
    expect(result).toMatchObject({ kind: 'over', fields: ['until'], record: { date: '2026-12-01', doneDate: '2026-10-18' } })
    expect(result.kind === 'over' && result.record.until).toBeUndefined()
  })
})

describe('регулярный срок', () => {
  it('кнопок четыре: «Регулярно» — между «С… по…» и «Без срока»', () => {
    expect(TERMS.map((term) => TERM_LABELS[term])).toEqual(['К дате', 'С… по…', 'Регулярно', 'Без срока'])
  })

  it('первый срок и повтор — в плане', () => {
    const result = buildPlan(draft({ term: 'every', date: '2026-10-20', every: '6' }), undefined, 'p-1', at)
    expect(result).toEqual({
      ok: true,
      plan: { id: 'p-1', updatedAt: at, carId: 'car-1', what: 'ТО-4', date: '2026-10-20', everyMonths: 6 },
    })
    expect(buildPlan(draft({ term: 'every', every: '6' }), undefined, 'p-1', at)).toEqual({ ok: false, errors: ['Укажите дату первого срока'] })
  })

  it('повтор пустой, ноль, дробный, больше 120, не число — понятная фраза, не сохраняется', () => {
    const of = (every: string) => buildPlan(draft({ term: 'every', date: '2026-10-20', every }), undefined, 'p-1', at)
    expect(of('')).toEqual({ ok: false, errors: [EVERY_MISSING] })
    for (const wrong of ['0', '6,5', '121', 'полгода', '-6']) expect(of(wrong)).toEqual({ ok: false, errors: [EVERY_WRONG] })
    expect(EVERY_WRONG).toBe('Повтор — целое число месяцев от 1 до 120')
    expect(of('1').ok && of('120').ok).toBe(true)
  })

  it('у других видов срока повтор из поля не уходит в план', () => {
    for (const term of ['date', 'range', 'none'] as const) {
      const result = buildPlan(draft({ term, date: '2026-10-20', until: '2026-10-30', every: '6' }), undefined, 'p-1', at)
      expect(result.ok && result.plan.everyMonths).toBeUndefined()
    }
  })

  it('правка: форма видит повтор; переключили срок — повтор пропал', () => {
    const base = plan('p-1', { date: '2026-10-20', everyMonths: 12, note: 'полис' })
    const edited = planDraftOf(base)
    expect(edited).toMatchObject({ term: 'every', date: '2026-10-20', every: '12' })
    const result = buildPlan({ ...edited, term: 'date' }, base, 'p-2', at)
    expect(result).toEqual({ ok: true, plan: { id: 'p-1', updatedAt: at, carId: 'car-1', what: 'заменить колодки', date: '2026-10-20', note: 'полис' } })
  })

  it('испорченный повтор (дробь, ноль, минус, рядом с «по») — план как «К дате»', () => {
    for (const everyMonths of [2.5, 0, -3, 121]) {
      const broken = plan('p', { date: '2026-10-20', everyMonths })
      expect(everyOf(broken)).toBeUndefined()
      expect(termOf(broken)).toBe('date')
      expect(termText(broken)).toBe('срок 20.10.2026')
      expect(planDraftOf(broken)).toMatchObject({ term: 'date', every: '' })
    }
    expect(termOf(plan('p', { date: '2026-10-20', until: '2026-10-30', everyMonths: 6 }))).toBe('range')
    expect(everyOf(plan('p', { everyMonths: 6 }))).toBeUndefined()
  })

  it('«пора», «просрочено» и место в списке — как у срока датой', () => {
    const every = (date: string) => plan(`every-${date}`, { date, everyMonths: 6 })
    expect(planState(every('2026-10-19'), day)).toBe('later')
    expect(planState(every(day), day)).toBe('due')
    expect(planState(every('2026-10-17'), day)).toBe('overdue')
    expect(dueCount([every(day), every('2026-10-17'), every('2026-10-19')], day)).toBe(2)
    const list = listPlans([plan('none'), every('2026-10-19'), plan('date', { date: '2026-10-25' }), every('2026-10-01')], day)
    expect(list.open.map((each) => each.id)).toEqual(['every-2026-10-01', 'every-2026-10-19', 'date', 'none'])
  })

  it('срок словами — с повтором', () => {
    expect(termText(plan('p', { date: '2027-04-20', everyMonths: 6 }))).toBe('срок 20.04.2027 · каждые 6 мес.')
  })

  it('подсказка пустых «Планов» называет регулярный срок', () => {
    expect(EMPTY_HINT).toContain('«Регулярно»')
    expect(EMPTY_HINT).toContain('от 1 до 120')
    expect(EMPTY_HINT).toContain('«Без траты»')
  })
})

describe('дата плюс месяцы', () => {
  it('то же число; нет его в месяце — последний день', () => {
    expect(addMonthsToDay('2026-10-20', 6)).toBe('2027-04-20')
    expect(addMonthsToDay('2026-08-31', 6)).toBe('2027-02-28')
    expect(addMonthsToDay('2027-08-31', 6)).toBe('2028-02-29')
    expect(addMonthsToDay('2026-01-31', 1)).toBe('2026-02-28')
    expect(addMonthsToDay('2026-03-31', 1)).toBe('2026-04-30')
    expect(addMonthsToDay('2026-12-15', 12)).toBe('2027-12-15')
    expect(addMonthsToDay('2026-05-01', 120)).toBe('2036-05-01')
  })
})

describe('пришёл ли срок', () => {
  it('дата: раньше — «позже», в день — «пора», после — «просрочено»', () => {
    expect(planState(plan('p', { date: '2026-10-19' }), day)).toBe('later')
    expect(planState(plan('p', { date: day }), day)).toBe('due')
    expect(planState(plan('p', { date: '2026-10-17' }), day)).toBe('overdue')
  })

  it('«с… по…»: «пора» с первого дня и по последний, «просрочено» после «по»', () => {
    const range = { date: '2026-10-10', until: '2026-10-25' }
    expect(planState(plan('p', range), '2026-10-09')).toBe('later')
    expect(planState(plan('p', range), '2026-10-10')).toBe('due')
    expect(planState(plan('p', range), '2026-10-25')).toBe('due')
    expect(planState(plan('p', range), '2026-10-26')).toBe('overdue')
  })

  it('без срока, сделанный, испорченная дата — срок не приходит', () => {
    expect(planState(plan('p'), day)).toBe('none')
    expect(planState(plan('p', { date: '2026-10-01', doneDate: '2026-10-02' }), day)).toBe('done')
    expect(planState(plan('p', { date: 'вчера' }), day)).toBe('none')
    expect(isDue(plan('p'), day)).toBe(false)
  })

  it('ориентир без пробега в журнале на срок не влияет', () => {
    expect(planState(plan('p', { odometer: 1 }), day)).toBe('none')
    expect(planState(plan('p', { date: '2026-12-01', odometer: 1 }), day)).toBe('later')
  })

  it('для «Главной»: только живые несделанные с пришедшим сроком', () => {
    const plans = [
      plan('a', { date: '2026-10-01' }),
      plan('b', { date: '2026-10-10', until: '2026-10-30' }),
      plan('c', { date: '2026-10-19' }),
      plan('d'),
      plan('e', { date: '2026-10-01', doneDate: '2026-10-02' }),
      plan('f', { date: '2026-10-01', deleted: true }),
    ]
    expect(dueCount(plans, day)).toBe(2)
    expect(dueCount([], day)).toBe(0)
    expect(dueLineText(2)).toBe('Планы: пора — 2')
  })
})

describe('порядок списка', () => {
  it('сверху пришедшие (просроченные, затем «пора»), дальше по сроку от ближайшего, внизу без срока', () => {
    const plans = [
      plan('01-none-b'),
      plan('02-later-far', { date: '2026-12-01' }),
      plan('03-due-range', { date: '2026-10-01', until: '2026-10-31' }),
      plan('04-overdue', { date: '2026-10-12' }),
      plan('05-later-near', { date: '2026-10-20' }),
      plan('00-none-a'),
      plan('06-due-today', { date: day }),
      plan('07-done-old', { doneDate: '2026-09-01' }),
      plan('08-done-new', { doneDate: '2026-10-15' }),
      plan('09-deleted', { deleted: true }),
    ]
    const list = listPlans(plans, day)
    expect(list.open.map((each) => each.id)).toEqual([
      '04-overdue',
      '03-due-range',
      '06-due-today',
      '05-later-near',
      '02-later-far',
      '00-none-a',
      '01-none-b',
    ])
    expect(list.done.map((each) => each.id)).toEqual(['08-done-new', '07-done-old'])
  })

  it('срок словами', () => {
    expect(termText(plan('p'))).toBe('без срока')
    expect(termText(plan('p', { date: '2026-11-01' }))).toBe('срок 01.11.2026')
    expect(termText(plan('p', { date: '2026-11-01', until: '2026-11-30' }))).toBe('с 01.11.2026 по 30.11.2026')
  })
})

describe('машина плана', () => {
  const cars: Car[] = [
    { id: 'car-1', updatedAt: at, name: 'Солярис' },
    { id: 'car-2', updatedAt: at, name: 'Нива', archived: true },
    { id: 'car-3', updatedAt: at, name: 'Старая', deleted: true },
  ]

  it('имя видно; в архиве — с пометкой; нет машины — «машина не найдена»', () => {
    expect(carLabel('car-1', cars)).toBe('Солярис')
    expect(carLabel('car-2', cars)).toBe('Нива · в архиве')
    expect(carLabel('car-3', cars)).toBe('машина не найдена')
  })

  it('новому плану архивную не выбрать; у плана архивной она остаётся в выборе', () => {
    expect(planCarOptions(cars, 'car-1').map((each) => each.name)).toEqual(['Солярис'])
    expect(planCarOptions(cars, 'car-2').map((each) => each.name)).toEqual(['Солярис', 'Нива — в архиве'])
  })
})

describe('ориентир по пробегу', () => {
  const entries = [
    entry('01J0000000000000000000000A', { date: '2026-10-12', odometer: 112_340 }),
    entry('01J0000000000000000000000B', { date: '2026-10-12', odometer: 112_300 }),
    entry('01J0000000000000000000000C', { date: '2026-10-14' }),
    entry('01J0000000000000000000000D', { date: '2026-10-15', odometer: 120_000, deleted: true }),
    entry('01J0000000000000000000000E', { date: '2026-10-16', odometer: 999, carId: 'car-2' }),
    entry('01J0000000000000000000000F', { date: 'вчера', odometer: 130_000 }),
    entry('01J00000000000000000000000', { date: '2026-09-01', odometer: 110_000 }),
  ]

  it('последний пробег машины — по дате, в один день — большее показание; без одометра, удалённые и чужие — мимо', () => {
    expect(mileagesOf(entries, day).get('car-1')?.last).toMatchObject({ km: 112_340, date: '2026-10-12' })
    expect(mileagesOf(entries, day).get('car-9')).toBeUndefined()
  })

  it('показание, которое не сходится с соседними, последним не бывает (Р-32)', () => {
    const typo = entry('01J0000000000000000000000G', { date: '2026-10-17', odometer: 1_123_900 })
    expect(mileagesOf([...entries, typo], day).get('car-1')?.last).toMatchObject({ km: 112_340, date: '2026-10-12' })
  })
})

describe('дата по пробегу — Р-36', () => {
  /** Показания машины: за сколько дней до `from` и сколько километров. */
  const log = (list: readonly (readonly [ago: number, km: number])[], from = day, carId = 'car-1') =>
    list.map(([ago, odometer], i) => entry(`${carId}-${i}`, { carId, date: addDays(from, -ago), odometer }))
  /** 40 км в день, последнее показание — 112 400 км десять дней назад: сегодня около 112 800. */
  const STEADY = [[100, 108_800], [55, 110_600], [10, 112_400]] as const
  const lines = (fields: Partial<Plan>, entries: readonly Entry[], today = day) => {
    const { text, note } = odometerText(plan('p', fields), mileagesOf(entries, today).get('car-1'), today)
    return [plain(text), plain(note)]
  }
  const BASIS = 'по 3 показаниям с 10.07, 40 км в день'

  it.each([
    { name: 'темп есть — месяц', odometer: 116_000, text: 'к 116 000 км · сейчас около 112 800 км · примерно в январе 2027' },
    { name: 'тот же год — без года', odometer: 114_600, text: 'к 114 600 км · сейчас около 112 800 км · примерно в декабре' },
    { name: 'меньше 45 дней — недели', odometer: 113_640, text: 'к 113 640 км · сейчас около 112 800 км · примерно через 3 недели' },
    { name: '44 дня — ещё недели', odometer: 114_560, text: 'к 114 560 км · сейчас около 112 800 км · примерно через 6 недель' },
    { name: 'неделя — без числа', odometer: 113_080, text: 'к 113 080 км · сейчас около 112 800 км · примерно через неделю' },
    { name: 'меньше недели — дни', odometer: 113_000, text: 'к 113 000 км · сейчас около 112 800 км · примерно через 5 дней' },
    { name: 'завтра', odometer: 112_840, text: 'к 112 840 км · сейчас около 112 800 км · примерно завтра' },
    { name: 'больше двух лет', odometer: 142_100, text: 'к 142 100 км · сейчас около 112 800 км · больше чем через два года' },
    { name: 'по расчёту проехали', odometer: 112_800, text: 'к 112 800 км · сейчас около 112 800 км · по расчёту — уже, проверьте одометр' },
  ])('$name', ({ odometer, text }) => {
    expect(lines({ odometer }, log(STEADY))).toEqual([text, BASIS])
  })

  it('журнал дошёл — «пора по пробегу» с показанием и его днём, и без темпа тоже', () => {
    expect(lines({ odometer: 112_400 }, log(STEADY))).toEqual(['пора по пробегу: 112 400 км (08.10)', ''])
    expect(lines({ odometer: 112_000 }, log([[100, 112_400]]))).toEqual(['пора по пробегу: 112 400 км (10.07)', ''])
  })

  it('темпа нет — последний пробег и причина; пробега нет — только ориентир; ориентира нет — ничего', () => {
    expect(lines({ odometer: 120_000 }, log([[6, 112_340]]))).toEqual([
      'к 120 000 км · сейчас 112 340 км (12.10)',
      'дата появится, когда будет три показания за месяц',
    ])
    expect(lines({ odometer: 120_000 }, log([[292, 112_340]]))).toEqual([
      'к 120 000 км · сейчас 112 340 км (30.12.2025)',
      'последний пробег давно — впишите свежий',
    ])
    expect(lines({ odometer: 120_000 }, [])).toEqual(['к 120 000 км', ''])
    expect(lines({}, log(STEADY))).toEqual(['', ''])
    expect(lines({ odometer: Number.NaN }, log(STEADY))).toEqual(['', ''])
  })

  it('последнему показанию 45 дней — дата есть, 46 — нет', () => {
    const stood = (ago: number) => log([[ago + 60, 108_000], [ago + 30, 109_200], [ago, 110_400]])
    expect(lines({ odometer: 120_000 }, stood(45))[0]).toContain('примерно в')
    expect(lines({ odometer: 120_000 }, stood(46))[1]).toBe('последний пробег давно — впишите свежий')
  })

  it('через Новый год — с годом', () => {
    const december = '2026-12-20'
    expect(lines({ odometer: 115_000 }, log(STEADY, december), december)[0]).toContain('примерно в феврале 2027')
  })

  it('расчётная дата: ошибочное показание её не меняет, чужая машина — тоже', () => {
    const target = plan('p', { odometer: 116_000 })
    const dateOf = (entries: readonly Entry[]) => odometerDate(target, mileagesOf(entries, day).get('car-1'))
    expect(dateOf(log(STEADY))).toBe('2027-01-06')
    const typo = entry('typo', { date: addDays(day, -30), odometer: 1_116_000 })
    expect(dateOf([...log(STEADY), typo])).toBe('2027-01-06')
    expect(dateOf([...log(STEADY), ...log([[60, 1_000], [30, 9_000], [0, 17_000]], day, 'car-2')])).toBe('2027-01-06')
    expect(dateOf(log([[0, 116_000]]))).toBeNull()
    expect(dateOf([])).toBeNull()
  })

  it('«пора» — только по журналу: расчёт прошёл — ещё нет, сделанный и удалённый — тоже нет', () => {
    const mileages = mileagesOf(log(STEADY), day)
    expect(planState(plan('p', { odometer: 112_500 }), day, mileages)).toBe('later')
    expect(planState(plan('p', { odometer: 112_400 }), day, mileages)).toBe('due')
    const plans = [
      plan('a', { odometer: 112_000 }),
      plan('b', { odometer: 112_500 }),
      plan('c', { odometer: 112_000, doneDate: '2026-10-10' }),
      plan('d', { odometer: 112_000, deleted: true }),
      plan('e', { odometer: 112_000, carId: 'car-2' }),
      plan('f', { date: '2026-10-01' }),
    ]
    expect(dueCount(plans, day, mileages)).toBe(2)
  })

  it('и дата, и пробег: «пора» по тому, что раньше', () => {
    const mileages = mileagesOf(log(STEADY), day)
    expect(planState(plan('p', { date: '2026-12-01', odometer: 112_000 }), day, mileages)).toBe('due')
    expect(planState(plan('p', { date: day, odometer: 130_000 }), day, mileages)).toBe('due')
    expect(planState(plan('p', { date: '2026-10-01', odometer: 112_000 }), day, mileages)).toBe('overdue')
  })

  it('порядок: просрочено, пора по дате и пробегу, ближайшее из срока и расчётной даты, внизу — без них', () => {
    const plans = [
      plan('01-none'),
      plan('02-none-far-car', { odometer: 1, carId: 'car-9' }),
      plan('03-km-january', { odometer: 116_000 }),
      plan('04-date-december', { date: '2026-12-01' }),
      plan('05-date-far-km-soon', { date: '2027-05-01', odometer: 113_200 }),
      plan('06-km-passed', { odometer: 112_500 }),
      plan('07-due-date', { date: day }),
      plan('08-due-km', { odometer: 112_000 }),
      plan('09-overdue', { date: '2026-10-12' }),
    ]
    expect(listPlans(plans, day, mileagesOf(log(STEADY), day)).open.map((each) => each.id)).toEqual([
      '09-overdue',
      '08-due-km',
      '07-due-date',
      '06-km-passed',
      '05-date-far-km-soon',
      '04-date-december',
      '03-km-january',
      '01-none',
      '02-none-far-car',
    ])
  })

  it('срок впереди — «через 28 дней» рядом; дальше 90 дней и прошедший — только дата', () => {
    const term = (date: string, fields: Partial<Plan> = {}) => plain(termText(plan('p', { date, ...fields }), day))
    expect(termText(plan('p', { date: '2026-11-15' }), day)).toContain('через 28 дней')
    expect(term(day)).toBe('срок 18.10.2026 · сегодня')
    expect(term('2026-10-19')).toBe('срок 19.10.2026 · завтра')
    expect(term('2026-11-15')).toBe('срок 15.11.2026 · через 28 дней')
    expect(term(addDays(day, 90))).toBe('срок 16.01.2027 · через 90 дней')
    expect(term(addDays(day, 91))).toBe('срок 17.01.2027')
    expect(term('2026-10-17')).toBe('срок 17.10.2026')
    expect(term('2026-10-20', { until: '2026-10-30' })).toBe('с 20.10.2026 по 30.10.2026 · через 2 дня')
    expect(term('2026-10-20', { everyMonths: 6 })).toBe('срок 20.10.2026 · через 2 дня · каждые 6 мес.')
    expect(term('вчера')).toBe('срок вчера')
  })

  describe('«Что впереди» и «Проверьте одометр»', () => {
    const cars: Car[] = [
      { id: 'car-1', updatedAt: at, name: 'Солярис' },
      { id: 'car-2', updatedAt: at, name: 'Нива', archived: true },
    ]
    const mileages = mileagesOf(log(STEADY), day)
    const line = (plans: readonly Plan[]) => plain(aheadLineText(plansAhead(plans, cars, day, mileages), day, mileages))
    const checks = (plans: readonly Plan[]) => checkLineText(plansToCheck(plans, cars, day, mileages))
    const oil = plan('1', { what: 'Масло', odometer: 112_500 })
    const policy = plan('8', { what: 'ОСАГО', date: '2026-10-30' })
    const service = plan('9', { what: 'ТО-2', odometer: 113_640 })

    it('до двух ближайших: срок — точно, по пробегу — примерно', () => {
      const later = plan('3', { what: 'ТО', date: '2026-11-17' })
      expect(line([service, later, policy])).toBe('Что впереди: ОСАГО — через 12 дней · ТО-2 — примерно через 3 недели')
      expect(line([later])).toBe('Что впереди: ТО — через 30 дней')
    })

    it('дальше 30 дней, «пора», без срока, сделанный, удалённый и машина в архиве — не впереди', () => {
      expect(
        line([
          plan('1', { date: '2026-11-18' }),
          plan('2', { odometer: 114_040 }),
          plan('3', { date: day }),
          plan('4', { odometer: 112_000 }),
          plan('5'),
          plan('6', { date: '2026-10-20', doneDate: '2026-10-10' }),
          plan('7', { date: '2026-10-20', deleted: true }),
          plan('8', { date: '2026-10-20', carId: 'car-2' }),
        ]),
      ).toBe('')
      expect(line([])).toBe('')
    })

    it('по расчёту проехали, а в журнале нет — план не пропадает: своя строка, а два ближайших — на месте', () => {
      expect(checks([oil])).toBe('Проверьте одометр: Масло — по расчёту уже проехали')
      expect(line([oil])).toBe('')
      const plans = [oil, service, policy]
      expect(checks(plans)).toBe('Проверьте одометр: Масло — по расчёту уже проехали')
      expect(line(plans)).toBe('Что впереди: ОСАГО — через 12 дней · ТО-2 — примерно через 3 недели')
      expect(dueCount(plans, day, mileages)).toBe(0)
    })

    it('таких несколько — раньше проеханные вперёд, не больше двух названий; ближайшие планы не вытеснены', () => {
      const belt = plan('2', { what: 'Ремень', odometer: 112_800 })
      const plugs = plan('3', { what: 'Свечи', odometer: 112_440 })
      const filter = plan('4', { what: 'Фильтр', odometer: 112_700 })
      expect(checks([oil, belt])).toBe('Проверьте одометр: Масло · Ремень — по расчёту уже проехали')
      expect(checks([oil, belt, plugs])).toBe('Проверьте одометр: Свечи · Масло и ещё 1 — по расчёту уже проехали')
      expect(checks([oil, belt, plugs, filter])).toBe('Проверьте одометр: Свечи · Масло и ещё 2 — по расчёту уже проехали')
      expect(line([oil, belt, plugs, service, policy])).toBe('Что впереди: ОСАГО — через 12 дней · ТО-2 — примерно через 3 недели')
    })

    it('ориентир по расчёту проехали, а срок через 12 дней — план в обеих строках, во второй — срок и место по нему', () => {
      const both = plan('1', { what: 'Масло', date: '2026-10-30', odometer: 112_500 })
      const sooner = plan('2', { what: 'Мойка', date: '2026-10-20' })
      expect(checks([both, sooner])).toBe('Проверьте одометр: Масло — по расчёту уже проехали')
      expect(line([both, sooner])).toBe('Что впереди: Мойка — через 2 дня · Масло — через 12 дней')
      // Срок дальше показа — только просьба проверить одометр.
      const far = plan('3', { what: 'Масло', date: '2027-10-30', odometer: 112_500 })
      expect(checks([far])).toContain('Масло')
      expect(line([far])).toBe('')
    })

    it('срок сегодня — «пора», а не «проверьте» и не «впереди»', () => {
      const now = plan('1', { date: day, odometer: 112_500 })
      expect(dueCount([now], day, mileages)).toBe(1)
      expect([checks([now]), line([now])]).toEqual(['', ''])
    })

    it('машина в архиве, сделанный, удалённый — одометр проверять не просят', () => {
      const both = mileagesOf([...log(STEADY), ...log(STEADY, day, 'car-2')], day)
      const archived = plan('1', { odometer: 112_500, date: '2026-10-30', carId: 'car-2' })
      expect(odometerDate(archived, both.get('car-2'))).not.toBeNull()
      expect(plansToCheck([archived], cars, day, both)).toEqual([])
      expect(plansAhead([archived], cars, day, both)).toEqual([])
      expect(checks([{ ...oil, doneDate: '2026-10-10' }, { ...oil, deleted: true }])).toBe('')
      expect(checks([])).toBe('')
    })

    it('вписали пробег: дошёл до ориентира — «пора»; не дошёл — новая дата впереди или ничего, если она далеко', () => {
      const after = (odometer: number, target: Plan) => {
        const fresh = mileagesOf([...log(STEADY), entry('fresh', { date: day, odometer })], day)
        return {
          due: dueCount([target], day, fresh),
          check: checkLineText(plansToCheck([target], cars, day, fresh)),
          ahead: plain(aheadLineText(plansAhead([target], cars, day, fresh), day, fresh)),
        }
      }
      expect(after(112_550, oil)).toEqual({ due: 1, check: '', ahead: '' })
      expect(after(112_420, oil)).toEqual({ due: 0, check: '', ahead: 'Что впереди: Масло — примерно через 3 дня' })
      // Почти не ездили: темп упал, до ориентира больше месяца.
      const slow = mileagesOf(log([[60, 112_300], [30, 112_350], [0, 112_400]]), day)
      expect(plansToCheck([oil], cars, day, slow)).toEqual([])
      expect(plansAhead([oil], cars, day, slow)).toEqual([])
    })
  })

  describe('машина на паузе — Р-50', () => {
    const paused: Car = { id: 'car-1', updatedAt: at, name: 'Солярис', pauses: [{ from: '2026-10-12', why: 'в гараже' }] }
    const mileages = mileagesOf(log(STEADY), day, [paused])
    const text = (fields: Partial<Plan>, on = day, cars: readonly Car[] = [paused]) => {
      const { text: line, note } = odometerText(plan('p', fields), mileagesOf(log(STEADY), on, cars).get('car-1'), on)
      return [plain(line), plain(note)]
    }

    it('последний пробег с днём и «машина на паузе» — без даты и просьб, даже если ориентир пройден или прошло полгода', () => {
      expect(text({ odometer: 120_000 })).toEqual(['к 120 000 км · сейчас 112 400 км (08.10)', 'машина на паузе с 12.10'])
      expect(text({ odometer: 112_000 })).toEqual(['к 112 000 км · сейчас 112 400 км (08.10)', 'машина на паузе с 12.10'])
      expect(text({ odometer: 120_000 }, '2027-04-10')).toEqual([
        'к 120 000 км · сейчас 112 400 км (08.10.2026)',
        'машина на паузе с 12.10.2026',
      ])
    })

    it('ориентир молчит: ни «пора», ни «проверьте одометр», ни «впереди»', () => {
      const plans = [112_000, 112_500, 113_640].map((odometer, i) => plan(`p-${i}`, { odometer }))
      expect(plans.map((each) => planState(each, day, mileages))).toEqual(['none', 'none', 'none'])
      expect(dueCount(plans, day, mileages)).toBe(0)
      expect(plansToCheck(plans, [paused], day, mileages)).toEqual([])
      expect(plansAhead(plans, [paused], day, mileages)).toEqual([])
      // Паузы нет — у тех же планов «пора», «проверьте» и «впереди».
      const riding = mileagesOf(log(STEADY), day)
      expect(plans.map((each) => planState(each, day, riding))).toEqual(['due', 'later', 'later'])
    })

    it('срок работает как раньше; и срок, и ориентир — только по сроку', () => {
      const state = (fields: Partial<Plan>) => planState(plan('p', fields), day, mileages)
      expect(state({ date: day })).toBe('due')
      expect(state({ date: '2026-10-01' })).toBe('overdue')
      expect(state({ date: '2026-10-30', odometer: 112_000 })).toBe('later')
      const policy = plan('p', { what: 'ОСАГО', date: '2026-10-30', odometer: 112_500 })
      expect(whenOf(policy, mileages.get('car-1'))).toEqual({ date: '2026-10-30', about: false })
      expect(plain(aheadLineText(plansAhead([policy], [paused], day, mileages), day, mileages))).toBe('Что впереди: ОСАГО — через 12 дней')
    })

    it('уведомление о сроке приходит и на паузе', () => {
      expect(plansToRemind([plan('p', { date: day })], [paused], day)).toHaveLength(1)
    })

    it('после паузы дата плана — без дней стоянки', () => {
      const back: Car = { ...paused, pauses: [{ from: '2026-10-12', to: '2027-03-15' }] }
      const on = '2027-03-16'
      // С 08.10 ездили 4 дня: 112 400 + 160; до 116 000 — 90 дней езды от 08.10.
      expect(text({ odometer: 116_000 }, on, [back])).toEqual([
        'к 116 000 км · сейчас около 112 600 км · примерно в июне',
        'по 3 показаниям с 10.07.2026, 40 км в день',
      ])
      expect(odometerDate(plan('p', { odometer: 116_000 }), mileagesOf(log(STEADY), on, [back]).get('car-1'))).toBe('2027-06-10')
      expect(planState(plan('p', { odometer: 112_000 }), on, mileagesOf(log(STEADY), on, [back]))).toBe('due')
    })
  })
})

describe('напоминание о сроке (Р-39)', () => {
  const solaris: Car = { id: 'car-1', updatedAt: at, name: 'Солярис' }
  const niva: Car = { id: 'car-2', updatedAt: at, name: 'Нива' }
  const ids = (plans: readonly Plan[], cars: readonly Car[] = [solaris], on = day) =>
    plansToRemind(plans, cars, on).map((each) => each.id)
  const text = (plans: readonly Plan[], cars: readonly Car[] = [solaris], on = day) =>
    remindText(plansToRemind(plans, cars, on), cars, on)

  it('срок сегодня — зовёт, вчера и завтра — нет', () => {
    expect(ids([plan('p-1', { date: day }), plan('p-2', { date: addDays(day, -1) }), plan('p-3', { date: addDays(day, 1) })])).toEqual(['p-1'])
  })

  it('через 14 дней — только повтор раз в год и реже', () => {
    const date = addDays(day, 14)
    expect(
      ids([
        plan('p-1', { date, everyMonths: 12 }),
        plan('p-2', { date, everyMonths: 6 }),
        plan('p-3', { date }),
        plan('p-4', { date, everyMonths: 24 }),
        plan('p-5', { date: addDays(day, 13), everyMonths: 12 }),
        // Испорченный повтор и повтор рядом с «по» — не повтор.
        plan('p-6', { date, everyMonths: 12.5 }),
        plan('p-7', { date, everyMonths: 12, until: addDays(day, 20) }),
      ]),
    ).toEqual(['p-1', 'p-4'])
  })

  it('«с… по…» — первый день, а не середина и не последний', () => {
    const range = plan('p-1', { date: day, until: addDays(day, 5) })
    expect(ids([range])).toEqual(['p-1'])
    expect(ids([range], [solaris], addDays(day, 3))).toEqual([])
    expect(ids([range], [solaris], addDays(day, 5))).toEqual([])
  })

  it('сделанный, удалённый, без срока, с испорченной датой, машина в архиве или удалена — молчат', () => {
    const silent = [
      plan('p-1', { date: day, doneDate: day }),
      plan('p-2', { date: day, deleted: true }),
      plan('p-3', { odometer: 100 }),
      plan('p-4', { date: '2026-13-45' }),
    ]
    expect(ids(silent)).toEqual([])
    expect(remindDays(silent, [solaris], day)).toEqual([])
    expect(ids([plan('p-5', { date: day })], [{ ...solaris, archived: true }])).toEqual([])
    expect(ids([plan('p-5', { date: day })], [{ ...solaris, deleted: true }])).toEqual([])
    // Машина ещё не приехала синхронизацией — срок от этого не пропадает.
    expect(ids([plan('p-5', { date: day })], [])).toEqual(['p-5'])
  })

  it('дни звонков: со вчера и на 60 дней вперёд, один день — один раз', () => {
    const plans = [
      plan('p-1', { date: addDays(day, -2) }),
      plan('p-2', { date: addDays(day, -1) }),
      plan('p-3', { date: day }),
      plan('p-4', { date: day }),
      plan('p-5', { date: addDays(day, 60), everyMonths: 12 }),
      plan('p-6', { date: addDays(day, 61) }),
    ]
    expect(remindDays(plans, [solaris], day)).toEqual([addDays(day, -1), day, addDays(day, 46), addDays(day, 60)])
    expect(remindDays([], [solaris], day)).toEqual([])
  })

  it('звонок говорит о своём дне: сегодня; опоздавший — о вчерашнем; отзвонившее вчера второй раз не зовёт', () => {
    const now = new Date(2026, 9, 18, 12, 0, 30)
    const today = new Date(2026, 9, 18, 12)
    const yesterday = new Date(2026, 9, 17, 12)
    expect(daysOfRing([today, new Date(2026, 9, 20, 12)], now)).toEqual(['2026-10-18'])
    // Вчерашний ещё ждал, сегодняшнему рано.
    expect(daysOfRing([yesterday, today], new Date(2026, 9, 18, 8))).toEqual(['2026-10-17'])
    // Телефон молчал сутки — об обоих днях.
    expect(daysOfRing([today, yesterday], now)).toEqual(['2026-10-17', '2026-10-18'])
    // Не помним ни одного — сегодня; старше вчерашнего — уже не зовём.
    expect(daysOfRing([], now)).toEqual(['2026-10-18'])
    expect(daysOfRing([new Date(2026, 9, 16, 20)], now)).toEqual([])
  })

  it('один план — в заголовке: «Пора: …», «Через 2 недели: …», ниже срок', () => {
    expect(text([plan('p-1', { what: 'продлить ОСАГО', date: day })])).toEqual({ title: 'Пора: продлить ОСАГО', body: 'Срок 18.10.2026' })
    expect(text([plan('p-1', { what: 'продлить ОСАГО', date: '2026-11-01', everyMonths: 12 })])).toEqual({
      title: 'Через 2 недели: продлить ОСАГО',
      body: 'Срок 01.11.2026 · каждые 12 мес.',
    })
    expect(text([plan('p-1', { date: day, until: '2026-10-31' })])?.body).toBe('С 18.10.2026 по 31.10.2026')
    expect(text([])).toBeNull()
  })

  it('звонок опоздал на день: срок — всё ещё «Пора», до срока — «Через 13 дней»', () => {
    const late = addDays(day, -1)
    const due = [plan('p-1', { what: 'ТО', date: late })]
    expect(remindText(plansToRemind(due, [solaris], late), [solaris], day)?.title).toBe('Пора: ТО')
    const early = [plan('p-1', { what: 'ОСАГО', date: addDays(late, 14), everyMonths: 12 })]
    expect(remindText(plansToRemind(early, [solaris], late), [solaris], day)?.title).toBe('Через 13 дней: ОСАГО')
  })

  it('машин больше одной — с названием; вторая в архиве — без', () => {
    const plans = [plan('p-1', { what: 'ТО', date: day })]
    expect(text(plans, [solaris, niva])?.title).toBe('Пора: ТО (Солярис)')
    expect(text(plans, [solaris, { ...niva, archived: true }])?.title).toBe('Пора: ТО')
    expect(text([plan('p-1', { what: 'ТО', date: day, carId: 'car-9' })], [solaris, niva])?.title).toBe('Пора: ТО')
  })

  it('четыре плана в день — одним уведомлением: три названия «и ещё 1»', () => {
    const four = ['ОСАГО', 'ТО', 'ремень', 'колодки'].map((what, index) => plan(`p-${index}`, { what, date: day }))
    expect(text(four)).toEqual({ title: 'Пора: 4 плана', body: 'ОСАГО, ТО, ремень и ещё 1' })
    expect(text(four.slice(0, 3))).toEqual({ title: 'Пора: 3 плана', body: 'ОСАГО, ТО, ремень' })
  })

  it('в один день и срок, и «за 2 недели» — сначала срок', () => {
    const plans = [
      plan('p-1', { what: 'ОСАГО', date: addDays(day, 14), everyMonths: 12 }),
      plan('p-2', { what: 'ТО', date: day }),
    ]
    expect(text(plans)).toEqual({ title: 'Планы по машине: 2', body: 'Пора: ТО. Через 2 недели: ОСАГО' })
  })
})

describe('«Сделано»', () => {
  const source = plan('p-1', { carId: 'car-2', what: 'заменить ремень ГРМ', note: 'совет мастера', date: '2026-10-01' })

  it('черновик записи: «Ремонт», машина плана, сегодня, «что делали» и примечание из плана', () => {
    expect(doneDraft(source, '95', day)).toMatchObject({
      kind: 'repair',
      carId: 'car-2',
      date: day,
      what: 'заменить ремень ГРМ',
      note: 'совет мастера',
      amount: '',
    })
  })

  it('с суммой черновик сохраняется ремонтом, без неё — нет', () => {
    const empty = buildEntry(doneDraft(source, '95', day), undefined, 'e-1', at)
    expect(empty).toEqual({ ok: false, errors: ['Укажите сумму'] })
    const saved = buildEntry({ ...doneDraft(source, '95', day), amount: '7000' }, undefined, 'e-1', at)
    expect(saved.ok && saved.entry).toEqual({
      id: 'e-1',
      updatedAt: at,
      carId: 'car-2',
      kind: 'repair',
      date: day,
      amount: 7000,
      what: 'заменить ремень ГРМ',
      note: 'совет мастера',
    })
  })

  it('сохранена запись — у плана дата записи и ссылка на неё; план уходит в «Сделано»', () => {
    const repair = entry('e-1', { kind: 'repair', date: '2026-10-17' })
    const done = markDone(source, repair, '2026-10-18T12:00:00.000Z')
    expect(done).toEqual({ ...source, updatedAt: '2026-10-18T12:00:00.000Z', doneDate: '2026-10-17', entryId: 'e-1' })
    expect(listPlans([done], day)).toEqual({ open: [], done: [done] })
    expect(dueCount([done], day)).toBe(0)
  })

  it('обычный план — только сделанный, следующего нет', () => {
    const repair = entry('e-1', { kind: 'repair', date: '2026-10-17' })
    expect(completePlan(source, repair, 'p-2', at)).toEqual([markDone(source, repair, at)])
    expect(nextPlan(source, repair, 'p-2', at)).toBeNull()
  })

  describe('регулярный', () => {
    const regular = plan('p-1', { carId: 'car-2', what: 'заменить масло', note: 'масло 5W-40', date: '2026-10-01', everyMonths: 6, odometer: 120_000 })
    const repair = entry('e-1', { kind: 'repair', date: '2026-10-20' })

    it('сделан — рядом следующий: та же машина, что, заметка и повтор; срок — от дня записи; ориентира нет', () => {
      const saved = completePlan(regular, repair, 'p-2', at)
      const [done, next] = saved
      expect(done).toEqual(markDone(regular, repair, at))
      expect(next).toEqual({
        id: 'p-2',
        updatedAt: at,
        carId: 'car-2',
        what: 'заменить масло',
        note: 'масло 5W-40',
        date: '2027-04-20',
        everyMonths: 6,
      })
      const list = listPlans(saved, '2026-10-20')
      expect(list.done).toEqual([done])
      expect(list.open).toEqual([next])
    })

    it('запись задним числом — отсчёт от её даты', () => {
      const late = entry('e-1', { kind: 'repair', date: '2026-10-10' })
      expect(nextPlan(regular, late, 'p-2', at)?.date).toBe('2027-04-10')
    })

    it('конец месяца — последний день', () => {
      const late = entry('e-1', { kind: 'repair', date: '2026-08-31' })
      expect(nextPlan(regular, late, 'p-2', at)?.date).toBe('2027-02-28')
    })

    it('год с опечаткой, 0202, — срок настоящей датой, четырьмя знаками', () => {
      const typo = entry('e-1', { kind: 'repair', date: '0202-12-15' })
      const next = nextPlan(regular, typo, 'p-2', at)
      expect(next?.date).toBe('0203-06-15')
      expect(next && whenOf(next, undefined)).toEqual({ date: '0203-06-15', about: false })
    })

    it('без заметки — заметки нет', () => {
      const { note: _note, ...bare } = regular
      expect(nextPlan(bare, repair, 'p-2', at)).not.toHaveProperty('note')
    })

    it('уже сделан на другом устройстве или удалён — второго следующего нет', () => {
      const elsewhere = { ...regular, doneDate: '2026-10-19', entryId: 'e-0' }
      expect(completePlan(elsewhere, repair, 'p-2', at)).toHaveLength(1)
      expect(completePlan({ ...regular, deleted: true }, repair, 'p-2', at)).toHaveLength(1)
    })

    it('испорченный повтор — следующего нет', () => {
      expect(completePlan({ ...regular, everyMonths: 0.5 }, repair, 'p-2', at)).toHaveLength(1)
    })
  })

  it('подсказка: текст плана, сумма и как сменить вид', () => {
    expect(doneHint(plan('p', { what: 'продлить ОСАГО' }))).toBe(
      '«продлить ОСАГО» — запись в журнал: впишите сумму. Не ремонт — выберите «Прочее»: «что» сохранится. ' +
        'Закроете без сохранения — план останется.',
    )
  })

  it('вид «Прочее» — текст плана остаётся в записи', () => {
    const other = withKind({ ...doneDraft(source, '95', day), amount: '7000' }, 'other', '95')
    const saved = buildEntry(other, undefined, 'e-1', at)
    expect(saved.ok && saved.entry).toMatchObject({ kind: 'other', amount: 7000, what: 'заменить ремень ГРМ' })
  })
})

describe('«Без траты» (Р-34)', () => {
  const later = '2026-10-18T12:00:00.000Z'

  it('обычный план — день без ссылки на запись, следующего нет', () => {
    const source = plan('p-1', { what: 'проверить давление', date: '2026-10-01', note: 'все колёса' })
    const saved = completePlan(source, { date: '2026-10-12' }, 'p-2', later)
    expect(saved).toEqual([{ ...source, updatedAt: later, doneDate: '2026-10-12' }])
    expect(saved[0]).not.toHaveProperty('entryId')
    expect(listPlans(saved, day).done).toEqual(saved)
  })

  it('в «Сделано» — «без траты»; с записью — только дата', () => {
    expect(doneText(plan('p', { doneDate: '2026-10-12' }))).toBe('сделано 12.10.2026 · без траты')
    expect(doneText(plan('p', { doneDate: '2026-10-12', entryId: 'e-1' }))).toBe('сделано 12.10.2026')
    expect(doneText(plan('p'))).toBe('')
  })

  it('регулярный — следующий от этого дня; 31-е число — последний день месяца', () => {
    const regular = plan('p-1', { date: '2026-08-01', everyMonths: 6, note: 'манометр', odometer: 120_000 })
    expect(completePlan(regular, { date: '2026-10-12' }, 'p-2', later)).toEqual([
      { ...regular, updatedAt: later, doneDate: '2026-10-12' },
      { id: 'p-2', updatedAt: later, carId: 'car-1', what: 'заменить колодки', note: 'манометр', date: '2027-04-12', everyMonths: 6 },
    ])
    expect(completePlan(regular, { date: '2026-08-31' }, 'p-2', later)[1]?.date).toBe('2027-02-28')
  })

  it('уже сделанный на другом устройстве или удалённый — ничего не меняется: ссылка на запись цела', () => {
    const regular = plan('p-1', { date: '2026-10-01', everyMonths: 6 })
    expect(completePlan({ ...regular, doneDate: '2026-10-10', entryId: 'e-0' }, { date: day }, 'p-2', later)).toEqual([])
    expect(completePlan({ ...regular, deleted: true }, { date: day }, 'p-2', later)).toEqual([])
  })

  it('день пустой или из будущего — ошибка словами; сегодня и раньше — годится', () => {
    expect(doneDayError('', day)).toBe(DONE_DAY_MISSING)
    expect(doneDayError('2026-02-31', day)).toBe(DONE_DAY_MISSING)
    expect(doneDayError('2026-10-19', day)).toBe(DONE_DAY_FUTURE)
    expect(doneDayError(day, day)).toBe('')
    expect(doneDayError('2025-01-01', day)).toBe('')
  })
})

describe('«Вернуть в планы» (Р-34)', () => {
  const later = '2026-10-19T12:00:00.000Z'
  const repair = entry('e-1', { kind: 'repair', date: '2026-10-12' })
  const regular = plan('p-1', { date: '2026-10-01', everyMonths: 6, note: 'масло 5W-40', odometer: 120_000 })
  /** Регулярный план после «Сделано» и заведённый им следующий. */
  const pair = () => {
    const [done, next] = completePlan(regular, repair, 'p-2', at)
    if (!done || !next) throw new Error('следующий не завёлся')
    return { done, next }
  }

  it('обычный — снова несделанный, остальное прежнее; запись осталась — сказано', () => {
    const source = plan('p-1', { date: '2026-10-01', until: '2026-10-05', note: 'совет мастера', odometer: 90_000 })
    const done = markDone(source, repair, at)
    expect(reopenPlan(done, [done], later)).toEqual([{ ...source, updatedAt: later }])
    expect(reopenQuestion(done, [done], [repair])).toEqual(['Вернуть «заменить колодки» в планы?', ENTRY_STAYS])
  })

  it('записи нет — удалена или сделано без траты — фразы о ней нет', () => {
    const done = markDone(plan('p-1'), repair, at)
    expect(reopenQuestion(done, [done], [])).toHaveLength(1)
    expect(reopenQuestion(done, [done], [{ ...repair, deleted: true }])).toHaveLength(1)
    const free = markDone(plan('p-1'), { date: day }, at)
    expect(reopenQuestion(free, [free], [repair])).toHaveLength(1)
    expect(reopenPlan(free, [free], later)).toEqual([plan('p-1', { updatedAt: later })])
  })

  it('регулярный, следующий не тронут — удаляется меткой, вместе; сказано в вопросе', () => {
    const { done, next } = pair()
    expect(reopenPlan(done, [done, next], later)).toEqual([
      { ...regular, updatedAt: later },
      { ...next, updatedAt: later, deleted: true },
    ])
    expect(reopenQuestion(done, [done, next], [])).toEqual([
      'Вернуть «заменить колодки» в планы?',
      'Следующий план, срок 12.04.2027 · каждые 6 мес., удалится: его завело «Сделано».',
    ])
  })

  it('таких следующих два — удаляется один', () => {
    const { done, next } = pair()
    const saved = reopenPlan(done, [done, { ...next, id: 'p-3' }, next], later)
    expect(saved.map((each) => [each.id, each.deleted ?? false])).toEqual([
      ['p-1', false],
      ['p-2', true],
    ])
  })

  it('следующий тронут или уже сделан — остаётся, и об этом сказано', () => {
    const { done, next } = pair()
    const { note: _note, ...noteless } = next
    const touched: Plan[] = [
      { ...next, date: '2027-05-01' },
      { ...next, what: 'заменить масло и фильтр' },
      { ...next, carId: 'car-2' },
      { ...next, everyMonths: 12 },
      { ...next, note: 'другое масло' },
      noteless,
      { ...next, odometer: 130_000 },
      { ...next, doneDate: '2027-04-10' },
    ]
    for (const each of touched) {
      expect(reopenPlan(done, [done, each], later), JSON.stringify(each)).toEqual([{ ...regular, updatedAt: later }])
      expect(reopenQuestion(done, [done, each], []), JSON.stringify(each)).toEqual(['Вернуть «заменить колодки» в планы?', NEXT_STAYS])
    }
  })

  it('следующий удалён — о нём ни слова; прошлый план того же дела и чужой план — не следующий', () => {
    const { done, next } = pair()
    const before = plan('p-0', { date: '2026-04-01', everyMonths: 6, doneDate: '2026-04-01' })
    const stranger = plan('p-9', { what: 'ТО-4', date: '2027-01-01' })
    const plans = [before, done, { ...next, deleted: true }, stranger]
    expect(reopenPlan(done, plans, later)).toEqual([{ ...regular, updatedAt: later }])
    expect(reopenQuestion(done, plans, [])).toEqual(['Вернуть «заменить колодки» в планы?'])
  })

  it('уже вернули, удалили или не нашли — писать нечего, следующий цел', () => {
    const { done, next } = pair()
    expect(reopenPlan(regular, [regular, next], later)).toEqual([])
    expect(reopenPlan({ ...done, deleted: true }, [next], later)).toEqual([])
    expect(reopenPlan(undefined, [next], later)).toEqual([])
  })
})
