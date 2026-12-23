import { describe, expect, it } from 'vitest'
import type { Entry } from '../../app/model.ts'
import { demoData } from '../../screens/demo.ts'
import { addDays } from '../../shared/core/dates.ts'
import { ALL, type LogFilter } from './filter.ts'
import { lastTaken, MAX_KM_PER_DAY, odometerIn, odometersOf, suspectsText } from './odometer.ts'
import { basisText, fuelNotes, fuelNoteText, perKmText, periodStats } from './stats.ts'

/** Неразрывные пробелы `toLocaleString` — обычными, чтобы ожидание читалось. */
const flat = (text: string) => text.replace(/[  ]/g, ' ')

const at = '2026-10-16T10:00:00.000Z'

function entry(id: string, date: string, odometer: number | undefined, fields: Partial<Entry> = {}): Entry {
  const reading = odometer === undefined ? {} : { odometer }
  return { id, updatedAt: at, carId: 'C1', kind: 'fuel', date, amount: 2500, ...reading, ...fields }
}

/** Заправки по списку «дата, км»: id — по порядку внесения. */
function fills(list: readonly (readonly [string, number])[]): Entry[] {
  return list.map(([date, km], i) => entry(`E${i + 1}`, date, km))
}

/** Непринятые показания числами и пробег за всё время. */
function result(entries: readonly Entry[]) {
  const odometer = odometersOf(entries).get('C1')
  return {
    suspects: (odometer?.all ?? []).filter((reading) => odometer?.suspects.has(reading.id)).map((reading) => reading.km),
    distance: odometerIn(odometer, null).distance,
  }
}

const month = (m: string): LogFilter => ({ ...ALL, period: { kind: 'month', month: m } })

/** Ряд из issue #53 — верный: 49 500 стоит там, где потом лишний ноль. */
const RIGHT = [
  ['2026-08-05', 48_000],
  ['2026-08-20', 48_500],
  ['2026-09-05', 49_000],
  ['2026-09-20', 49_500],
  ['2026-10-05', 50_000],
  ['2026-10-20', 50_500],
] as const

/** Он же с другим числом на месте `index`. */
const withKm = (index: number, km: number) => RIGHT.map(([date, own], i) => [date, i === index ? km : own] as const)

const DASHBOARD = [
  ['2026-01-01', 149_000],
  ['2026-01-10', 150_000],
  ['2026-01-20', 10],
  ['2026-02-01', 500],
  ['2026-03-01', 1_500],
] as const

describe('какое показание не берётся', () => {
  it.each([
    { name: 'верный ряд', list: RIGHT, suspects: [], distance: 2_500 },
    {
      name: 'неверное — раньше: без него соседи сходятся, без следующего нет',
      list: [
        ['2026-10-05', 50_000],
        ['2026-10-20', 58_500],
        ['2026-10-30', 51_000],
        ['2026-11-05', 51_500],
      ] as const,
      suspects: [58_500],
      distance: 1_500,
    },
    { name: 'заменили щиток', list: DASHBOARD, suspects: [], distance: 2_490 },
    { name: 'щиток, пока после замены одна запись', list: DASHBOARD.slice(0, 3), suspects: [10], distance: 1_000 },
    {
      name: 'в один день — по километрам, а не по внесению',
      list: [
        ['2026-10-01', 40_000],
        ['2026-10-10', 40_520],
        ['2026-10-10', 40_500],
      ] as const,
      suspects: [],
      distance: 520,
    },
    {
      name: 'точка вместо пробела: 48.210',
      list: [
        ['2026-08-05', 48_000],
        ['2026-08-20', 48.21],
        ['2026-09-05', 49_000],
      ] as const,
      suspects: [48.21],
      distance: 1_000,
    },
  ])('$name', ({ list, suspects, distance }) => {
    expect(result(fills(list))).toEqual({ suspects, distance })
  })

  it('лишний ноль или потерянная цифра в любой из шести записей — не взята она одна', () => {
    RIGHT.forEach(([, km], i) => {
      const digits = String(km)
      const lost = [...digits].map((_, at) => Number(digits.slice(0, at) + digits.slice(at + 1)))
      for (const wrong of [km * 10, ...lost]) {
        const distance = i === 0 || i === RIGHT.length - 1 ? 2_000 : 2_500
        expect(result(fills(withKm(i, wrong))), `${km} → ${wrong}`).toEqual({ suspects: [wrong], distance })
      }
    })
  })

  it('граница — предел за день на каждый день между записями и ещё один', () => {
    const limit = MAX_KM_PER_DAY * 3
    const pair = (km: number) => fills([['2026-10-01', 100], ['2026-10-03', 100 + km]])
    expect(result(pair(limit))).toEqual({ suspects: [], distance: limit })
    expect(result(pair(limit + 1))).toEqual({ suspects: [100 + limit + 1], distance: null })
    // В один день — предел одного дня.
    expect(result(fills([['2026-10-01', 100], ['2026-10-01', 100 + MAX_KM_PER_DAY]])).suspects).toEqual([])
  })

  it('порядок записей в массиве на итог не влияет', () => {
    for (const list of [withKm(3, 495_000), DASHBOARD]) {
      const right = fills(list)
      const want = result(right)
      right.forEach((_, i) => {
        const turned = [...right.slice(i), ...right.slice(0, i)]
        expect(result(turned)).toEqual(want)
        expect(result([...turned].reverse())).toEqual(want)
      })
    }
  })

  it('удалённые, без пробега и с испорченной датой — не показания; машины не смешиваются', () => {
    const odometers = odometersOf([
      ...fills(RIGHT),
      entry('X1', '2026-09-21', 495_000, { deleted: true }),
      entry('X2', '2026-09-21', undefined),
      entry('X3', 'вчера', 495_000),
      entry('X4', '2026-09-21', 7_000, { carId: 'C2', kind: 'wash' }),
    ])
    expect(odometers.get('C1')?.all).toHaveLength(RIGHT.length)
    expect(odometers.get('C1')?.suspects.size).toBe(0)
    expect(odometers.get('C2')?.taken.map((reading) => reading.km)).toEqual([7_000])
  })

  it('две ошибки подряд в одну сторону — как два новых отсчёта: пометки нет, но и пробег разумный', () => {
    const list = RIGHT.map(([date, km], i) => [date, i === 2 ? 490_000 : i === 3 ? 495_000 : km] as const)
    expect(result(fills(list))).toEqual({ suspects: [], distance: 500 + 5_000 + 500 })
  })

  it('5 000 записей, каждая пятая с опечаткой, — не квадратичный проход', () => {
    let reads = 0
    const many = Array.from({ length: 5_000 }, (_, i) => {
      const km = 10_000 + i * 100
      const each = entry(`E${String(i).padStart(4, '0')}`, addDays('2010-01-01', i), undefined)
      const odometer = i % 5 === 2 ? km * 10 : km
      return Object.defineProperty(each, 'odometer', {
        enumerable: true,
        get: () => {
          reads += 1
          return odometer
        },
      })
    })
    const odometer = odometersOf(many).get('C1')
    // Запись читается один раз, а дальше — проход по показаниям с одним соседом в обе стороны.
    expect(reads).toBe(many.length)
    expect(odometer?.suspects.size).toBe(1_000)
    expect(odometerIn(odometer, null).distance).toBe(499_900)
  })

  it('в демо непринятых показаний нет', () => {
    for (const odometer of odometersOf(demoData('2026-10-17').entries).values()) expect(odometer.suspects.size).toBe(0)
  })
})

