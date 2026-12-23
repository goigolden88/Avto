import { describe, expect, it } from 'vitest'
import type { Car, Entry, Plan } from '../../app/model.ts'
import { buildEntry, withKind } from '../log/entries.ts'
import {
  addMonthsToDay,
  buildPlan,
  carLabel,
  completePlan,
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
  lastReading,
  listPlans,
  markDone,
  newPlanDraft,
  NEXT_STAYS,
  nextPlan,
  odometerText,
  planCarOptions,
  planDraftOf,
  planState,
  reopenPlan,
  reopenQuestion,
  TERM_LABELS,
  TERMS,
  termOf,
  termText,
  UNTIL_BEFORE,
  WHAT_MISSING,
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
    expect(termText(plan('p', { date: '2027-04-20', everyMonths: 6 }))).toBe('срок 20.04.2027 · каждые 6 мес.')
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

  it('ориентир по пробегу на срок не влияет', () => {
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
    expect(lastReading('car-1', entries)).toEqual({ odometer: 112_340, date: '2026-10-12' })
    expect(lastReading('car-9', entries)).toBeNull()
  })

  it('показание, которое не сходится с соседними, последним не бывает (Р-32)', () => {
    const typo = entry('01J0000000000000000000000G', { date: '2026-10-17', odometer: 1_123_900 })
    expect(lastReading('car-1', [...entries, typo])).toEqual({ odometer: 112_340, date: '2026-10-12' })
  })

  it('рядом с ориентиром — последний пробег из журнала; нет его — только ориентир', () => {
    const target = plan('p', { odometer: 120_000 })
    expect(plain(odometerText(target, { odometer: 112_340, date: '2026-10-12' }, day))).toBe('к 120 000 км · сейчас 112 340 км (12.10)')
    expect(plain(odometerText(target, { odometer: 112_340, date: '2025-12-30' }, day))).toBe('к 120 000 км · сейчас 112 340 км (30.12.2025)')
    expect(plain(odometerText(target, null, day))).toBe('к 120 000 км')
    expect(odometerText(plan('p'), { odometer: 1, date: day }, day)).toBe('')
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
      'Следующий план, срок 12.04.2027 · каждые 6 мес., удалится: его завело «Сделано».',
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
