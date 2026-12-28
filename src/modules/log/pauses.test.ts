import { describe, expect, it } from 'vitest'
import type { Car, EntryKind, Pause } from '../../app/model.ts'
import { applyEdit } from '../../shared/core/edited.ts'
import { buildCar, carDraftOf } from './cars.ts'
import { KINDS } from './entries.ts'
import { farDates } from './far.ts'
import {
  buildPause,
  dropPause,
  endPause,
  FROM_AHEAD,
  FROM_MISSING,
  newPauseDraft,
  PAUSE_CHANGED,
  pauseDates,
  pauseDraftOf,
  pauseOn,
  pauseQuestion,
  pausesOf,
  pauseText,
  pauseToAsk,
  savePause,
  TO_BEFORE,
  TO_WRONG,
  type PauseDraft,
} from './pauses.ts'

/** Паузы машины (Р-50): что пауза, а что нет, форма и правка списка. Дни езды — в `pace.test.ts`. */

const at = '2026-12-28T10:00:00.000Z'
const day = '2026-12-28'

const car = (pauses?: unknown): Car => ({ id: 'C1', updatedAt: at, name: 'Солярис', ...(pauses !== undefined && { pauses: pauses as Pause[] }) })

const WINTER: Pause = { from: '2025-11-01', to: '2026-03-15', why: 'в гараже' }
const OPEN: Pause = { from: '2026-11-01', why: 'в гараже' }

const draft = (fields: Partial<PauseDraft> = {}): PauseDraft => ({ ...newPauseDraft(day), ...fields })

describe('на паузе ли машина', () => {
  it('открытая — с первого дня и дальше', () => {
    expect(['2026-10-31', '2026-11-01', day, '2030-01-01'].map((each) => pauseOn(car([OPEN]), each) !== null)).toEqual([false, true, true, true])
  })

  it('с концом — по последний день включительно, на следующий уже нет', () => {
    expect(['2025-10-31', '2026-03-15', '2026-03-16'].map((each) => pauseOn(car([WINTER]), each) !== null)).toEqual([false, true, false])
  })

  it('две паузы — каждая в свои дни, по порядку', () => {
    const both = car([OPEN, WINTER])
    expect(pausesOf(both)).toEqual([WINTER, OPEN])
    expect([pauseOn(both, '2026-01-01'), pauseOn(both, '2026-06-01'), pauseOn(both, day)]).toEqual([WINTER, null, OPEN])
  })

  it('поля нет, оно испорчено, не дата, конец раньше начала — не пауза', () => {
    for (const pauses of [undefined, null, 'пауза', [null, 'пауза', {}], [{ from: 'вчера' }], [{ from: '2026-11-01', to: '2026-10-01' }], [{ from: '2026-11-01', to: 'весной' }]]) {
      expect(pauseOn(car(pauses), day)).toBeNull()
      expect(pausesOf(car(pauses))).toEqual([])
    }
  })

  it('словами — без причины: этот текст уходит в «Спросить ИИ»', () => {
    expect(pauseText(OPEN)).toBe('на паузе с 01.11.2026')
    expect(pauseText({ from: '2026-11-01', to: '2027-03-15', why: 'в гараже' })).toBe('на паузе с 01.11.2026 по 15.03.2027')
  })
})

