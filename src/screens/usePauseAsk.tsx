import { useEffect, useRef, useState } from 'react'
import type { Car, Pause } from '../app/model.ts'
import { PAUSE_ANSWERS, pauseQuestion, type PauseAnswer } from '../modules/log/pauses.ts'

/**
 * Через столько вопрос подъезжает в окно целиком. Не сразу: он встаёт на место
 * «Сохранить», и второй тап двойного нажатия должен попасть в его текст, а не
 * в кнопку ответа.
 */
const SHOW_AFTER_MS = 500

/**
 * Вопрос «Снять паузу?» у заправки на паузе (Р-51) — брат `useYearAsk`.
 * `passes` зовут по «Сохранить», последним из проверок: ответа нет — `false`,
 * и вопрос встаёт на место `question`. Ответ — одной из двух кнопок, обе
 * сохраняют; «Сохранить» и Enter его не заменяют.
 *
 * `asked` — о чём спросить, пока форма набрана так; спрошенное помнится
 * машиной и паузой: сменили на другую стоящую — вопрос уходит до следующего
 * «Сохранить».
 */
export function usePauseAsk(asked: { car: Car; pause: Pause } | null, busy: boolean, onAnswer: (answer: PauseAnswer) => void) {
  const [seen, setSeen] = useState<string | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  const about = asked && `${asked.car.id} ${asked.pause.from}`
  const shown = about !== null && about === seen

  useEffect(() => {
    if (!shown) return
    const timer = setTimeout(() => panel.current?.scrollIntoView({ block: 'nearest' }), SHOW_AFTER_MS)
    return () => clearTimeout(timer)
  }, [shown])

  function passes(answer: PauseAnswer | undefined): boolean {
    // И с ответом вопрос остаётся на месте: запись может не удаться.
    setSeen(about)
    return about === null || answer !== undefined
  }

  const question = asked && shown && (
    <div className="panel confirm pause-ask" ref={panel}>
      <p>{pauseQuestion(asked.car, asked.pause)}</p>
      <div className="pause-ask__answers">
        {PAUSE_ANSWERS.map(({ answer, label }) => (
          <button key={answer} type="button" className="btn" disabled={busy} onClick={() => onAnswer(answer)}>
            {label}
          </button>
        ))}
      </div>
    </div>
  )

  return {
    passes,
    question,
    /** Убрать вопрос: он о прежнем «Сохранить», а сначала — ошибки и год. */
    forget: () => setSeen(null),
  }
}
