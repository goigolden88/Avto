import { describe, expect, it } from 'vitest'
import type { Entry } from '../../app/model.ts'
import { ALL } from './filter.ts'
import { perKm, periodStats } from './stats.ts'
import {
  DEAREST_COUNT,
  dearestOf,
  dearestText,
  fewMonthsText,
  literExtraText,
  litersOf,
  litersSkippedText,
  literText,
  MIN_MONTHS,
  monthCosts,
  monthTitle,
  ongoingText,
  pricedMonths,
  savingOf,
  savingText,
  yearStats,
  yearSumText,
} from './year.ts'

/** Неразрывные пробелы `toLocaleString` — обычными, чтобы ожидание читалось. */
const flat = (text: string) => text.replace(/[  ]/g, ' ')

const day = '2026-12-15'

let seq = 0

function entry(fields: Partial<Entry> = {}): Entry {
  seq += 1
  return {
    id: `E${String(seq).padStart(4, '0')}`,
    updatedAt: '2026-12-15T10:00:00.000Z',
    carId: 'C1',
    kind: 'fuel',
    date: '2026-10-05',
    amount: 1000,
    ...fields,
  }
}

/** Заправка литрами по цене. */
const fill = (date: string, liters: number, price: number, fields: Partial<Entry> = {}) =>
  entry({ date, liters, price, amount: liters * price, fuel: '95', station: 'Лукойл', ...fields })

/** Показание в первый день и заправка с показанием в конце месяца: `km` за месяц, `amount` — его деньги. */
const monthOfDriving = (month: string, start: number, km: number, amount: number) => [
  entry({ date: `${month}-01`, amount: 0, kind: 'other', odometer: start }),
  entry({ date: `${month}-20`, amount, odometer: start + km }),
]

describe('цена километра по месяцам', () => {
  // Март, май и ноябрь с ценой; остальное — пропуски.
  const entries = [
    ...monthOfDriving('2026-03', 10_000, 1000, 5000),
    ...monthOfDriving('2026-05', 12_000, 500, 3000),
    ...monthOfDriving('2026-11', 14_000, 800, 4000),
    // Июль: запись есть, пробега нет.
    entry({ date: '2026-07-10', kind: 'wash', amount: 700 }),
  ]
  const months = monthCosts(entries, 'C1', 2026, day)

  it('двенадцать месяцев; без данных и без записей — null, а не ноль', () => {
    expect(months).toHaveLength(12)
    expect(months.map((each) => each.price !== null)).toEqual([2, 4, 10].reduce((all, i) => all.with(i, true), Array<boolean>(12).fill(false)))
    expect(pricedMonths(months)).toBe(3)
  })

  it('цена месяца равна «Итогам» этого месяца — у каждого из двенадцати', () => {
    for (const each of months) {
      const car = periodStats(entries, { ...ALL, carId: 'C1', period: { kind: 'month', month: each.month } }, day).cars[0]
      expect(each.price).toBe(car ? perKm(car.allMoney, car.distance) : null)
    }
    expect(months[2]?.price).toBe(5)
  })

  it('подсказка: месяц, цена и основание; пропуски названы словами', () => {
    const text = (index: number) => {
      const month = months[index]
      return month ? flat(monthTitle(month, '₽', day)) : ''
    }
    expect(text(2)).toBe('март 2026: всё 5 ₽/км, пробег 1 000 км с 01.03 по 20.03, по 2 записям из 2')
    expect(text(6)).toBe('июль 2026: мало данных, по 0 записям из 1')
    expect(text(0)).toBe('январь 2026: записей нет')
  })

  it('ещё не наступивший месяц — без цены, даже если запись в нём уже есть', () => {
    const early = monthCosts(entries, 'C1', 2026, '2026-06-10')
    expect(early[10]?.price).toBeNull()
    expect(early[10] && monthTitle(early[10], '₽', '2026-06-10')).toBe('ноябрь 2026: ещё не наступил')
    expect(early[2]?.price).toBe(5)
  })

  it('ровно два месяца — на график мало, ровно три — хватает', () => {
    const two = monthCosts(entries.filter((each) => each.date < '2026-10-01'), 'C1', 2026, day)
    expect(pricedMonths(two)).toBe(2)
    expect(pricedMonths(two) < MIN_MONTHS).toBe(true)
    expect(pricedMonths(months) < MIN_MONTHS).toBe(false)
    expect(fewMonthsText(2)).toContain('мало данных: месяцев с ценой километра — 2')
  })

  it('чужая машина, удалённое и испорченная дата цену не меняют', () => {
    const dirty = [
      ...entries,
      entry({ date: '2026-03-10', carId: 'C2', amount: 9000, odometer: 500 }),
      entry({ date: '2026-03-10', amount: 9000, deleted: true }),
      entry({ date: '2026-02-31', amount: 9000, odometer: 10_100 }),
      entry({ date: 'когда-то', amount: 9000 }),
    ]
    expect(monthCosts(dirty, 'C1', 2026, day).map((each) => each.price)).toEqual(months.map((each) => each.price))
  })
})

