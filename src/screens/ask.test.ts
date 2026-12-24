import { describe, expect, it } from 'vitest'
import { RESET_TEXT } from '../modules/log/stats.ts'
import { ASK_SPANS, askChoice, askPeriod, askSpans, askText, OWN_QUESTION } from '../shared/core/ask.ts'
import { askMarkdown } from '../summary/ask-sections.ts'
import { ASK_QUESTIONS, ASK_RULES, ASK_UNKNOWN } from './ask.ts'

describe('вопросы «Спросить ИИ»', () => {
  it('три готовых, «Свой вопрос» — ядра', () => {
    expect(ASK_QUESTIONS.map((each) => each.label)).toEqual(['На чём экономить', 'Что скоро по машине', 'Что изменилось'])
    const ids = ASK_QUESTIONS.map((each) => each.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).not.toContain(OWN_QUESTION)
  })

  it('период — свой у вопроса; «Всё время» никто не просит', () => {
    const spans = ASK_QUESTIONS.map((each) => [each.label, askChoice(ASK_QUESTIONS, each.id, [], { span: null, sections: null }).span])
    expect(spans).toEqual([
      ['На чём экономить', 'quarter'],
      ['Что скоро по машине', 'week'],
      ['Что изменилось', 'month'],
    ])
    expect(askSpans(ASK_QUESTIONS)).toEqual(ASK_SPANS)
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
