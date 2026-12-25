import { useState } from 'react'
import { farAgreeText, farDates, farQuestion, type FormDate } from '../modules/log/far.ts'
import { today } from '../shared/core/dates.ts'

/**
 * Вопрос о далёком годе (Р-46) — один на все формы с датой. `passes` зовут по
 * «Сохранить», до `once(…)`: далёкая дата без галочки — `false`, и вопрос
 * встаёт на место `question`, рядом с кнопкой. Второй тап по «Сохранить» его
 * не обходит.
 *
 * Спрошенное и отмеченное помнится самими датами: сменили на другую далёкую —
 * вопрос уходит до следующего «Сохранить» и галочки на нём нет. Поэтому пока
 * год набирают и поле проходит через «0202», ничего не мигает.
 *
 * `dates` — даты формы, а пока в ней другие ошибки — пусто: сначала они.
 */
export function useYearAsk(dates: readonly FormDate[]) {
  const [asked, setAsked] = useState<readonly string[]>([])
  const [agreed, setAgreed] = useState<readonly string[]>([])
  const far = farDates(dates, today())
  const sure = far.every((date) => agreed.includes(date))

  function passes(): boolean {
    if (!sure) setAsked(far)
    return sure
  }

  const question = far.length > 0 && far.every((date) => asked.includes(date)) && (
    <div className="panel confirm">
      <p>{farQuestion(far)}</p>
      <label className="check">
        <input type="checkbox" name="far-year" checked={sure} onChange={(event) => setAgreed(event.target.checked ? far : [])} />
        <span>{farAgreeText(far)}</span>
      </label>
    </div>
  )

  return { passes, question }
}
