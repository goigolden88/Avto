import { describe, expect, it } from 'vitest'
import type { Car, Entry, Plan, StoreRecord } from '../app/model.ts'
import { SUSPECT_TEXT } from '../modules/log/odometer.ts'
import { RESET_TEXT } from '../modules/log/stats.ts'
import { demoData } from '../screens/demo.ts'
import { askPeriod } from '../shared/core/ask.ts'
import type { Period } from '../shared/core/dates.ts'
import { askMarkdown, type AskData } from './ask-sections.ts'

/**
 * Данные для «Спросить ИИ» (Р-41) на выдуманном журнале. Неразрывные пробелы
 * чисел заменены обычными: образцы пишутся просто.
 */

const at = '2026-12-24T10:00:00.000Z'
const DAY = '2026-12-24'
const WEEK: Period = askPeriod('week', DAY)

function car(id: string, name: string, fields: Partial<Car> = {}): Car {
  return { id, updatedAt: at, name, ...fields }
}

function entry(id: string, fields: Partial<Entry>): Entry {
  return { id, updatedAt: at, carId: 'C1', kind: 'fuel', date: DAY, amount: 0, ...fields }
}

function plan(id: string, fields: Partial<Plan>): Plan {
  return { id, updatedAt: at, carId: 'C1', what: 'дело', ...fields }
}

const EMPTY: AskData = { cars: [], entries: [], plans: [], prefs: [] }

const plain = (text: string) => text.replace(/\p{Zs}/gu, ' ')

function ask(data: Partial<AskData>, period: Period = WEEK): string {
  return plain(askMarkdown({ ...EMPTY, ...data }, DAY, period))
}

/** Раздел от заголовка до следующего того же уровня. */
function section(text: string, title: string): string {
  const start = text.indexOf(`## ${title}`)
  if (start < 0) throw new Error(`нет раздела «${title}»`)
  const end = text.indexOf('\n## ', start + 1)
  return text.slice(start, end < 0 ? undefined : end)
}

const count = (text: string, part: string) => text.split(part).length - 1

/** Год машины: числа — из примера задачи #77. */
const ENTRIES: Entry[] = [
  entry('E01', { date: '2026-02-10', kind: 'repair', amount: 4000, what: 'замена масла', service: 'СТО на Лесной' }),
  entry('E02', { date: '2026-10-31', odometer: 10000, amount: 2000, liters: 40, price: 50, station: 'Лукойл', fuel: '95' }),
  entry('E03', { date: '2026-11-20', odometer: 11000, amount: 5000, liters: 80, price: 62.5, station: 'Газпром', fuel: '95' }),
  entry('E04', { date: '2026-11-25', kind: 'repair', amount: 8000, what: 'замена колодок' }),
  entry('E05', { date: '2026-12-20', kind: 'wash', amount: 500, odometer: 11900, note: 'к празднику | быстро\nи дёшево' }),
  entry('E06', { date: '2026-12-22', kind: 'fine', amount: 1500, violation: 'превышение' }),
  entry('E07', { date: '2026-12-30', kind: 'other', amount: 999, what: 'страховка вперёд' }),
  entry('E08', { date: '2026-12-23', kind: 'other', amount: 777, what: 'удалённое', deleted: true }),
]

const PLANS: Plan[] = [
  plan('P1', { what: 'масло и фильтр', date: '2027-01-10', odometer: 13000, note: 'секретная заметка' }),
  plan('P2', { what: 'шины', doneDate: '2026-12-19' }),
  plan('P3', { what: 'давнее', doneDate: '2026-11-01' }),
  plan('P4', { what: 'стёртый план', deleted: true }),
]

const DATA: AskData = { cars: [car('C1', 'Солярис', { plate: 'А123ВС77', fuel: '95' })], entries: ENTRIES, plans: PLANS, prefs: [] }