describe('литр', () => {
  it('подорожание на трёх месяцах: средняя первого и последнего, цена роста — посчитана руками', () => {
    // Январь: 40 л по 50. Март: 30 л по 55 → 30 × 5 = 150. Ноябрь: 20 л по 60 → 20 × 10 = 200.
    const { changes } = litersOf([fill('2026-11-05', 20, 60), fill('2026-01-10', 40, 50), fill('2026-03-15', 30, 55)])
    expect(changes).toHaveLength(1)
    const [change] = changes
    if (!change) throw new Error('нет строки')
    expect(change.extra).toBe(350)
    expect(flat(literText(change, '₽'))).toBe('95: 50,00 → 60,00 ₽/л, +20 % с января по ноябрь')
    expect(flat(literExtraText(change, '₽'))).toBe('подорожание обошлось в 350 ₽')
    expect(change.count).toBe(3)
  })

  it('средняя месяца — сумма ÷ литры, а не среднее цен', () => {
    // Март: 10 л по 50 и 30 л по 60 → 2300 ÷ 40 = 57,5.
    const { changes } = litersOf([fill('2026-03-01', 10, 50), fill('2026-03-20', 30, 60), fill('2026-05-01', 10, 57.5)])
    expect(changes[0]?.first).toBe(57.5)
    expect(changes[0]?.change).toBe(0)
    expect(changes[0] && literText(changes[0], '₽')).toContain('без изменений с марта по май')
    expect(changes[0] && literExtraText(changes[0], '₽')).toBe('')
  })

  it('подешевел — теми же словами в другую сторону', () => {
    const [change] = litersOf([fill('2026-03-01', 40, 60), fill('2026-04-01', 40, 57)]).changes
    if (!change) throw new Error('нет строки')
    expect(change.extra).toBe(-120)
    expect(flat(literText(change, '₽'))).toBe('95: 60,00 → 57,00 ₽/л, −5 % с марта по апрель')
    expect(flat(literExtraText(change, '₽'))).toBe('удешевление сберегло 120 ₽')
  })

  it('к концу года подешевел, а посреди был дороже — без слова «удешевление»', () => {
    const [change] = litersOf([fill('2026-03-01', 40, 50), fill('2026-04-01', 40, 60), fill('2026-05-01', 10, 49)]).changes
    expect(change && flat(literExtraText(change, '₽'))).toBe('по цене марта вышло бы на 390 ₽ меньше')
  })

  it('заправки одного месяца — строки нет', () => {
    const liters = litersOf([fill('2026-03-01', 40, 50), fill('2026-03-28', 40, 55)])
    expect(liters.changes).toEqual([])
    expect(litersSkippedText(liters)).toBe('')
  })

  it('два топлива — две строки, у каждого своё; чаще заправлялись — выше; регистр не важен', () => {
    const { changes } = litersOf([
      fill('2026-03-01', 40, 50, { fuel: 'ДТ' }),
      fill('2026-04-01', 40, 51, { fuel: 'дт ' }),
      fill('2026-03-02', 40, 40),
      fill('2026-04-02', 40, 42),
      fill('2026-05-02', 40, 44),
    ])
    expect(changes.map((each) => [each.fuel, each.extra, each.count])).toEqual([
      ['95', 240, 3],
      ['дт', 40, 2],
    ])
  })

  it('без литров или топлива — не в расчёт, и сказано, сколько взято', () => {
    const liters = litersOf([
      fill('2026-03-01', 40, 50),
      fill('2026-04-01', 40, 51),
      entry({ date: '2026-04-05', fuel: '95' }),
      entry({ date: '2026-04-06', liters: 30 }),
      entry({ date: '2026-04-07', fuel: '95', liters: 0 }),
    ])
    expect(liters.changes[0]?.count).toBe(2)
    expect(litersSkippedText(liters)).toBe('С топливом и литрами — 2 заправки из 5, остальные в расчёт не взяты')
    expect(litersOf([entry(), entry()])).toEqual({ changes: [], taken: 0, all: 2 })
  })
})

