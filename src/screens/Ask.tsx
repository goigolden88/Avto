import { db } from '../app/core.ts'
import { today, type Period } from '../shared/core/dates.ts'
import { AskAi } from '../shared/screens/AskAi.tsx'
import { askMarkdown } from '../summary/ask-sections.ts'
import { ASK_QUESTIONS, ASK_UNKNOWN, NOTES_AS_IS, PLAN_NOTES } from './ask.ts'

/** Слепок базы — на каждый выбор периода: запись, внесённая минуту назад, уже в тексте. */
async function markdown(period: Period): Promise<string> {
  return askMarkdown((await db.exportAll()).data, today(), period)
}

/**
 * «Спросить ИИ» (Р-41) — экран ядра (Я-50 «FamilyCore») с вопросами и данными
 * «Авто». Вход — значок в шапке «Главной». Под экраном — что уходит как
 * вписано: своего места для этой строки у экрана ядра нет.
 */
export function Ask() {
  return (
    <>
      <AskAi questions={ASK_QUESTIONS} markdown={markdown} unknown={ASK_UNKNOWN} />
      <p className="muted block">
        {NOTES_AS_IS}. {PLAN_NOTES}. Номер или адрес, вписанный в запись или план рукой, приложение не узнает. Поле
        «Госномер», маршруты, поездки и места в текст не входят.
      </p>
    </>
  )
}