describe('текст целиком', () => {
  it('машина, год по месяцам, АЗС, планы, записи и ремонты — по порядку', () => {
    const none = (month: string) => `| ${month} | записей нет | — | — | — | — | — | — | — | — |`
    expect(ask(DATA)).toBe(
      [
        '## Машины',
        '',
        '- Солярис · топливо 95 · последний пробег 11 900 км (20.12) · темп — по 3 показаниям с 31.10, 38 км в день',
        '',
        '## По месяцам, за последние 12 месяцев',
        '',
        'Шире выбранного периода. «—» — записей этого вида нет. Пройдено и цена километра — за отрезок между показаниями одометра, его даты — в «основании».',
        '',
        '### Солярис',
        '',
        '| месяц | траты всего | топливо | ремонт | мойка | штрафы | прочее | пройдено | цена километра | основание |',
        '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
        none('январь 2026'),
        '| февраль 2026 | 4 000 ₽ | — | 4 000 ₽ | — | — | — | мало данных | мало данных | по 0 записям из 1 |',
        ...['март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь'].map((month) => none(`${month} 2026`)),
        '| октябрь 2026 | 2 000 ₽ | 2 000 ₽ | — | — | — | — | мало данных | мало данных | по 1 записи из 1 |',
        '| ноябрь 2026 | 13 000 ₽ | 5 000 ₽ | 8 000 ₽ | — | — | — | 1 000 км | 5 ₽/км | пробег 1 000 км с 31.10 по 20.11, по 2 записям из 2 |',
        '| декабрь 2026 — идёт, по 24.12 | 2 000 ₽ | — | — | 500 ₽ | 1 500 ₽ | — | 900 км | 9,44 ₽/км | пробег 900 км с 20.11 по 20.12, по 2 записям из 3 |',
        '',
        '## АЗС подешевле: средняя цена литра за последние 6 месяцев, по всем машинам',
        '',
        '- 95: Лукойл · 50 ₽/л · 1 заправка',
        '- 95: Газпром · 62,50 ₽/л · 1 заправка',
        '',
        '## Планы',
        '',
        '- масло и фильтр · Солярис · срок 10.01.2027 · через 17 дней · к 13 000 км · сейчас около 12 100 км · примерно через 4 недели · по 3 показаниям с 31.10, 38 км в день',
        '',
        '### Сделано за период',
        '',
        '- шины · Солярис · сделано 19.12.2026 · без траты',
        '',
        '## Записи за период',
        '',
        '- 22.12.2026 · Солярис · Штраф · 1 500 ₽ · превышение · не оплачен',
        '- 20.12.2026 · Солярис · Мойка · 500 ₽ · пробег 11 900 км · заметка: к празднику | быстро и дёшево',
        '',
        '## Ремонты раньше периода, за последние 12 месяцев',
        '',
        '- 25.11.2026 · Солярис · Ремонт · 8 000 ₽ · замена колодок',
        '- 10.02.2026 · Солярис · Ремонт · 4 000 ₽ · замена масла',
      ].join('\n'),
    )
  })

  it('валюта — из настройки; черта в ней таблицу не ломает', () => {
    const text = ask({ ...DATA, prefs: [{ id: 'prefs:main', updatedAt: at, currency: 'a|b' }] })
    expect(text).toContain('| 13 000 a\\|b |')
    expect(text).not.toContain('₽')
  })
})

describe('чего нет — строкой', () => {
  it('пустая база', () => {
    const text = ask({})
    for (const line of [
      'Машин нет.',
      'Записей за последние 12 месяцев нет.',
      'Заправок с АЗС, топливом и литрами за последние 6 месяцев нет.',
      'Несделанных планов нет.',
      'Сделанных за период нет.',
      'Записей за период нет.',
      'Ремонтов раньше периода нет.',
    ]) {
      expect(count(text, line)).toBe(1)
    }
    expect(text).not.toContain('|')
  })

  it('машина без записей: пробега нет, вместо таблицы — строка', () => {
    const text = ask({ cars: [car('C1', 'Солярис')] })
    expect(text).toContain('- Солярис · топливо не вписано · пробега в журнале нет')
    expect(section(text, 'По месяцам')).toContain('### Солярис\n\nЗаписей за последние 12 месяцев нет.')
  })

  it('пустой период при полном годе: таблица и ремонты есть, записей нет', () => {
    const text = ask({ ...DATA, entries: ENTRIES.filter((each) => each.date < WEEK.from) })
    expect(section(text, 'Записи за период')).toContain('Записей за период нет.')
    expect(text).toContain('| ноябрь 2026 | 13 000 ₽ |')
    expect(text).toContain('| декабрь 2026 — идёт, по 24.12 | записей нет |')
    expect(section(text, 'Ремонты раньше периода')).toContain('замена колодок')
  })
})