describe('самая дешёвая АЗС', () => {
  it('выгода — против дешёвой АЗС того же месяца, с основанием', () => {
    // Март: 40 л по 60 против 58 → 80. Апрель: 20 л по 63 против 60 → 60. Май: АЗС одна.
    const saving = savingOf([
      fill('2026-03-01', 40, 60),
      fill('2026-03-10', 40, 58, { station: 'Татнефть' }),
      fill('2026-04-01', 20, 63),
      fill('2026-04-10', 40, 60, { station: 'Татнефть' }),
      fill('2026-05-01', 40, 70),
    ])
    expect(saving).toEqual({ amount: 140, count: 4, all: 5 })
    expect(saving && flat(savingText(saving, '₽'))).toBe('Всё на самой дешёвой — было бы на 140 ₽ меньше, по 4 заправкам из 5')
  })

  it('дешёвая АЗС только в другом месяце — выгоды нет: это рост цены, а не АЗС', () => {
    expect(savingOf([fill('2026-01-10', 40, 50, { station: 'Татнефть' }), fill('2026-11-10', 40, 60)])).toBeNull()
  })

  it('дешёвая АЗС с другим топливом — не сравнивается', () => {
    expect(savingOf([fill('2026-03-01', 40, 50, { station: 'Татнефть', fuel: '92' }), fill('2026-03-10', 40, 60)])).toBeNull()
  })

  it('одна АЗС, хоть и по-разному написана, — строки нет', () => {
    expect(savingOf([fill('2026-03-01', 40, 50), fill('2026-03-10', 40, 60, { station: ' лукойл' })])).toBeNull()
  })

  it('меньше рубля — строки нет', () => {
    expect(savingOf([fill('2026-03-01', 40, 50), fill('2026-03-10', 40, 50.02, { station: 'Татнефть' })])).toBeNull()
    expect(savingOf([fill('2026-03-01', 40, 50), fill('2026-03-10', 40, 50.03, { station: 'Татнефть' })])?.amount).toBe(1.2)
  })

  it('без литров, топлива или АЗС — не в счёт, но в «из M» есть', () => {
    const saving = savingOf([
      fill('2026-03-01', 40, 60),
      fill('2026-03-10', 40, 58, { station: 'Татнефть' }),
      fill('2026-03-11', 40, 90, { station: '  ' }),
      entry({ date: '2026-03-12', station: 'Лукойл', fuel: '95' }),
      entry({ date: '2026-03-13', station: 'Лукойл', liters: 10 }),
    ])
    expect(saving).toEqual({ amount: 80, count: 2, all: 5 })
    expect(savingOf([entry(), entry()])).toBeNull()
  })
})

describe('самое дорогое', () => {
  it('три крупнейшие, кроме заправок; при равных суммах — раньше выше', () => {
    const entries = [
      entry({ amount: 90_000 }),
      entry({ kind: 'fine', date: '2026-05-01', amount: 1500, violation: 'превышение' }),
      entry({ kind: 'wash', date: '2026-04-02', amount: 1500 }),
      entry({ kind: 'repair', date: '2026-09-01', amount: 6400, what: 'колодки' }),
      entry({ kind: 'other', date: '2026-04-01', amount: 1500, what: 'щётки' }),
    ]
    expect(dearestOf(entries).map(dearestText)).toEqual(['Ремонт: колодки', 'Прочее: щётки', 'Мойка'])
    expect(dearestOf([...entries].reverse())).toEqual(dearestOf(entries))
    expect(dearestOf(entries)).toHaveLength(DEAREST_COUNT)
    expect(dearestText(entry({ kind: 'fine', violation: 'превышение' }))).toBe('Штраф: превышение')
  })

  it('одни заправки — пусто', () => {
    expect(dearestOf([entry(), entry()])).toEqual([])
  })
})

