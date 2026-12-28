import { describe, expect, it } from 'vitest'
import type { Entry, Pause } from '../../app/model.ts'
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

/** Пробег машины с показаниями `list` и паузами `pauses` — на день `on`. */
const mileage = (list: readonly (readonly [number, number])[], pauses?: Pause[], on = day) =>
  mileagesOf(readings(list), [{ id: 'car-1', updatedAt: at, name: 'Солярис', ...(pauses && { pauses }) }], on).get('car-1')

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
    expect(whys.map((why) => why && why !== 'paused' && PACE_WHY[why])).toEqual([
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
      // Машины записи ещё не приехали: пробег и темп всё равно есть.
      [],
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

describe('темп и паузы — Р-50', () => {
  const ago = (days: number) => addDays(day, -days)

  it('проехали 6 000 км за 100 дней, стояли 134, проехали 600 за 10 — темп 60 км в день', () => {
    const list = [[244, 10_000], [200, 12_000], [144, 16_000], [0, 16_600]] as const
    const pause = { from: ago(143), to: ago(10) }
    expect(mileage(list, [pause])?.pace).toEqual({ perDay: 60, count: 4, from: ago(244), stood: 134 })
    // Поставили в день показания — дни те же.
    expect(mileage(list, [{ from: ago(144), to: ago(11) }])?.pace?.perDay).toBe(60)
    // Без паузы стоянка сошла бы за езду.
    expect(mileage(list)).toMatchObject({ pace: null, why: 'few' })
  })

  it('в темп попала стоянка — рядом сказано, без скольких дней; пауза вне отрезка — строка прежняя', () => {
    const list = [[244, 10_000], [200, 12_000], [144, 16_000], [0, 16_600]] as const
    const text = (pauses?: Pause[], on: readonly (readonly [number, number])[] = list) => {
      const pace = mileage(on, pauses)?.pace
      return pace ? paceText(pace, day).replace(/\s/g, ' ') : null
    }
    expect(text([{ from: ago(143), to: ago(10) }])).toBe('по 4 показаниям с 16.02, 60 км в день, без 134 дней паузы')
    // Стоянка наполовину до первого показания — считается только её часть внутри.
    const steady = [[60, 10_000], [30, 11_000], [0, 12_000]] as const
    expect(text([{ from: ago(80), to: ago(40) }], steady)).toBe('по 3 показаниям с 19.08, 51 км в день, без 21 дня паузы')
    expect(text([{ from: ago(200), to: ago(61) }], steady)).toBe(text(undefined, steady))
    expect(text(undefined, steady)).toBe('по 3 показаниям с 19.08, 33 км в день')
  })

  it('две паузы вычитаются обе; наложенные (приехали синхронизацией) — по разу', () => {
    const list = [[100, 10_000], [60, 11_000], [0, 13_000]] as const
    expect(mileage(list, [{ from: ago(20), to: ago(11) }, { from: ago(90), to: ago(51) }])?.pace?.perDay).toBe(60)
    expect(mileage(list, [{ from: ago(90), to: ago(51) }, { from: ago(80), to: ago(41) }])?.pace?.perDay).toBe(60)
  })

  it('на паузе темпа нет — «на паузе», а не «давно»; в последний день — ещё, на следующий — уже нет', () => {
    const list = [[100, 10_000], [80, 11_000], [60, 12_000]] as const
    expect(mileage(list, [{ from: ago(50) }])).toEqual({ last: { id: 'car-1-002', date: ago(60), km: 12_000 }, pace: null, why: 'paused', since: ago(50) })
    expect(mileage(list, [{ from: ago(50), to: day }])?.why).toBe('paused')
    expect(mileage(list, [{ from: ago(50), to: ago(1) }])?.pace?.perDay).toBe(50)
  })

  it('давность показания — в днях езды: сняли паузу — «впишите свежий» не говорит', () => {
    // За 45 дней до паузы — ещё свежее, за 46 — уже нет: как в день, когда её ставили.
    const until = (days: number) => [[days + 60, 10_000], [days + 30, 11_000], [days, 12_000]] as const
    const pause = { from: ago(100), to: ago(1) }
    expect(mileage(until(100 + PACE_STALE_DAYS), [pause])?.pace).not.toBeNull()
    expect(mileage(until(100 + PACE_STALE_DAYS + 1), [pause])).toMatchObject({ pace: null, why: 'stale' })
    // Пробег вписан в день постановки: и через 45 дней езды после снятия он свежий.
    expect(mileage(until(145), [{ from: ago(145), to: ago(46) }])?.pace).not.toBeNull()
  })

  it('весь промежуток между показаниями — на паузе: темпа нет, показаний мало', () => {
    const list = [[90, 10_000], [50, 10_100], [0, 10_200]] as const
    expect(mileage(list, [{ from: ago(90), to: ago(1) }])).toMatchObject({ pace: null, why: 'few' })
    expect(mileage(list, [{ from: ago(120), to: ago(1) }])).toMatchObject({ pace: null, why: 'few' })
  })

  it('испорченная пауза — не пауза: числа прежние', () => {
    const list = [[60, 10_000], [30, 11_200], [0, 12_400]] as const
    const broken = [{ from: 'вчера' }, { from: ago(10), to: ago(20) }, { from: ago(10), to: '2026-13-01' }, null, 'пауза']
    expect(mileage(list, broken as Pause[])).toEqual(mileage(list))
    expect(mileage(list, [])).toEqual(mileage(list))
  })

  it('пауза с завтрашнего дня (часы другого устройства) — сегодня машина ещё ездит', () => {
    const list = [[60, 10_000], [30, 11_200], [0, 12_400]] as const
    expect(mileage(list, [{ from: addDays(day, 1) }])).toEqual(mileage(list))
  })
})

describe('пробег и день по темпу', () => {
  const last = { id: 'e', date: '2026-10-08', km: 10_000 }
  const paced = { last, pace: { perDay: 40, count: 3, from: '2026-08-08' }, stands: [] }

  it('пробег растёт с дня последнего показания; показание из будущего назад не считается', () => {
    expect(kmAt(paced, day)).toBe(10_400)
    expect(kmAt(paced, '2026-10-01')).toBe(10_000)
  })

  it('день — первый, когда ориентир пройден; слишком далёкий — не дальше календаря', () => {
    expect(dayOfKm(10_400, paced)).toBe('2026-10-18')
    expect(dayOfKm(10_401, paced)).toBe('2026-10-19')
    expect(dayOfKm(1e12, { ...paced, pace: { ...paced.pace, perDay: 0.01 } })).toMatch(/^21\d\d-\d\d-\d\d$/)
  })

  it('дни паузы пропускают и пробег, и день: он не выпадает на стоянку (Р-50)', () => {
    const stood = { ...paced, stands: [{ from: '2026-10-12', to: '2026-10-21' }] }
    expect(kmAt(stood, '2026-10-22')).toBe(10_160)
    expect(kmAt(stood, '2026-10-24')).toBe(10_240)
    expect(dayOfKm(10_120, stood)).toBe('2026-10-11')
    expect(dayOfKm(10_160, stood)).toBe('2026-10-22')
    expect(dayOfKm(10_240, stood)).toBe('2026-10-24')
    expect(dayOfKm(1e12, { ...stood, pace: { ...paced.pace, perDay: 0.01 } })).toMatch(/^21\d\d-\d\d-\d\d$/)
  })

  it('основание — показания, с какого дня и сколько в день; год — только чужой', () => {
    const plain = (text: string) => text.replace(/\s/g, ' ')
    expect(plain(paceText({ perDay: 38.4, count: 14, from: '2026-06-03' }, day))).toBe('по 14 показаниям с 03.06, 38 км в день')
    expect(plain(paceText({ perDay: 0.4, count: 21, from: '2025-12-03' }, day))).toBe('по 21 показанию с 03.12.2025, меньше 1 км в день')
  })
})
