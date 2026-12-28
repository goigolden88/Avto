import { Fragment, useState } from 'react'
import { db } from '../app/core.ts'
import type { Car, Entry } from '../app/model.ts'
import { UNDO_HINT } from '../deleted.ts'
import { carOptions } from '../modules/log/cars.ts'
import {
  buildEntry,
  checkDraft,
  ENTRY_TOGETHER,
  entryDates,
  entryNames,
  fieldLabel,
  KIND_FIELDS,
  KIND_LABELS,
  KINDS,
  odometerWarning,
  TANK_FULL,
  TANK_MARKS,
  withCar,
  withKind,
  withPaid,
  type EntryDraft,
  type KindField,
} from '../modules/log/entries.ts'
import { FUEL_HINTS, MISMATCH_PERCENT, type FuelField } from '../modules/log/fuel.ts'
import { formatMoney, formatNumber, parseNumber } from '../modules/log/numbers.ts'
import { endPause, pauseToAsk, type PauseAnswer } from '../modules/log/pauses.ts'
import { nowIso, today } from '../shared/core/dates.ts'
import { ulid } from '../shared/core/id.ts'
import { EditedNote } from '../shared/ui/EditedNote.tsx'
import { notSaved, useOnce } from '../shared/ui/once.ts'
import { useEdited } from './useEdited.ts'
import { usePauseAsk } from './usePauseAsk.tsx'
import { useYearAsk } from './useYearAsk.tsx'

/** Текстовые поля вида — строкой ввода. */
const TEXT_FIELDS: readonly KindField[] = ['station', 'what', 'service', 'violation']

/** Строка под числами заправки: что посчитается при сохранении. */
const COMPUTED: Record<FuelField, string> = {
  liters: 'Литры посчитаются',
  price: 'Цена литра посчитается',
  amount: 'Сумма посчитается',
}

/** Поля бака стоят отдельно — после строки «посчитается». */
const isTank = (field: KindField) => field === 'tankBefore' || field === 'tankAfter'

/** Числовые — с дробной клавиатурой; запятая принимается. */
const NUMBER_FIELDS: readonly KindField[] = ['liters', 'price', 'amount', 'odometer', 'consumption']

/**
 * Форма записи журнала — новой и правки, одна и та же. Поля — по виду
 * (`KIND_FIELDS`); дата и примечание — у всех. У заправки под числами
 * видно, какое посчитается и каким, а три несходящихся числа дают
 * предупреждение — сохраняется всё равно, как введено (Р-06). Бак до и
 * после — процентами, по желанию (Р-25). Пробег, который не сходится
 * с соседними записями машины, — тоже предупреждение, под полем (Р-33).
 * Далёкий год — вопрос с галочкой по «Сохранить» (Р-46), новая заправка на
 * паузе — вопрос, снять ли её (Р-51). Правка пишет только
 * изменённое — поверх свежей записи (Р-49).
 *
 * Чего не хватает, видно после первого «Сохранить»: кричать «нет суммы»
 * на пустой форме, которую только открыли, незачем.
 */