describe('заправка на паузе — Р-51', () => {
  const asks = (on: Car | undefined, date = day, kind: EntryKind = 'fuel') => pauseToAsk({ kind, date }, on, day)

  it('спрашивает, когда дата — в паузе, которая идёт сегодня: открытой и с концом впереди', () => {
    expect(asks(car([WINTER, OPEN]))).toEqual(OPEN)
    expect(asks(car([WINTER, OPEN]), OPEN.from)).toEqual(OPEN)
    const ahead = { ...OPEN, to: '2027-03-15' }
    expect(asks(car([ahead]), '2026-12-01')).toEqual(ahead)
    // Последний день стоянки — сегодня: ещё стоит.
    expect(asks(car([{ ...OPEN, to: day }]))).toEqual({ ...OPEN, to: day })
  })

  it('не спрашивает: дата до паузы, после неё или в уже кончившейся; паузы нет, даты нет', () => {
    expect(asks(car([WINTER, OPEN]), '2026-10-31')).toBeNull()
    expect(asks(car([WINTER, OPEN]), '2026-01-10')).toBeNull()
    expect(asks(car([{ ...OPEN, to: '2026-12-27' }]))).toBeNull()
    expect(asks(car([{ ...OPEN, to: '2026-12-27' }]), '2026-12-20')).toBeNull()
    expect(asks(car([{ ...OPEN, to: '2027-03-15' }]), '2027-03-16')).toBeNull()
    expect(asks(car())).toBeNull()
    expect(asks(car([OPEN]), '')).toBeNull()
  })

  it('не спрашивает: другой вид, машина в архиве или не нашлась', () => {
    for (const kind of KINDS.filter((each) => each !== 'fuel')) expect(asks(car([OPEN]), day, kind), kind).toBeNull()
    expect(asks({ ...car([OPEN]), archived: true })).toBeNull()
    expect(asks(undefined)).toBeNull()
  })

  it('вопрос называет машину и день, причину — нет', () => {
    expect(pauseQuestion(car([OPEN]), OPEN)).toBe('«Солярис» на паузе с 01.11.2026. Снять паузу?')
  })
})

describe('форма паузы', () => {
  const build = (fields: Partial<PauseDraft>, on: Car = car(), was?: Pause) => buildPause(draft(fields), was, on, day)
  const errors = (fields: Partial<PauseDraft>, on?: Car, was?: Pause) => {
    const result = build(fields, on, was)
    return result.ok ? [] : result.errors
  }

  it('новая — с сегодня, пока не снимут; причина по желанию', () => {
    expect(build({})).toEqual({ ok: true, pause: { from: day } })
    expect(build({ from: '2026-11-01', to: '2027-03-15', why: ' в гараже ' })).toEqual({
      ok: true,
      pause: { from: '2026-11-01', to: '2027-03-15', why: 'в гараже' },
    })
  })

  it('даты нет, «С» позже сегодня, «По» раньше «С» — словами', () => {
    expect(errors({ from: '' })).toEqual([FROM_MISSING])
    expect(errors({ from: '2026-12-29' })).toEqual([FROM_AHEAD])
    expect(errors({ to: '2027-02-31' })).toEqual([TO_WRONG])
    expect(errors({ to: '2026-12-27' })).toEqual([TO_BEFORE])
    expect(errors({ from: '', to: '2026-13-01' })).toEqual([FROM_MISSING, TO_WRONG])
    // Один день — тоже пауза.
    expect(errors({ to: day })).toEqual([])
  })

  it('дни пересекаются с другой паузой — названа она; встык и своя же — можно', () => {
    const on = car([WINTER, OPEN])
    expect(errors({}, on)).toEqual(['Дни пересекаются с другой паузой этой машины — с 01.11.2026'])
    expect(errors({ from: '2026-03-15', to: '2026-03-20' }, on)).toEqual(['Дни пересекаются с другой паузой этой машины — с 01.11.2025 по 15.03.2026'])
    expect(errors({ from: '2025-10-01', to: '2025-11-01' }, on)).not.toEqual([])
    // Открытая пауза раньше прошлой накрыла бы её.
    expect(errors({ from: '2025-10-01' }, car([WINTER]))).not.toEqual([])
    expect(errors({ from: '2026-03-16', to: '2026-10-31' }, on)).toEqual([])
    expect(errors({ ...pauseDraftOf(WINTER), to: '2026-03-20' }, on, WINTER)).toEqual([])
    expect(errors({ ...pauseDraftOf(WINTER), to: '' }, on, WINTER)).not.toEqual([])
  })

  it('далёкий год — вопрос: начало — как у того, что было, конец — как у срока (Р-46)', () => {
    const far = (fields: Partial<PauseDraft>, was?: Pause) => farDates(pauseDates(draft(fields), was), day)
    expect(far({ from: '1026-11-01' })).toEqual(['1026-11-01'])
    expect(far({ to: '2062-03-15' })).toEqual(['2062-03-15'])
    expect(far({ to: '2030-03-15' })).toEqual([])
    expect(far({})).toEqual([])
    expect(far({ from: '1026-11-01' }, { from: '1026-11-01' })).toEqual([])
  })
})