describe('машины', () => {
  const two: AskData = {
    ...DATA,
    cars: [car('C1', 'Солярис'), car('C2', 'Нива', { archived: true }), car('C3', 'Старая', { archived: true }), car('C4', 'Стёртая', { deleted: true })],
    entries: [
      ...ENTRIES,
      entry('F1', { carId: 'C2', date: '2026-11-05', kind: 'wash', amount: 300, odometer: 5000 }),
      entry('F2', { carId: 'C3', date: '2025-12-31', kind: 'wash', amount: 400 }),
    ],
  }

  it('две машины — две таблицы, деньги не смешаны', () => {
    const months = section(ask(two), 'По месяцам')
    expect(months).toMatch(/### Солярис\n[\s\S]*### Нива · в архиве\n/)
    expect(months).toContain('| ноябрь 2026 | 13 000 ₽ |')
    expect(months).toContain('| ноябрь 2026 | 300 ₽ |')
    expect(count(months, '| месяц |')).toBe(2)
  })

  it('архивная — с пометкой и только с записями за год; удалённой нет', () => {
    const text = ask(two)
    expect(section(text, 'Машины')).toContain('- Нива · в архиве · топливо не вписано · последний пробег 5 000 км (05.11) · темпа нет: последний пробег давно — впишите свежий')
    expect(text).not.toContain('Старая')
    expect(text).not.toContain('Стёртая')
  })

  it('темпа нет — сказано почему', () => {
    const text = ask({ ...DATA, entries: [entry('E1', { date: '2026-12-20', odometer: 5000, amount: 100 })] })
    expect(section(text, 'Машины')).toContain('темпа нет: нужно три показания за месяц')
    const stood = ['2026-11-01', '2026-11-20', '2026-12-20'].map((date, i) => entry(`E${i}`, { date, odometer: 5000, amount: 100 }))
    expect(section(ask({ ...DATA, entries: stood }), 'Машины')).toMatch(/темпа нет: пробег между показаниями не вырос$/m)
  })

  it('на паузе (Р-50) — с какого дня, без причины и просьб; пробега в журнале нет — тоже', () => {
    const paused = (fields: Partial<Car>) => [car('C1', 'Солярис', { pauses: [{ from: '2026-11-01', why: 'ждёт запчасти' }], ...fields })]
    const text = ask({ ...DATA, cars: paused({}), entries: ENTRIES.filter((each) => each.date < '2026-11-01') })
    expect(text).toContain('- Солярис · топливо не вписано · последний пробег 10 000 км (31.10) · на паузе с 01.11.2026\n')
    expect(section(text, 'Планы')).toContain('к 13 000 км · сейчас 10 000 км (31.10) · машина на паузе с 01.11\n')
    for (const part of ['ждёт запчасти', 'впишите свежий', 'темпа нет']) expect(text).not.toContain(part)
    expect(ask({ cars: paused({}) })).toContain('пробега в журнале нет · на паузе с 01.11.2026\n')
    expect(ask({ cars: paused({ pauses: [{ from: '2026-11-01', to: '2026-12-23' }] }) })).not.toContain('на паузе')
  })

  it('машина записи ещё не приехала — траты не пропали', () => {
    const text = ask({ entries: [entry('E1', { carId: 'C9', kind: 'wash', amount: 350 })] })
    expect(text).toContain('### машина не найдена')
    expect(section(text, 'Записи за период')).toContain('24.12.2026 · машина не найдена · Мойка · 350 ₽')
  })
})

describe('записи', () => {
  it('надгробий в тексте нет — ни записей, ни планов', () => {
    const text = ask(DATA)
    expect(text).not.toContain('удалённое')
    expect(text).not.toContain('777')
    expect(text).not.toContain('стёртый план')
  })

  it('запись с будущей датой — ни в записях, ни в сумме месяца', () => {
    const text = ask({ ...DATA, entries: [...ENTRIES, entry('E09', { date: '2026-12-31', kind: 'repair', amount: 5555, odometer: 20000 })] })
    expect(text).toContain('| декабрь 2026 — идёт, по 24.12 | 2 000 ₽ | — | — | 500 ₽ | 1 500 ₽ | — | 900 км | 9,44 ₽/км |')
    for (const part of ['999', '5 555', 'страховка вперёд']) expect(text).not.toContain(part)
  })

  it('непринятый пробег помечен словами журнала, в месяц не взят', () => {
    const text = ask({ ...DATA, entries: [...ENTRIES, entry('E09', { date: '2026-12-21', kind: 'other', amount: 100, odometer: 119000 })] })
    expect(section(text, 'Записи за период')).toContain(`пробег 119 000 км (${SUSPECT_TEXT})`)
    expect(count(text, SUSPECT_TEXT)).toBe(1)
    expect(text).toMatch(/декабрь 2026 — идёт.* 900 км .*пробег 1 записи не сходится с соседними — не взят/)
  })

  it('меняли щиток — оговорка «Итогов» у месяца', () => {
    const text = ask({
      ...DATA,
      entries: [...ENTRIES, entry('E09', { date: '2026-12-22', odometer: 50, amount: 100 }), entry('E10', { date: '2026-12-23', odometer: 90, amount: 100 })],
    })
    expect(count(text, RESET_TEXT)).toBe(1)
    expect(text).toMatch(new RegExp(`декабрь 2026 — идёт.*${RESET_TEXT}`))
  })

  it('ремонт — один раз: в периоде или раньше него; старше года — нет', () => {
    const entries = [
      ...ENTRIES,
      entry('E09', { date: WEEK.from, kind: 'repair', amount: 10, what: 'первый день периода' }),
      entry('E10', { date: '2026-01-01', kind: 'repair', amount: 10, what: 'первый день года' }),
      entry('E11', { date: '2025-12-31', kind: 'repair', amount: 10, what: 'слишком давно' }),
    ]
    const text = ask({ ...DATA, entries })
    expect(count(text, 'замена колодок')).toBe(1)
    expect(count(text, 'первый день периода')).toBe(1)
    expect(section(text, 'Записи за период')).toContain('первый день периода')
    expect(section(text, 'Ремонты раньше периода')).toContain('первый день года')
    expect(text).not.toContain('слишком давно')
    // Квартал шире недели: ноябрьский ремонт переехал в записи периода, а не задвоился.
    const quarter = ask({ ...DATA, entries }, askPeriod('quarter', DAY))
    expect(count(quarter, 'замена колодок')).toBe(1)
    expect(section(quarter, 'Записи за период')).toContain('замена колодок')
  })

  it('перенос строки в «что сделать», АЗС и имени машины пункт не рвёт', () => {
    const text = ask({
      cars: [car('C1', 'Соля\nрис')],
      entries: [entry('E1', { station: 'Лук\r\nойл', fuel: '95', liters: 10, price: 50, amount: 500 })],
      plans: [plan('P1', { what: 'раз\nдва' })],
    })
    expect(text).toContain('### Соля рис')
    expect(text).toContain('- 95: Лук ойл · 50 ₽/л · 1 заправка · сравнить не с чем')
    expect(text).toContain('- раз два · Соля рис · без срока')
  })
})

describe('что не уходит', () => {
  /** Слепок базы целиком, как его отдаёт `exportAll`: с маршрутами и местами. */
  const full: { [S in keyof StoreRecord]: StoreRecord[S][] } = {
    cars: [...DATA.cars],
    entries: [...DATA.entries],
    plans: [...DATA.plans],
    prefs: [],
    points: [{ id: 'T1', updatedAt: at, name: 'Дом-точка', city: 'Тверь-город' }],
    routes: [{ id: 'R1', updatedAt: at, fromId: 'T1', toId: 'T1', name: 'через центр', link: 'https://yandex.ru/maps', note: 'дорога-заметка' }],
    trips: [{ id: 'S1', updatedAt: at, routeId: 'R1', date: DAY, start: '08:15', minutes: 38, source: 'timer', note: 'ливень' }],
    parkings: [{ id: 'K1', updatedAt: at, city: 'Тверь-город', where: 'двор за домом' }],
    parkingVisits: [{ id: 'V1', updatedAt: at, parkingId: 'K1', date: DAY, time: '19:40', result: 'none', note: 'всё занято' }],
  }

  it('поля «Госномер», маршрутов, поездок, мест, «где делал» и заметок планов нет', () => {
    const text = ask(full)
    expect(text).toContain('Солярис')
    for (const part of [
      'А123ВС77',
      'Госномер',
      'Дом-точка',
      'Тверь-город',
      'через центр',
      'yandex',
      'дорога-заметка',
      'ливень',
      '08:15',
      'двор за домом',
      'всё занято',
      'СТО на Лесной',
      'секретная заметка',
    ]) {
      expect(text).not.toContain(part)
    }
    expect(text).toBe(ask(DATA))
  })

  it('демо собирается целиком: две машины, без госномеров', () => {
    const demo = demoData(DAY)
    const text = ask({ cars: demo.cars, entries: demo.entries, plans: demo.plans, prefs: demo.prefs }, askPeriod('quarter', DAY))
    expect(count(text, '| месяц |')).toBe(2)
    for (const each of demo.cars ?? []) if (each.plate) expect(text).not.toContain(each.plate)
  })
})