describe('последнее взятое показание', () => {
  it('непринятое не отдаётся, в один день — большее', () => {
    expect(lastTaken('C1', fills(withKm(5, 505_000)))).toMatchObject({ km: 50_000, date: '2026-10-05' })
    expect(lastTaken('C1', fills([['2026-10-10', 40_520], ['2026-10-10', 40_500]]))?.km).toBe(40_520)
    expect(lastTaken('C9', fills(RIGHT))).toBeNull()
  })
})

describe('итоги и строка заправки с лишним нулём (issue #53)', () => {
  const entries = fills(withKm(3, 495_000))

  it('у сентября и октября — пробег и цена, а не «0,01» и «мало данных»', () => {
    const september = periodStats(entries, month('2026-09')).cars[0]!
    expect(september).toMatchObject({ distance: 500, withOdometer: 1, suspects: 1, records: 2 })
    expect(flat(perKmText(september.allMoney, september.distance, '₽'))).toBe('10 ₽/км')
    expect(flat(basisText(september))).toBe('пробег 500 км, по 1 записи из 2')

    const october = periodStats(entries, month('2026-10')).cars[0]!
    expect(october).toMatchObject({ distance: 1_500, withOdometer: 2, suspects: 0 })
    expect(flat(perKmText(october.allMoney, october.distance, '₽'))).toBe('3,33 ₽/км')
  })

  it('у непринятой «+N км» нет, у следующей — от последней взятой', () => {
    const notes = fuelNotes(entries)
    expect(fuelNoteText(notes.get('E4'))).toBe('')
    expect(flat(fuelNoteText(notes.get('E5')))).toBe('+1 000 км с прошлой')
    expect(flat(fuelNoteText(notes.get('E6')))).toBe('+500 км с прошлой')
  })

  it('после замены щитка у первой заправки — «одометр меньше прошлого», дальше — км', () => {
    const notes = fuelNotes(fills(DASHBOARD))
    expect(fuelNoteText(notes.get('E3'))).toBe('одометр меньше прошлого')
    expect(flat(fuelNoteText(notes.get('E4')))).toBe('+490 км с прошлой')
  })

  it('заправка и мойка одного дня: пробег — до большего показания, кто бы ни был вписан раньше', () => {
    const day = [
      entry('E1', '2026-10-01', 40_000),
      entry('E2', '2026-10-10', 40_520, { kind: 'wash' }),
      entry('E3', '2026-10-10', 40_500),
    ]
    expect(periodStats(day, month('2026-10')).cars[0]?.distance).toBe(520)
    expect(flat(fuelNoteText(fuelNotes(day).get('E3')))).toBe('+500 км с прошлой')
  })

  it('две заправки в один день, вписанные от свежей к старой, — км у большего показания', () => {
    const notes = fuelNotes(fills([['2026-10-10', 40_900], ['2026-10-10', 40_500], ['2026-10-01', 40_000]]))
    expect(flat(fuelNoteText(notes.get('E1')))).toBe('+400 км с прошлой')
    expect(flat(fuelNoteText(notes.get('E2')))).toBe('+500 км с прошлой')
  })

  it('число непринятых словами', () => {
    expect(suspectsText(0)).toBe('')
    expect(suspectsText(1)).toBe('пробег 1 записи не сходится с соседними — не взят')
    expect(suspectsText(2)).toBe('пробег 2 записей не сходится с соседними — не взят')
    expect(suspectsText(21)).toBe('пробег 21 записи не сходится с соседними — не взят')
  })
})
