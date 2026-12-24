import { describe, expect, it } from 'vitest'
import type { Entry } from '../../app/model.ts'
import { demoData } from '../../screens/demo.ts'
import { addDays } from '../../shared/core/dates.ts'
import { ALL, type LogFilter } from './filter.ts'
import {
  conflictOf,
  conflictText,
  MAX_KM_PER_DAY,
  odometerIn,
  odometersOf,
  parseOdometer,
  readingDay,
  sinceReset,
  suspectsText,
} from './odometer.ts'
import { basisText, fuelNotes, fuelNoteText, perKmText, periodStats as statsOn } from './stats.ts'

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

const periodStats = (entries: readonly Entry[], filter: LogFilter) => statsOn(entries, filter, '2026-12-23')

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
    const last = (list: readonly (readonly [string, number])[]) => odometersOf(fills(list)).get('C1')?.taken.at(-1)
    expect(last(withKm(5, 505_000))).toMatchObject({ km: 50_000, date: '2026-10-05' })
    expect(last([['2026-10-10', 40_520], ['2026-10-10', 40_500]])?.km).toBe(40_520)
  })
})

describe('показания с последнего нового отсчёта', () => {
  const kmSince = (list: readonly (readonly [string, number])[]) =>
    sinceReset(odometersOf(fills(list)).get('C1')?.taken ?? []).map((reading) => reading.km)

  it('щиток не меняли — все; меняли — только после замены', () => {
    expect(kmSince(RIGHT)).toEqual(RIGHT.map(([, km]) => km))
    expect(kmSince(DASHBOARD)).toEqual([10, 500, 1_500])
    expect(kmSince([])).toEqual([])
  })
})

describe('пробег из поля и из импорта — Р-33', () => {
  it.each([
    ['48.210', 48_210],
    ['48,210', 48_210],
    ['112.340', 112_340],
    ['1.112.340', 1_112_340],
    ['1,112,340', 1_112_340],
    ['48 210', 48_210],
    ['48 210', 48_210],
    ['48210', 48_210],
    ['0', 0],
    ['48210,5', 48_210.5],
    ['48210.55', 48_210.55],
    ['48.21', 48.21],
    ['48.', 48],
  ])('«%s» → %d', (input, km) => {
    expect(parseOdometer(input)).toBe(km)
  })

  it('пусто — не заполнено; прочее — не число', () => {
    expect(parseOdometer('')).toBeUndefined()
    expect(parseOdometer('  ')).toBeUndefined()
    for (const input of ['много', '-5', '48.2105', '48210.125', '0.125', '1.112,340', '48.210,5', '1.11.340', '48..210', '48.210.']) {
      expect(parseOdometer(input), input).toBeNaN()
    }
  })
})

