import { describe, expect, it } from 'vitest'
import { RESET_TEXT } from '../modules/log/stats.ts'
import { askPeriod, askText, OWN_QUESTION } from '../shared/core/ask.ts'
import { askMarkdown } from '../summary/ask-sections.ts'
import { ASK_QUESTIONS, ASK_RULES, ASK_UNKNOWN } from './ask.ts'

describe('вопросы «Спросить ИИ»', () => {
  it('три готовых, «Свой вопрос» — ядра', () => {
    expect(ASK_QUESTIONS.map((each) => each.label)).toEqual(['На чём экономить', 'Что скоро по машине', 'Что изменилось'])
    const ids = ASK_QUESTIONS.map((each) => each.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).not.toContain(OWN_QUESTION)
  })

  it('каждый просит отвечать по данным, с основанием и говорить, чего не хватает', () => {
    for (const each of ASK_QUESTIONS) expect(each.text.endsWith(ASK_RULES)).toBe(true)
    for (const part of ['только по данным', 'основание', 'не хватает']) expect(ASK_RULES).toContain(part)
  })

  it('оговорка — одной строкой: шапка данных у ядра построчная', () => {
    expect(ASK_UNKNOWN).not.toContain('\n')
    for (const part of ['пересчитывать её не надо', RESET_TEXT, '«не записано», а не «не ездили»', 'маршрутов', 'регламента завода']) {
      expect(ASK_UNKNOWN).toContain(part)
    }
  })

  it('весь текст: вопрос, оговорка, данные', () => {
    const day = '2026-12-24'
    const period = askPeriod('week', day)
    const data = askMarkdown({ cars: [], entries: [], plans: [], prefs: [] }, day, period)
    const question = ASK_QUESTIONS[0]?.text ?? ''
    const text = askText({ app: 'Авто', question, span: 'week', period, day, unknown: ASK_UNKNOWN, data })
    expect(text.startsWith(question)).toBe(true)
    expect(text.indexOf(`Чего приложение не знает: ${ASK_UNKNOWN}`)).toBeGreaterThan(0)
    expect(text.indexOf('## Машины')).toBeGreaterThan(text.indexOf(ASK_UNKNOWN))
  })
})