describe('год целиком и прошлый год', () => {
  const entries = [
    ...monthOfDriving('2025-03', 1000, 800, 4000),
    ...monthOfDriving('2026-03', 2000, 1000, 5000),
    entry({ date: '2026-04-01', carId: 'C2', kind: 'wash', amount: 600 }),
    entry({ date: '2026-02-30', amount: 7000 }),
    entry({ date: '2026-04-01', amount: 7000, deleted: true }),
  ]

  it('идущий год — «по 15.12», прошлый — целиком, деньги и пробег', () => {
    const { own, previous } = yearStats(entries, 'C1', 2026, day)
    // 2026: от последнего показания 2025 года — 1 800 — до 3 000.
    expect(flat(yearSumText(own, '₽', day))).toBe('2026 по 15.12: 5 000 ₽, 1 200 км')
    expect(previous && flat(yearSumText(previous, '₽', day))).toBe('2025: 4 000 ₽, 800 км')
    expect(ongoingText(2026, day)).toBe('по 15.12')
    expect(ongoingText(2025, day)).toBe('')
  })

  it('запись с будущей датой в идущий год не входит: ни в сумму и пробег, ни в литр, АЗС и крупные траты (Р-40)', () => {
    const future = [
      fill('2026-12-16', 40, 90, { odometer: 3300 }),
      fill('2026-12-17', 40, 60, { station: 'Татнефть' }),
      entry({ date: '2026-12-31', kind: 'repair', amount: 50_000, what: 'двигатель' }),
    ]
    const past = [...entries, fill('2026-03-21', 40, 50), entry({ date: day, kind: 'wash', amount: 700 })]
    const with_ = yearStats([...past, ...future], 'C1', 2026, day)
    const without = yearStats(past, 'C1', 2026, day)
    expect({ ...with_, months: null }).toEqual({ ...without, months: null })
    expect(flat(yearSumText(with_.own, '₽', day))).toBe('2026 по 15.12: 7 700 ₽, 1 200 км')
    expect(with_.dearest.map(dearestText)).toContain('Мойка')
    // Год закончился — всё на месте; прошлый рядом с новым — тоже целиком.
    expect(yearStats([...past, ...future], 'C1', 2026, '2027-01-02').dearest.map(dearestText)[0]).toBe('Ремонт: двигатель')
    expect(yearStats([...past, ...future], 'C1', 2027, '2027-01-02').previous?.total).toBe(63_700)
  })

  it('в прошлом году записей нет — сравнения нет', () => {
    expect(yearStats(entries, 'C1', 2025, day).previous).toBeNull()
    expect(yearStats(entries, 'C2', 2026, day).previous).toBeNull()
  })

  it('все машины: графика нет, остальное — по всем, пробег — с числом машин', () => {
    const stats = yearStats(entries, null, 2026, day)
    expect(stats.months).toBeNull()
    expect(stats.own.total).toBe(5600)
    expect(flat(yearSumText(stats.own, '₽', day))).toBe('2026 по 15.12: 5 600 ₽, 1 200 км (у 1 машины из 2)')
  })

  it('пробега нет — так и сказано, а не «0 км»', () => {
    const { own } = yearStats(entries, 'C2', 2026, day)
    expect(yearSumText(own, '₽', day)).toContain('пробег — мало данных')
  })

  it('заправки прошлого года в литр и АЗС этого не попадают', () => {
    const stats = yearStats([fill('2025-12-30', 40, 40), fill('2026-01-10', 40, 50), fill('2026-02-10', 40, 51)], 'C1', 2026, day)
    expect(stats.liters.changes[0]?.first).toBe(50)
    expect(stats.liters.all).toBe(2)
  })
})
