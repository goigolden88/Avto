import { describe, expect, it } from 'vitest'
import type { Car, Entry, Plan } from '../app/model.ts'
import { NO_NAME } from '../modules/log/cars.ts'
import { AHEAD_NAME } from '../shared/core/ahead.ts'
import { plansForLine } from './ahead.ts'

/**
 * Планы вперёд для «Линии» (Р-44, Я-63 «FamilyCore»): кто идёт, днём или
 * месяцем, как назван.
 */

const at = '2026-12-24T10:00:00.000Z'
const DAY = '2026-12-24'

function car(id: string, name: string, fields: Partial<Car> = {}): Car {
  return { id, updatedAt: at, name, ...fields }
}

function reading(id: string, date: string, odometer: number): Entry {
  return { id, updatedAt: at, carId: 'C1', kind: 'fuel', date, amount: 2000, odometer }
}

function plan(fields: Partial<Plan>): Plan {
  return { id: 'P1', updatedAt: at, carId: 'C1', what: 'Замена масла', ...fields }
}

const SOLARIS = car('C1', 'Солярис', { plate: 'А123ВС77' })
const NIVA = car('C2', 'Нива')

/** 50 км в день: 12 000 км — 20 декабря, 13 000 — 9 января, 12 100 — уже 22 декабря. */
const ENTRIES: Entry[] = [reading('E1', '2026-11-10', 10_000), reading('E2', '2026-11-30', 11_000), reading('E3', '2026-12-20', 12_000)]

const ahead = (plans: Plan[], cars: Car[] = [SOLARIS]) => plansForLine({ cars, entries: ENTRIES, plans }, DAY)
const whens = (plans: Plan[], cars?: Car[]) => ahead(plans, cars).map((each) => each.when)
const nameOf = (what: string, cars: Car[]) => ahead([plan({ what, date: '2027-01-12' })], cars)[0]?.name ?? ''

describe('когда', () => {
  it('введённый срок — днём', () => {
    expect(ahead([plan({ date: '2027-01-12' })])).toEqual([{ key: 'plan.P1', name: 'Замена масла', when: '2027-01-12', link: '/plans' }])
  })

  it('«с… по…» впереди — первым днём', () => {
    expect(whens([plan({ date: '2027-01-12', until: '2027-02-01' })])).toEqual(['2027-01-12'])
  })

  it('только пробег — месяцем', () => {
    expect(whens([plan({ odometer: 13_000 })])).toEqual(['2027-01'])
  })

  it('срок и пробег вместе — ближайшее', () => {
    expect(whens([plan({ date: '2027-01-05', odometer: 13_000 })])).toEqual(['2027-01-05'])
    expect(whens([plan({ date: '2027-02-01', odometer: 13_000 })])).toEqual(['2027-01'])
  })

  it('расчёт уже прошёл, а срок впереди — идёт срок', () => {
    expect(whens([plan({ date: '2027-01-12', odometer: 12_100 })])).toEqual(['2027-01-12'])
  })
})

describe('кто', () => {
  it('весь список, а не два ближайших на месяц', () => {
    const dates = ['2026-12-25', '2027-01-12', '2027-03-01', '2027-06-30', '2028-01-01']
    expect(whens(dates.map((date, index) => plan({ id: `P${index}`, date })))).toEqual(dates)
  })

  const SILENT: [string, Partial<Plan>][] = [
    ['срок сегодня — «пора»', { date: DAY }],
    ['идущий «с… по…» — «пора»', { date: '2026-12-20', until: '2027-01-20' }],
    ['«пора» по пробегу из журнала', { odometer: 12_000 }],
    ['«пора» по пробегу, а срок впереди', { date: '2027-01-12', odometer: 12_000 }],
    ['просрочен', { date: '2026-12-01' }],
    ['сделан', { date: '2027-01-12', doneDate: '2026-12-20' }],
    ['удалён', { date: '2027-01-12', deleted: true }],
    ['без срока и ориентира', {}],
    ['по расчёту проехали, срока нет', { odometer: 12_100 }],
    ['испорченная дата', { date: '2027-13-40' }],
    ['дата словом', { date: 'весной' }],
    ['машины нет', { date: '2027-01-12', carId: 'C9' }],
    ['без названия', { date: '2027-01-12', what: ' ' }],
    ['слова о здоровье', { date: '2027-01-12', what: 'Медосмотр для прав' }],
  ]
  it.each(SILENT)('не идёт: %s', (_why, fields) => {
    expect(ahead([plan(fields)])).toEqual([])
  })

  it('не идёт: машина в архиве, удалена', () => {
    const dated = plan({ date: '2027-01-12' })
    expect(ahead([dated], [{ ...SOLARIS, archived: true }, NIVA])).toEqual([])
    expect(ahead([dated], [{ ...SOLARIS, deleted: true }, NIVA])).toEqual([])
  })

  it('испорченная дата не мешает месяцу по пробегу', () => {
    expect(whens([plan({ date: 'весной', odometer: 13_000 })])).toEqual(['2027-01'])
  })

  it('планов нет — пустой список', () => {
    expect(ahead([])).toEqual([])
  })
})

describe('название', () => {
  it('машина одна — без имени; архивная и удалённая второй не считаются', () => {
    expect(nameOf('Замена масла', [SOLARIS])).toBe('Замена масла')
    expect(nameOf('Замена масла', [SOLARIS, { ...NIVA, archived: true }])).toBe('Замена масла')
    expect(nameOf('Замена масла', [SOLARIS, { ...NIVA, deleted: true }])).toBe('Замена масла')
  })

  it('машин две — с именем', () => {
    expect(nameOf('Замена масла', [SOLARIS, NIVA])).toBe('Замена масла · Солярис')
    expect(nameOf('Замена масла', [car('C1', ' '), NIVA])).toBe(`Замена масла · ${NO_NAME}`)
  })

  it('не влезает — короче «что сделать», машина остаётся', () => {
    const name = nameOf('Заменить передние тормозные колодки и диски', [SOLARIS, NIVA])
    expect(name).toBe('Заменить передние тормозные… · Солярис')
    expect(Array.from(name).length).toBeLessThanOrEqual(AHEAD_NAME)
  })

  it('ровно в предел — целиком', () => {
    const what = 'ш'.repeat(AHEAD_NAME - ' · Солярис'.length)
    expect(nameOf(what, [SOLARIS, NIVA])).toBe(`${what} · Солярис`)
    expect(nameOf(`${what}ш`, [SOLARIS, NIVA])).toBe(`${what.slice(1)}… · Солярис`)
  })

  it('имя машины длиннее предела — режется и оно, «что сделать» видно', () => {
    const long = car('C1', 'Фольксваген Транспортёр синий рабочий длинный')
    const name = nameOf('Заменить ремень ГРМ', [long, NIVA])
    expect(name).toBe('Заменить… · Фольксваген Транспортёр…')
    expect(Array.from(name).length).toBeLessThanOrEqual(AHEAD_NAME)
  })

  it('вторая строка — уже заметка', () => {
    expect(nameOf('Замена масла\nспросить Петровича', [SOLARIS, NIVA])).toBe('Замена масла · Солярис')
  })
})

it('заметка, ориентир и госномер не переносятся', () => {
  const text = JSON.stringify(ahead([plan({ odometer: 13_000, note: 'скидка у Петровича' })], [SOLARIS, NIVA]))
  for (const secret of ['Петрович', '13000', 'А123ВС77']) expect(text).not.toContain(secret)
})
