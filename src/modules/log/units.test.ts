import { describe, expect, it } from 'vitest'
import { fieldLabel } from './entries.ts'
import { conflictText } from './odometer.ts'
import { CHEAP_SPAN, consumptionText } from './stats.ts'

/** Обычный пробел между числом и единицей — на узком экране они разорвутся. */
const SPACE = String.fromCharCode(32)

/** Подставленное число, обычный пробел и единица: `${km} км`, `{count} %`, `${price} ${currency}`. */
const TORN = new RegExp(`\\}${SPACE}(?:(?:км|л|мин|ч|мес|₽)(?!\\p{L})|%|\\$?\\{currency\\}|\\$\\{plural\\([^)]*(?:день|недел|месяц))`, 'gu')

/** Код без комментариев: примеры в них на экран не идут. */
const bare = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

/** Тексты журнала, планов и итогов: расчёты и сами экраны. */
const SOURCES = import.meta.glob<string>(
  [
    './*.ts',
    '../plans/*.ts',
    '../../screens/{Journal,YearTotals,EntryForm,Plans}.tsx',
    '!./*.test.ts',
    '!../plans/*.test.ts',
  ],
  { query: '?raw', import: 'default', eager: true },
)

describe('число и единица не рвутся на две строки', () => {
  it('расход, предупреждение о пробеге, срок сравнения АЗС и подпись поля', () => {
    const texts = [
      consumptionText({ average: 7.8, count: 2 }),
      conflictText({ dropped: 'own', neighbours: [{ id: 'E1', date: '2026-10-01', km: 49_000 }] }, '2026-10-05'),
      CHEAP_SPAN,
      fieldLabel('consumption', 'fuel'),
    ]
    for (const text of texts) expect(text).not.toMatch(new RegExp(`\\d${SPACE}(?:км|л|месяц)|\\d${SPACE}\\d`))
    expect(texts[0]).toMatch(/^7,8\sл\/100\sкм по 2 заправкам$/)
    expect(texts[1]).toMatch(/49\s000\sкм/)
  })

  it('других мест с обычным пробелом перед единицей на экранах журнала, планов и итогов нет', () => {
    // `REMIND_EARLY_TEXT` — текст уведомления: его переносит телефон, а не экран приложения.
    const torn = Object.entries(SOURCES).flatMap(([file, code]) =>
      bare(code)
        .split('\n')
        .filter((line) => line.search(TORN) >= 0 && !line.includes('REMIND_EARLY_TEXT ='))
        .map((line) => `${file}: ${line.trim()}`),
    )
    expect(Object.keys(SOURCES).length).toBeGreaterThan(10)
    expect(torn).toEqual([])
  })
})