describe('паузы в машине', () => {
  it('новая добавлена, правленая — на своём месте; остальные поля и испорченная пауза целы', () => {
    const base: Car = { ...car([WINTER, { from: 'вчера' }]), plate: 'А123ВС', archived: true }
    expect(savePause(base, undefined, OPEN)).toEqual({ ...base, pauses: [WINTER, { from: 'вчера' }, OPEN] })
    const longer = { ...WINTER, to: '2026-04-01' }
    expect(savePause(base, WINTER, longer)).toEqual({ ...base, pauses: [longer, { from: 'вчера' }] })
    expect(savePause(car(), undefined, OPEN)).toEqual(car([OPEN]))
  })

  it('пока форма была открыта, паузу изменили или завели другую — не записано', () => {
    const moved = { ...WINTER, to: '2026-03-20' }
    expect(savePause(car([moved]), WINTER, { ...WINTER, why: 'ремонт' })).toBe(PAUSE_CHANGED)
    expect(dropPause(car([moved]), WINTER)).toBe(PAUSE_CHANGED)
    expect(savePause(car([OPEN]), undefined, { from: day })).toBe('Дни пересекаются с другой паузой этой машины — с 01.11.2026')
  })

  it('удалена последняя — поля в записи нет', () => {
    expect(dropPause(car([WINTER, OPEN]), OPEN)).toEqual(car([WINTER]))
    expect(dropPause(car([OPEN]), OPEN)).toEqual(car())
  })

  it('снять: последний день — вчера; началась сегодня — её не было; не на паузе — прежняя', () => {
    expect(endPause(car([WINTER, OPEN]), day)).toEqual(car([WINTER, { ...OPEN, to: '2026-12-27' }]))
    expect(endPause(car([{ ...OPEN, to: '2027-03-15' }]), day)).toEqual(car([{ ...OPEN, to: '2026-12-27' }]))
    expect(endPause(car([WINTER, { from: day }]), day)).toEqual(car([WINTER]))
    expect(endPause(car([WINTER]), day)).toEqual(car([WINTER]))
    expect(pauseOn(endPause(car([OPEN]), day), day)).toBeNull()
  })

  it('снять по заправке: последний день — днём раньше её; в день заправки началась — убрана; прошлая рядом цела', () => {
    expect(endPause(car([WINTER, OPEN]), '2026-12-20', day)).toEqual(car([WINTER, { ...OPEN, to: '2026-12-19' }]))
    expect(endPause(car([{ ...OPEN, to: '2027-03-15' }]), '2026-12-20', day)).toEqual(car([{ ...OPEN, to: '2026-12-19' }]))
    expect(endPause(car([WINTER, OPEN]), OPEN.from, day)).toEqual(car([WINTER]))
    // Прошлая кончилась накануне, стоянка началась встык.
    const before = { from: '2026-10-01', to: '2026-10-31' }
    expect(endPause(car([before, OPEN]), OPEN.from, day)).toEqual(car([before]))
    // Заправка завтрашним числом: сегодня машина ещё стоит.
    expect(endPause(car([OPEN]), '2026-12-29', day)).toEqual(car([{ ...OPEN, to: day }]))
  })

  it('снять по заправке, а паузу тем временем сняли или удалили — машина прежняя', () => {
    const lifted = car([WINTER, { ...OPEN, to: '2026-12-27' }])
    expect(endPause(lifted, '2026-12-20', day)).toBe(lifted)
    expect(endPause(lifted, day, day)).toBe(lifted)
    expect(endPause(car(), day, day)).toEqual(car())
  })

  it('правка названия паузу не теряет — и поставленную тем временем в другом окне', () => {
    const opened = car([WINTER])
    const renamed = buildCar({ ...carDraftOf(opened), name: 'Мамина' }, opened, 'другой', at)
    if (!renamed.ok) throw new Error(renamed.errors.join('; '))
    expect(renamed.car.pauses).toEqual([WINTER])
    expect(applyEdit(car([WINTER, OPEN]), opened, renamed.car)).toMatchObject({ kind: 'saved', record: { name: 'Мамина', pauses: [WINTER, OPEN] } })
  })
})