export function EntryForm({
  initial,
  base,
  cars,
  entries,
  currency,
  onSaved,
  onDone,
}: {
  initial: EntryDraft
  /** Прежняя запись при правке. Нет — новая. */
  base?: Entry
  /** Живые машины, и в архиве тоже: у правки старой записи машина могла уйти в архив. */
  cars: readonly Car[]
  /** Весь журнал, а не показанное отбором: с ним сверяется пробег. */
  entries: readonly Entry[]
  currency: string
  /** Запись сохранена — до `onDone`: «Сделано» у плана ставит ему дату и ссылку на запись (Р-28). */
  onSaved?: (entry: Entry) => Promise<unknown>
  onDone: () => void
}) {
  const [draft, setDraft] = useState(initial)
  const [tried, setTried] = useState(false)
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState('')
  // Id новой записи — один на форму: повторное «Сохранить» после ошибки
  // перепишет ту же запись, а не заведёт вторую.
  const [newId] = useState(ulid)
  const { busy, once } = useOnce()
  const edit = useEdited('entries', base, draft)

  const check = checkDraft(draft)
  const year = useYearAsk(check.errors.length > 0 ? [] : entryDates(draft, edit.opened))
  const odometerNote = odometerWarning(draft, base?.id ?? newId, entries, today())
  const fuelOf = (carId: string) => cars.find((car) => car.id === carId)?.fuel

  // Только у новой записи и без ошибок в ней: сначала они.
  const car = cars.find((each) => each.id === draft.carId)
  const standing = base || !car || check.errors.length > 0 ? null : pauseToAsk(draft, car, today())
  const pause = usePauseAsk(car && standing ? { car, pause: standing } : null, busy, (answer) => save({ answer }))

  /** `null` — форме есть что сказать, она остаётся. */
  async function run(work: () => Promise<unknown>) {
    setError('')
    try {
      await once(async () => {
        if ((await work()) !== null) onDone()
      })
    } catch (failure) {
      setError(notSaved(failure))
    }
  }

  function save({ revive = false, answer }: { revive?: boolean; answer?: PauseAnswer } = {}) {
    setTried(true)
    edit.forget()
    pause.forget()
    const build = (from: EntryDraft) => buildEntry(from, edit.opened, newId, nowIso())
    const made = build(draft)
    if (!made.ok || !year.passes() || !pause.passes(answer)) return
    const clean = build(edit.start)
    void run(async () => {
      const saved = await edit.save(made.entry, {
        untouched: clean.ok ? clean.entry : undefined,
        together: ENTRY_TOGETHER,
        revive,
      })
      // После записи: сбой посреди — «Сохранить» ещё раз перепишет её же, а пауза без заправки не пропадёт.
      if (saved && answer === 'end') await db.update('cars', saved.carId, (fresh) => endPause(fresh, saved.date, today()))
      if (saved) await onSaved?.(saved)
      return saved
    })
  }

  const text = (field: 'station' | 'what' | 'service' | 'violation' | 'fuel' | 'note' | 'date' | 'paidDate') =>
    (event: { target: { value: string } }) => setDraft({ ...draft, [field]: event.target.value })

  function input(field: KindField) {
    const label = fieldLabel(field, draft.kind)

    if (field === 'fuel') {
      return (
        <div key={field} className="field">
          <span>{label}</span>
          <div className="row row--wrap" role="group" aria-label="Подсказки топлива">
            {FUEL_HINTS.map((hint) => (
              <button
                key={hint}
                type="button"
                className={hint === draft.fuel.trim() ? 'btn btn--primary' : 'btn'}
                aria-pressed={hint === draft.fuel.trim()}
                onClick={() => setDraft({ ...draft, fuel: hint })}
              >
                {hint}
              </button>
            ))}
          </div>
          <input name="fuel" value={draft.fuel} autoComplete="off" placeholder="или своё: 98" onChange={text('fuel')} />
        </div>
      )
    }

    // Бак — процентом в поле или кнопкой «¼ ½ ¾ полный» (Р-25).
    if (field === 'tankBefore' || field === 'tankAfter') {
      const percent = parseNumber(draft[field])
      return (
        <div key={field} className="field">
          <span>{label}, %</span>
          <div className="row row--wrap" role="group" aria-label={`${label} — быстро`}>
            {TANK_MARKS.map((mark) => (
              <button
                key={mark.label}
                type="button"
                className={percent === mark.percent ? 'btn btn--primary' : 'btn'}
                aria-pressed={percent === mark.percent}
                onClick={() => setDraft({ ...draft, [field]: String(mark.percent) })}
              >
                {mark.label}
              </button>
            ))}
          </div>
          <input
            name={field}
            value={draft[field]}
            inputMode="decimal"
            autoComplete="off"
            aria-label={`${label}, %`}
            placeholder={`от 0 до ${TANK_FULL}`}
            onChange={(event) => setDraft({ ...draft, [field]: event.target.value })}
          />
        </div>
      )
    }

    if (field === 'paid') {
      return (
        <label key={field} className="check">
          <input
            type="checkbox"
            name="paid"
            checked={draft.paid}
            onChange={(event) => setDraft(withPaid(draft, event.target.checked, today()))}
          />
          <span>{label}</span>
        </label>
      )
    }

    if (field === 'paidDate') {
      if (!draft.paid) return null
      return (
        <label key={field} className="field">
          <span>{label}</span>
          <input type="date" name="paidDate" value={draft.paidDate} onChange={text('paidDate')} />
        </label>
      )
    }

    if (NUMBER_FIELDS.includes(field)) {
      const key = field as 'liters' | 'price' | 'amount' | 'odometer' | 'consumption'
      const computed = check.computed?.field === key ? check.computed : null
      return (
        <Fragment key={field}>
          <label className="field">
            <span>{key === 'amount' || key === 'price' ? `${label}, ${currency}` : label}</span>
            <input
              name={key}
              value={draft[key]}
              inputMode="decimal"
              autoComplete="off"
              placeholder={computed ? `посчитается: ${formatNumber(computed.value)}` : undefined}
              onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
            />
          </label>
          {key === 'odometer' && odometerNote && <p className="warning">{odometerNote}</p>}
        </Fragment>
      )
    }

    if (TEXT_FIELDS.includes(field)) {
      const key = field as 'station' | 'what' | 'service' | 'violation'
      return (
        <label key={field} className="field">
          <span>{label}</span>
          <input name={key} value={draft[key]} autoComplete="off" onChange={text(key)} />
        </label>
      )
    }

    return null
  }

  const computed = check.computed
  const fields = KIND_FIELDS[draft.kind]

  return (
    <form
      className="form entry-form"
      onSubmit={(event) => {
        event.preventDefault()
        save()
      }}
    >
      <h2 className="entry-form__title">{base ? 'Запись' : 'Новая запись'}</h2>

      <div className="row row--wrap kinds" role="group" aria-label="Вид записи">
        {KINDS.map((kind) => (
          <button
            key={kind}
            type="button"
            className={kind === draft.kind ? 'btn btn--primary' : 'btn'}
            aria-pressed={kind === draft.kind}
            onClick={() => setDraft(withKind(draft, kind, fuelOf(draft.carId)))}
          >
            {KIND_LABELS[kind]}
          </button>
        ))}
      </div>

      <label className="field">
        <span>Машина</span>
        <select
          name="car"
          value={draft.carId}
          onChange={(event) =>
            setDraft(withCar(draft, event.target.value, fuelOf(draft.carId), fuelOf(event.target.value)))
          }
        >
          {carOptions(cars, draft.carId, today()).map((option) => (
            <option key={option.id} value={option.id}>
              {option.name}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        <span>Дата</span>
        <input type="date" name="date" value={draft.date} onChange={text('date')} />
      </label>

      {fields.filter((field) => !isTank(field)).map(input)}

      {draft.kind === 'fuel' && computed && (
        <p className="muted computed">
          {COMPUTED[computed.field]}:{' '}
          {computed.field === 'liters' ? `${formatNumber(computed.value)} л` : formatMoney(computed.value, currency)}
        </p>
      )}

      {draft.kind === 'fuel' && check.expectedAmount !== null && (
        <p className="warning">
          Литры × цена = {formatMoney(check.expectedAmount, currency)}, а сумма введена другая — расходится больше чем
          на {formatNumber(MISMATCH_PERCENT)}&nbsp;%. Сохранится, как введено; чтобы сумма посчиталась сама, очистите её.
        </p>
      )}

      {/* Бак — после чисел и строки «посчитается»: она про литры, цену и сумму. */}
      {fields.filter(isTank).map(input)}

      <label className="field">
        <span>Примечание</span>
        <textarea name="note" rows={2} value={draft.note} onChange={text('note')} />
      </label>

      {tried &&
        check.errors.map((each) => (
          <p key={each} className="error">
            {each}
          </p>
        ))}
      {error && <p className="error">{error}</p>}
      <EditedNote
        result={edit.result}
        names={entryNames(draft.kind)}
        // Удалили и машину — возвращать записи не к чему.
        onRevive={cars.some((car) => car.id === draft.carId) ? () => save({ revive: true }) : undefined}
        onClose={() => edit.close(onDone)}
      />
      {!asking && year.question}
      {pause.question}

      {asking && base ? (
        <div className="panel confirm">
          <p>Удалить запись? {UNDO_HINT}</p>
          <div className="row">
            <button
              type="button"
              className="btn btn--danger"
              disabled={busy}
              onClick={() => void run(() => db.remove('entries', base.id))}
            >
              Удалить
            </button>
            <button type="button" className="btn" onClick={() => setAsking(false)}>
              Отмена
            </button>
          </div>
        </div>
      ) : (
        <div className="form__actions row--wrap">
          {base && (
            <button type="button" className="btn btn--danger" onClick={() => setAsking(true)}>
              Удалить
            </button>
          )}
          <button type="button" className="btn" onClick={onDone}>
            Отмена
          </button>
          <button type="submit" className="btn btn--primary" disabled={busy}>
            Сохранить
          </button>
        </div>
      )}
    </form>
  )
}
