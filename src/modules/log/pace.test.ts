import { describe, expect, it } from 'vitest'
import type { Entry } from '../../app/model.ts'
import { addDays } from '../../shared/core/dates.ts'
import {
  dayOfKm,
  kmAt,
  mileagesOf,
  PACE_LONG_DAYS,
  PACE_MIN_DAYS,
  PACE_MIN_READINGS,
  PACE_SPAN_DAYS,
  PACE_STALE_DAYS,
  PACE_WHY,
  paceText,
} from './pace.ts'

const at = '2026-10-18T10:00:00.000Z'
const day = '2026-10-18'

/** Показания: за сколько дней до `day` и сколько километров; id — по порядку. */
function readings(list: readonly (readonly [ago: number, km: number])[], carId = 'car-1'): Entry[] {
  return list.map(([ago, odometer], i) => ({
    id: `${carId}-${String(i).padStart(3, '0')}`,
    updatedAt: at,
    carId,
    kind: 'fuel',
    date: addDays(day, -ago),
    amount: 2500,
    odometer,
  }))
}

const mileage = (list: readonly (readonly [number, number])[]) => mileagesOf(readings(list), day).get('car-1')

describe('темп езды — Р-36', () => {
  it('ровный темп: прирост между крайними ÷ дни, с основанием', () => {
    expect(mileage([[60, 10_000], [40, 10_800], [20, 11_600], [0, 12_400]])).toMatchObject({
      last: { km: 12_400, date: day },
      pace: { perDay: 40, count: 4, from: '2026-08-19' },
    })
  })

  it('показания старше отрезка в темп не идут: раньше ездили иначе', () => {
    const near = [[180, 20_000], [90, 21_800], [0, 23_600]] as const
    expect(mileage([[181, 19_000], ...near])?.pace).toEqual({ perDay: 20, count: 3, from: addDays(day, -PACE_SPAN_DAYS) })
  })

  it('в отрезке тесно — до самого раннего не старше года', () => {
    const tight = [[10, 14_900], [5, 14_950], [0, 15_000]] as const
    expect(mileage([[366, 7_000], [365, 7_700], [200, 11_000], ...tight])?.pace).toEqual({
      perDay: 20,
      count: 5,
      from: addDays(day, -PACE_LONG_DAYS),
    })
    expect(mileage([[366, 1_000], ...tight])).toMatchObject({ pace: null, why: 'few' })
  })

  it.each([
    { name: 'одно показание', list: [[0, 10_000]] },
    { name: 'два показания', list: [[60, 10_000], [0, 12_000]] },
    { name: 'три показания в одну неделю', list: [[6, 10_000], [3, 10_200], [0, 10_400]] },
    { name: '29 дней между крайними', list: [[29, 10_000], [10, 10_500], [0, 11_000]] },
    { name: 'два показания, и пробег не вырос', list: [[60, 10_000], [0, 10_000]] },
  ] as const)('темпа нет: $name', ({ list }) => {
    expect(mileage(list)).toMatchObject({ pace: null, why: 'few' })
  })

  it('темпа нет — три разные причины: показаний мало, пробег не вырос, последнее давно', () => {
    const flat = [[60, 10_000], [30, 10_000], [0, 10_000]] as const
    const whys = [
      mileage([[30, 10_000], [0, 10_000]]),
      mileage(flat),
      mileage(flat.map(([ago, km]) => [ago + PACE_STALE_DAYS + 1, km] as const)),
    ].map((each) => each?.why)
    expect(whys).toEqual(['few', 'flat', 'stale'])
    expect(whys.map((why) => why && PACE_WHY[why])).toEqual([
      'дата появится, когда будет три показания за месяц',
      'пробег между показаниями не вырос — даты нет',
      'последний пробег давно — впишите свежий',
    ])
  })

  it('30 дней между крайними — темп есть', () => {
    expect(mileage([[30, 10_000], [10, 10_500], [0, 11_200]])?.pace?.perDay).toBe(40)
  })

  it('последнему 45 дней — темп есть, 46 — нет: машина могла стоять', () => {
    const until = (ago: number) => mileage([[ago + 60, 10_000], [ago + 30, 11_000], [ago, 12_000]])
    expect(until(45)?.pace).not.toBeNull()
    expect(until(46)).toMatchObject({ last: { km: 12_000 }, pace: null, why: 'stale' })
  })

  it('ошибочное показание темп не меняет (Р-32)', () => {
    const right = [[60, 10_000], [40, 10_800], [20, 11_600], [0, 12_400]] as const
    const want = mileage(right)
    // Лишний ноль посреди ряда и потерянная цифра в самом свежем.
    expect(mileage([...right, [30, 112_000]])).toMatchObject({ last: { km: 12_400 }, pace: want?.pace })
    expect(mileage([[61, 9_960], ...right.slice(1), [0, 1_240]])?.pace).toMatchObject({ perDay: 40 })
  })

  it('замена щитка — считается только после неё', () => {
    const before = [[120, 149_000], [90, 152_000], [70, 154_000]] as const
    expect(mileage([...before, [40, 10], [20, 410], [0, 810]])).toMatchObject({
      last: { km: 810 },
      pace: { perDay: 20, count: 3, from: addDays(day, -40) },
    })
    expect(mileage([...before, [20, 10], [10, 210], [0, 410]])).toMatchObject({ pace: null, why: 'few' })
  })

  it('две машины не смешиваются; без показаний машины в ответе нет', () => {
    const mileages = mileagesOf(
      [...readings([[60, 10_000], [30, 11_200], [0, 12_400]]), ...readings([[60, 50_000], [30, 50_300], [0, 50_600]], 'car-2')],
      day,
    )
    expect(mileages.get('car-1')?.pace?.perDay).toBe(40)
    expect(mileages.get('car-2')?.pace?.perDay).toBe(10)
    expect(mileages.has('car-3')).toBe(false)
  })

  it('пороги — из решения', () => {
    expect([PACE_SPAN_DAYS, PACE_LONG_DAYS, PACE_MIN_DAYS, PACE_MIN_READINGS, PACE_STALE_DAYS]).toEqual([180, 365, 30, 3, 45])
  })
})

describe('пробег и день по темпу', () => {
  const last = { id: 'e', date: '2026-10-08', km: 10_000 }
  const pace = { perDay: 40, count: 3, from: '2026-08-08' }

  it('пробег растёт с дня последнего показания; показание из будущего назад не считается', () => {
    expect(kmAt(last, pace, day)).toBe(10_400)
    expect(kmAt(last, pace, '2026-10-01')).toBe(10_000)
  })

  it('день — первый, когда ориентир пройден; слишком далёкий — не дальше календаря', () => {
    expect(dayOfKm(10_400, last, pace)).toBe('2026-10-18')
    expect(dayOfKm(10_401, last, pace)).toBe('2026-10-19')
    expect(dayOfKm(1e12, last, { ...pace, perDay: 0.01 })).toMatch(/^21\d\d-\d\d-\d\d$/)
  })

  it('основание — показания, с какого дня и сколько в день; год — только чужой', () => {
    const plain = (text: string) => text.replace(/\s/g, ' ')
    expect(plain(paceText({ perDay: 38.4, count: 14, from: '2026-06-03' }, day))).toBe('по 14 показаниям с 03.06, 38 км в день')
    expect(plain(paceText({ perDay: 0.4, count: 21, from: '2025-12-03' }, day))).toBe('по 21 показанию с 03.12.2025, меньше 1 км в день')
  })
})
