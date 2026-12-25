import { describe, expect, it } from 'vitest'
import { FAR_AHEAD_YEARS, FAR_BACK_YEARS, farAgreeText, farDates, farQuestion, isFar } from './far.ts'

const day = '2026-12-25'

describe('далёкий год (Р-46)', () => {
  it('опечатки в годе — далеко, у записи и у срока плана', () => {
    for (const date of ['1026-12-15', '0202-12-15', '1926-12-15', '2062-12-15']) {
      expect(isFar(date, 'past', day), date).toBe(true)
      expect(isFar(date, 'term', day), date).toBe(true)
    }
  })

  it('обычные даты — нет: сегодня, прошлый год, двадцать лет назад', () => {
    for (const date of [day, '2025-01-01', '2016-12-15', '2006-05-01', '2027-01-10']) {
      expect(isFar(date, 'past', day), date).toBe(false)
      expect(isFar(date, 'term', day), date).toBe(false)
    }
  })

  it('граница — сегодня минус 50 лет: ровно на ней не спрашивать, днём раньше — да', () => {
    expect(FAR_BACK_YEARS).toBe(50)
    for (const use of ['past', 'term'] as const) {
      expect(isFar('1976-12-25', use, day)).toBe(false)
      expect(isFar('1976-12-24', use, day)).toBe(true)
    }
  })

  it('вперёд: у того, что было, — год, у срока плана — десять; день за границей — далеко', () => {
    expect(FAR_AHEAD_YEARS).toEqual({ past: 1, term: 10 })
    expect(isFar('2027-12-25', 'past', day)).toBe(false)
    expect(isFar('2027-12-26', 'past', day)).toBe(true)
    expect(isFar('2027-12-26', 'term', day)).toBe(false)
    expect(isFar('2036-12-25', 'term', day)).toBe(false)
    expect(isFar('2036-12-26', 'term', day)).toBe(true)
  })

  it('сегодня 29 февраля — границы считаются и в невисокосный год', () => {
    expect(isFar('2029-02-28', 'past', '2028-02-29')).toBe(false)
    expect(isFar('2029-03-01', 'past', '2028-02-29')).toBe(true)
    expect(isFar('1978-03-01', 'past', '2028-02-29')).toBe(false)
  })

  it('не дата — не далеко: об этом говорит сама форма', () => {
    for (const value of ['', '1026-02-30', '15.12.1026', '0026-12-15']) expect(isFar(value, 'past', day), value).toBe(false)
  })

  it('дату старой записи не трогали — не спрашивать; сменили на другую далёкую — спросить', () => {
    expect(farDates([{ value: '1026-12-15', was: '1026-12-15', use: 'past' }], day)).toEqual([])
    expect(farDates([{ value: '1026-12-16', was: '1026-12-15', use: 'past' }], day)).toEqual(['1026-12-16'])
    expect(farDates([{ value: '1026-12-15', was: '2026-12-15', use: 'past' }], day)).toEqual(['1026-12-15'])
    expect(farDates([{ value: '1026-12-15', was: undefined, use: 'past' }], day)).toEqual(['1026-12-15'])
  })

  it('дат две: далёкие — обе, одинаковые — раз, у каждой своя граница', () => {
    const dates = [
      { value: '1026-12-15', use: 'past' },
      { value: '2030-12-15', use: 'term' },
      { value: '2062-12-15', use: 'term' },
      { value: '1026-12-15', use: 'past' },
    ] as const
    expect(farDates(dates, day)).toEqual(['1026-12-15', '2062-12-15'])
  })

  it('вопрос и галочка: одна дата, две одного года, две разных', () => {
    expect(farQuestion(['1026-12-15'])).toBe('15.12.1026 — год верный?')
    expect(farAgreeText(['1026-12-15'])).toBe('Да, 1026 год')
    expect(farQuestion(['1026-12-15', '1026-12-20'])).toBe('15.12.1026 и 20.12.1026 — год верный?')
    expect(farAgreeText(['1026-12-15', '1026-12-20'])).toBe('Да, 1026 год')
    expect(farQuestion(['1026-12-15', '2062-12-20'])).toBe('15.12.1026 и 20.12.2062 — годы верные?')
    expect(farAgreeText(['1026-12-15', '2062-12-20'])).toBe('Да, 1026 и 2062 годы')
    expect(farQuestion(['0202-12-15'])).toBe('15.12.0202 — год верный?')
  })
})