describe('предупреждение при вводе — Р-33', () => {
  /** Ряд без 20.09 — его и вписывают. */
  const others = fills(RIGHT.filter(([date]) => date !== '2026-09-20'))
  const check = (date: string, km: number, list: readonly Entry[] = others, id = 'NEW') => {
    const conflict = conflictOf({ id, date, km }, 'C1', list)
    return conflict && { dropped: conflict.dropped, km: conflict.neighbours.map((each) => each.km) }
  }

  it('задним числом между двумя записями: верное — молчит, лишний ноль и потерянная цифра — оба соседа', () => {
    expect(check('2026-09-20', 49_500)).toBeNull()
    for (const wrong of [495_000, 4_950, 48.21]) {
      expect(check('2026-09-20', wrong), String(wrong)).toEqual({ dropped: 'own', km: [49_000, 50_000] })
    }
  })

  it('последней записью или первой — сосед один', () => {
    expect(check('2026-11-05', 510_000)).toEqual({ dropped: 'own', km: [50_500] })
    expect(check('2026-11-05', 5_100)).toEqual({ dropped: 'own', km: [50_500] })
    expect(check('2026-07-20', 475_000)).toEqual({ dropped: 'own', km: [48_000] })
  })

  it('сосед, который сам не взят, не называется', () => {
    const list = fills([['2026-08-05', 48_000], ['2026-08-15', 52_000], ['2026-08-20', 49_000], ['2026-09-05', 49_500]])
    expect(result(list).suspects).toEqual([52_000])
    expect(check('2026-08-10', 485_000, list)).toEqual({ dropped: 'own', km: [48_000, 49_000] })
  })

  it('первая запись машины — сверять не с чем; чужие, удалённые и без пробега — не соседи', () => {
    expect(check('2026-09-20', 495_000, [])).toBeNull()
    const strangers = [
      entry('X1', '2026-09-05', 49_000, { carId: 'C2' }),
      entry('X2', '2026-09-05', 49_000, { deleted: true }),
      entry('X3', '2026-09-05', undefined),
    ]
    expect(check('2026-09-20', 495_000, strangers)).toBeNull()
  })

  it('правка самой себя: своя старая цифра — не сосед', () => {
    const list = fills(withKm(3, 495_000))
    expect(check('2026-09-20', 49_500, list, 'E4')).toBeNull()
    expect(check('2026-09-20', 495_000, list, 'E4')).toEqual({ dropped: 'own', km: [49_000, 50_000] })
    // Единственная запись машины — менять можно на что угодно.
    expect(check('2026-09-20', 5, [entry('E1', '2026-09-20', 49_500)], 'E1')).toBeNull()
  })

  it('заменили щиток: на первой записи предупреждение есть, на второй — нет', () => {
    const before = fills(DASHBOARD.slice(0, 2))
    expect(check('2026-01-20', 10, before)).toEqual({ dropped: 'own', km: [150_000] })
    expect(check('2026-02-01', 500, fills(DASHBOARD.slice(0, 3)))).toBeNull()
  })

  it('вписанное встаёт в расчёт, а верный сосед из него выпадает — тоже предупреждение, но про соседа', () => {
    expect(check('2026-09-01', 50_000, fills([['2026-09-05', 49_000]]))).toEqual({ dropped: 'neighbours', km: [49_000] })
    expect(check('2026-08-25', 49_200, fills(RIGHT))).toEqual({ dropped: 'neighbours', km: [49_000] })
  })

  it('верное число, с которым нашлась чужая ошибка, — без предупреждения', () => {
    expect(check('2026-09-20', 49_500, fills([['2026-08-05', 480_000], ['2026-09-05', 49_000]]))).toBeNull()
  })

  it('предупреждение совпадает с тем, что посчитает журнал после сохранения', () => {
    for (const km of [4_950, 49_000, 49_500, 50_100, 495_000]) {
      const own = entry('NEW', '2026-09-20', km)
      const saved = odometersOf([...others, own]).get('C1')!
      const conflict = conflictOf({ id: 'NEW', date: own.date, km }, 'C1', others)
      expect(conflict?.dropped === 'own', String(km)).toBe(saved.suspects.has('NEW'))
      expect(conflict === null, String(km)).toBe(saved.suspects.size === 0)
    }
  })

  it('словами: соседи с датой и километрами, что не войдёт в расчёт', () => {
    const text = (date: string, km: number, list: readonly Entry[], day = '2026-12-23') =>
      flat(conflictText(conflictOf({ id: 'NEW', date, km }, 'C1', list)!, day))
    const tail = 'Заменили щиток — сохраняйте: после следующей записи отсчёт пойдёт заново.'
    expect(text('2026-09-20', 495_000, others)).toBe(
      'Не сходится с соседними записями: 05.09 — 49 000 км, 05.10 — 50 000 км. ' +
        `Проверьте; сохранится, как введено, но в расчёт не войдёт. ${tail}`,
    )
    expect(text('2026-11-05', 510_000, others, '2027-01-10')).toBe(
      'Не сходится с соседней записью: 20.10.2026 — 50 500 км. ' +
        `Проверьте; сохранится, как введено, но в расчёт не войдёт. ${tail}`,
    )
    expect(text('2026-09-01', 50_000, fills([['2026-09-05', 49_000]]))).toBe(
      'Не сходится с соседней записью: 05.09 — 49 000 км. ' +
        `Проверьте; сохранится, как введено, но в расчёт не войдёт соседняя запись. ${tail}`,
    )
  })

  it('день показания: в этот год — без года', () => {
    expect(readingDay('2026-10-12', '2026-12-01')).toBe('12.10')
    expect(readingDay('2025-10-12', '2026-12-01')).toBe('12.10.2025')
  })
})

describe('итоги и строка заправки с лишним нулём (issue #53)', () => {
  const entries = fills(withKm(3, 495_000))

  it('у сентября и октября — пробег и цена, а не «0,01» и «мало данных»', () => {
    const september = periodStats(entries, month('2026-09')).cars[0]!
    // Отрезок — 20.08…05.09: заправка 20.09 с лишним нулём — уже после него.
    expect(september).toMatchObject({ distance: 500, withOdometer: 2, suspects: 1, records: 2 })
    expect(flat(perKmText(september.allMoney, september.distance, '₽'))).toBe('5 ₽/км')
    expect(flat(basisText(september, '2026-12-23'))).toBe('пробег 500 км с 20.08 по 05.09, по 2 записям из 2')

    // 05.09…20.10: три заправки по 2 500 на 1 500 км.
    const october = periodStats(entries, month('2026-10')).cars[0]!
    expect(october).toMatchObject({ distance: 1_500, withOdometer: 3, suspects: 0, records: 4 })
    expect(flat(perKmText(october.allMoney, october.distance, '₽'))).toBe('5 ₽/км')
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
