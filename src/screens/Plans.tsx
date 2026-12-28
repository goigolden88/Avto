import { useState } from 'react'
import { Link } from 'react-router-dom'
import { db } from '../app/core.ts'
import type { Car, Entry, Plan } from '../app/model.ts'
import { UNDO_HINT } from '../deleted.ts'
import { activeCars, defaultCarId } from '../modules/log/cars.ts'
import type { EntryDraft } from '../modules/log/entries.ts'
import { mileagesOf } from '../modules/log/pace.ts'
import {
  aheadLineText,
  buildPlan,
  carLabel,
  checkLineText,
  completePlan,
  doneDayError,
  doneDraft,
  doneHint,
  doneText,
  dueCount,
  dueLineText,
  EMPTY_HINT,
  listPlans,
  newPlanDraft,
  odometerText,
  PLAN_TOGETHER,
  planCarOptions,
  planDates,
  planDraftOf,
  plansAhead,
  planState,
  plansToCheck,
  reopenPlan,
  reopenQuestion,
  STATE_LABELS,
  TERM_LABELS,
  TERMS,
  termText,
  type DoneBy,
  type PlanDraft,
} from '../modules/plans/plans.ts'
import { nowIso, today } from '../shared/core/dates.ts'
import { ulid } from '../shared/core/id.ts'
import type { FieldNames } from '../shared/ui/edited.ts'
import { EditedNote } from '../shared/ui/EditedNote.tsx'
import { Fold } from '../shared/ui/Fold.tsx'
import { askToLeave } from '../shared/ui/leave.ts'
import { notSaved, useOnce } from '../shared/ui/once.ts'
import { useToday } from '../shared/ui/useToday.ts'
import { EntryForm } from './EntryForm.tsx'
import { useEdited } from './useEdited.ts'
import { useLog, useMainCar, type LogData } from './useLog.ts'
import { usePlans } from './usePlans.ts'
import { useYearAsk } from './useYearAsk.tsx'

/**
 * Что открыто вместо списка: форма плана (`base` — план, каким его открыли; нет —
 * новый) или запись «Ремонт» по «Сделано». `nextId` — id следующего регулярного плана, один на открытое
 * «Сделано»: повтор после сбоя перепишет тот же, а не заведёт второй.
 */
type Mode =
  | { kind: 'plan'; draft: PlanDraft; base?: Plan }
  | { kind: 'done'; plan: Plan; nextId: string; draft: EntryDraft }
  | null

/**
 * Вкладка «Планы» (Р-28): ремонт и ТО по машине — со сроком, «с… по…»,
 * регулярные (Р-29) или без срока. Сверху — планы, у которых пришёл срок или
 * пробег, с пометкой «пора» или «просрочено»; дальше — по ближайшему из срока
 * и расчётной даты; внизу — без того и другого. У ориентира по пробегу —
 * пробег на сегодня и примерная дата по темпу езды, под ними основание (Р-36);
 * машина на паузе — ни даты, ни «пора» по пробегу (Р-50).
 *
 * «Сделано» открывает новую запись «Ремонт» с текстом и заметкой плана (вид
 * можно сменить), над ней — «Без траты» (Р-34): план закрывается датой, без
 * записи. Сохранено — план уходит в свёрнутый блок «Сделано» с датой, у
 * регулярного рядом заводится следующий; закрыто без сохранения — план как
 * был. Машина нового плана — как в журнале (Р-21).
 */
export function Plans() {
  const log = useLog()
  const main = useMainCar()
  const { plans, error } = usePlans()
  const [mode, setMode] = useState<Mode>(null)

  function open(next: Mode) {
    setMode(next)
    window.scrollTo(0, 0)
  }

  const failed = error || log.error
  let body = null
  if (log.data && main.known && plans) {
    if (mode?.kind === 'plan') {
      const { cars, entries } = log.data
      body = <PlanForm mode={mode} plans={plans} cars={cars} entries={entries} onChange={setMode} onDone={() => setMode(null)} />
    } else if (mode?.kind === 'done') {
      const { plan, nextId } = mode
      // План — из базы, а не с экрана: его могли поправить или уже сделать на другом устройстве.
      const complete = async (by: DoneBy) =>
        db.putMany('plans', completePlan((await db.get('plans', plan.id)) ?? plan, by, nextId, nowIso()))
      body = (
        <>
          <WithoutEntry onSave={(date) => complete({ date })} onDone={() => setMode(null)} />
          <p className="muted plans__done-note">{doneHint(plan)}</p>
          <EntryForm
            initial={mode.draft}
            cars={log.data.cars}
            entries={log.data.entries}
            currency={log.data.currency}
            onSaved={complete}
            onDone={() => setMode(null)}
          />
        </>
      )
    } else {
      body = <Overview log={log.data} mainId={main.mainId} plans={plans} open={open} />
    }
  }

  return (
    <>
      <header className="screen-head">
        <div className="screen-head__row">
          <h1>Планы</h1>
        </div>
      </header>

      {failed && <p className="error block">База не открылась: {failed}</p>}

      <div className="plans">{body}</div>
    </>
  )
}

/** Список: несделанные по сроку, сделанные — свёрнутым блоком. */
function Overview({
  log,
  mainId,
  plans,
  open,
}: {
  log: LogData
  mainId: string | null
  plans: readonly Plan[]
  open: (mode: Mode) => void
}) {
  const { cars, entries } = log
  const day = useToday()
  const active = activeCars(cars)
  const mileages = mileagesOf(entries, cars, day)
  const list = listPlans(plans, day, mileages)

  function add() {
    const carId = defaultCarId(cars, entries, mainId)
    if (carId !== null) open({ kind: 'plan', draft: newPlanDraft(carId) })
  }

  function done(plan: Plan) {
    const fuel = cars.find((car) => car.id === plan.carId)?.fuel
    open({ kind: 'done', plan, nextId: ulid(), draft: doneDraft(plan, fuel, today()) })
  }

  const edit = (plan: Plan) => open({ kind: 'plan', draft: planDraftOf(plan), base: plan })

  return (
    <>
      {active.length === 0 ? (
        <section className="block home-empty">
          <p>{cars.length === 0 ? 'Сначала заведите машину.' : 'Все машины в архиве — верните машину или заведите новую.'}</p>
          <p className="muted">С машиной можно вести планы: ремонт и ТО, со сроком и без.</p>
          <div className="row">
            <Link className="btn btn--primary" to="/settings?block=cars">
              {cars.length === 0 ? 'Завести машину' : 'К машинам'}
            </Link>
          </div>
        </section>
      ) : list.open.length === 0 && list.done.length === 0 ? (
        <section className="block home-empty">
          <p>Планов пока нет.</p>
          <p className="muted">{EMPTY_HINT}</p>
          <div className="row">
            <button type="button" className="btn btn--primary" onClick={add}>
              Добавить план
            </button>
          </div>
        </section>
      ) : (
        <div className="row plans__add">
          <button type="button" className="btn btn--primary" onClick={add}>
            Добавить план
          </button>
        </div>
      )}

      {list.open.length > 0 && (
        <section className="block">
          <ul className="plain entries">
            {list.open.map((plan) => {
              const state = STATE_LABELS[planState(plan, day, mileages)]
              const odometer = odometerText(plan, mileages.get(plan.carId), day)
              const carFound = cars.some((car) => car.id === plan.carId && !car.deleted)
              return (
                <li key={plan.id} className="plan">
                  <button type="button" className="car plan__open" onClick={() => edit(plan)}>
                    <span className="entry__top plan__top">
                      <span className="car__name">{plan.what}</span>
                      {state && <span className="plan__state">{state}</span>}
                    </span>
                    <span className="muted">
                      {carLabel(plan.carId, cars)} · {termText(plan, day)}
                    </span>
                    {odometer.text && <span className="plan__odometer">{odometer.text}</span>}
                    {odometer.note && <span className="muted">{odometer.note}</span>}
                    {plan.note && <span className="muted">{plan.note}</span>}
                  </button>
                  {/* Машины нет — запись «Ремонт» некуда записать. */}
                  {carFound && (
                    <button type="button" className="btn" onClick={() => done(plan)}>
                      Сделано
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {list.done.length > 0 && (
        <Fold id="plans:done" title="Сделано" summary={String(list.done.length)} folded>
          <ul className="plain entries">
            {list.done.map((plan) => (
              <li key={plan.id}>
                <button type="button" className="car" onClick={() => edit(plan)}>
                  <span className="car__name">{plan.what}</span>
                  <span className="muted">
                    {carLabel(plan.carId, cars)} · {doneText(plan)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Fold>
      )}
    </>
  )
}

/**
 * «Без траты» (Р-34) — над формой записи: сделал сам или по гарантии, суммы
 * нет. План закрывается днём из поля, записи в журнале не появляется. Запись
 * под ним уже набрана — сначала вопрос (Р-47): она закроется заодно.
 */
function WithoutEntry({ onSave, onDone }: { onSave: (date: string) => Promise<unknown>; onDone: () => void }) {
  const [date, setDate] = useState(today)
  const [error, setError] = useState('')
  const { busy, once } = useOnce()
  const year = useYearAsk(doneDayError(date, today()) ? [] : [{ value: date, use: 'past' }])

  function save() {
    const wrong = doneDayError(date, today())
    setError(wrong)
    if (wrong || !year.passes()) return
    // Другой формы, кроме записи, на экране нет: не набрана она — вопроса не будет.
    askToLeave(() => void write())
  }

  async function write() {
    try {
      await once(async () => {
        await onSave(date)
        onDone()
      })
    } catch (failure) {
      setError(notSaved(failure))
    }
  }

  return (
    <form
      className="form plans__free"
      onSubmit={(event) => {
        event.preventDefault()
        save()
      }}
    >
      <label className="field">
        <span>Сделано</span>
        <input type="date" name="done-date" value={date} onChange={(event) => setDate(event.target.value)} />
      </label>
      {error && <p className="error">{error}</p>}
      {year.question}
      <div className="form__actions row--wrap">
        <button type="submit" className="btn" disabled={busy}>
          Без траты
        </button>
      </div>
    </form>
  )
}

/**
 * Планы на «Главной»: у скольких пришёл срок или пробег, под этим — у каких
 * проверить одометр (Р-42) и «Что впереди» (Р-36). Нет ничего из трёх — нет и
 * блока; журнал или планы ещё не прочитаны — тоже: он появляется сразу
 * целиком. Нажимается весь.
 */
export function PlansLine({ log }: { log: LogData | null }) {
  const { plans } = usePlans()
  const day = useToday()
  if (!plans || !log) return null
  const mileages = mileagesOf(log.entries, log.cars, day)
  const count = dueCount(plans, day, mileages)
  const check = checkLineText(plansToCheck(plans, log.cars, day, mileages))
  const ahead = aheadLineText(plansAhead(plans, log.cars, day, mileages), day, mileages)
  if (count === 0 && !check && !ahead) return null
  return (
    <Link className="block panel timer-line plans-line" to="/plans">
      <span className="plans-line__text">
        {count > 0 && <span>{dueLineText(count)}</span>}
        {check && <span>{check}</span>}
        {ahead && <span>{ahead}</span>}
      </span>
      <span className="link-btn">На «Планы»</span>
    </Link>
  )
}

/** Ошибки формы — после первого «Сохранить»: на пустой форме кричать незачем. */
function Errors({ list }: { list: readonly string[] }) {
  return list.map((each) => (
    <p key={each} className="error">
      {each}
    </p>
  ))
}

/** Имена полей в ответе формы — слова её подписей; дата, «по» и повтор — всё это срок. */
const PLAN_NAMES: FieldNames<Plan> = {
  carId: 'машина',
  what: 'что сделать',
  date: 'срок',
  until: 'срок',
  everyMonths: 'срок',
  odometer: 'ориентир по пробегу',
  note: 'заметка',
}

/**
 * Форма плана — нового и правки: машина, что сделать, срок одной из четырёх
 * кнопок, ориентир по пробегу и заметка. Срок с датой без неё — подставлено
 * сегодня. Удаление — после вопроса; у сделанного — и «Вернуть в планы»
 * (Р-34), тоже после вопроса. Правка пишет только изменённое — поверх свежего
 * плана (Р-49): сделанный тем временем в другом окне остаётся сделанным.
 */
function PlanForm({
  mode,
  plans,
  cars,
  entries,
  onChange,
  onDone,
}: {
  mode: { kind: 'plan'; draft: PlanDraft; base?: Plan }
  plans: readonly Plan[]
  cars: readonly Car[]
  /** Журнал — для вопроса «Вернуть в планы»: есть ли ещё запись, которой сделано. */
  entries: readonly Entry[]
  onChange: (mode: Mode) => void
  onDone: () => void
}) {
  const [tried, setTried] = useState(false)
  const [asking, setAsking] = useState<'delete' | 'reopen' | null>(null)
  const [error, setError] = useState('')
  const { busy, once } = useOnce()
  const [newId] = useState(ulid)
  const { draft } = mode
  const edit = useEdited('plans', mode.base, draft)
  const build = (from: PlanDraft) => buildPlan(from, edit.opened, newId, nowIso())
  const result = build(draft)
  const year = useYearAsk(result.ok ? planDates(draft, edit.opened) : [])
  // Удаляют и возвращают живой план, а не открытый: удалённому в другом окне кнопки ни к чему.
  const live = plans.find((plan) => plan.id === mode.base?.id && !plan.deleted)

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

  function save(revive = false) {
    setTried(true)
    edit.forget()
    if (!result.ok || !year.passes()) return
    const clean = build(edit.start)
    void run(() =>
      edit.save(result.plan, { untouched: clean.ok ? clean.plan : undefined, together: PLAN_TOGETHER, revive }),
    )
  }

  // Планы — из базы, а не с экрана: вернуть или поправить их могли и на другом устройстве.
  const reopen = async (id: string) => {
    const all = await db.getAll('plans')
    return db.putMany('plans', reopenPlan(all.find((plan) => plan.id === id), all, nowIso()))
  }

  const set = (next: Partial<PlanDraft>) => onChange({ ...mode, draft: { ...draft, ...next } })
  const field = (key: keyof PlanDraft) => (event: { target: { value: string } }) => set({ [key]: event.target.value })

  return (
    <form
      className="form entry-form"
      onSubmit={(event) => {
        event.preventDefault()
        save()
      }}
    >
      <h2 className="entry-form__title">{mode.base ?'План' : 'Новый план'}</h2>

      <label className="field">
        <span>Машина</span>
        <select name="plan-car" value={draft.carId} onChange={field('carId')}>
          {planCarOptions(cars, draft.carId).map((option) => (
            <option key={option.id} value={option.id}>
              {option.name}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        <span>Что сделать</span>
        <input name="plan-what" value={draft.what} autoComplete="off" placeholder="заменить ремень ГРМ" onChange={field('what')} />
      </label>

      <div className="field">
        <span>Срок</span>
        <div className="row row--wrap" role="group" aria-label="Срок">
          {TERMS.map((term) => (
            <button
              key={term}
              type="button"
              className={term === draft.term ? 'btn btn--primary' : 'btn'}
              aria-pressed={term === draft.term}
              onClick={() => set({ term, date: term !== 'none' && draft.date === '' ? today() : draft.date })}
            >
              {TERM_LABELS[term]}
            </button>
          ))}
        </div>
      </div>

      {draft.term === 'date' && (
        <label className="field">
          <span>Дата</span>
          <input type="date" name="plan-date" value={draft.date} onChange={field('date')} />
        </label>
      )}
      {draft.term === 'range' && (
        <>
          <label className="field">
            <span>С</span>
            <input type="date" name="plan-date" value={draft.date} onChange={field('date')} />
          </label>
          <label className="field">
            <span>По</span>
            <input type="date" name="plan-until" value={draft.until} onChange={field('until')} />
          </label>
        </>
      )}
      {draft.term === 'every' && (
        <>
          <label className="field">
            <span>Первый срок</span>
            <input type="date" name="plan-date" value={draft.date} onChange={field('date')} />
          </label>
          <label className="field">
            <span>Каждые, мес.</span>
            <input name="plan-every" value={draft.every} inputMode="numeric" autoComplete="off" placeholder="6" onChange={field('every')} />
          </label>
        </>
      )}

      <label className="field">
        <span>Ориентир по пробегу, км — по желанию</span>
        <input
          name="plan-odometer"
          value={draft.odometer}
          inputMode="numeric"
          autoComplete="off"
          placeholder="120 000"
          onChange={field('odometer')}
        />
      </label>

      <label className="field">
        <span>Заметка — по желанию</span>
        <textarea name="plan-note" rows={2} value={draft.note} placeholder="совет мастера" onChange={field('note')} />
      </label>

      {tried && !result.ok && <Errors list={result.errors} />}
      {error && <p className="error">{error}</p>}
      <EditedNote
        result={edit.result}
        names={PLAN_NAMES}
        // Удалили и машину — возвращать план не к чему.
        onRevive={cars.some((car) => car.id === draft.carId && !car.deleted) ? () => save(true) : undefined}
        onClose={() => edit.close(onDone)}
      />
      {asking === null && year.question}

      {asking === 'reopen' && live?.doneDate !== undefined ? (
        <div className="panel confirm">
          {reopenQuestion(live, plans, entries).map((each) => (
            <p key={each}>{each}</p>
          ))}
          <div className="row row--wrap">
            {/* Возврат пишет план из базы: правка этой формы в него не попадёт — о ней вопрос. */}
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy}
              onClick={() => askToLeave(() => void run(() => reopen(live.id)))}
            >
              Вернуть в планы
            </button>
            <button type="button" className="btn" onClick={() => setAsking(null)}>
              Отмена
            </button>
          </div>
        </div>
      ) : asking === 'delete' && live ? (
        <div className="panel confirm">
          <p>Удалить план «{live.what}»? {UNDO_HINT}</p>
          <div className="row">
            <button
              type="button"
              className="btn btn--danger"
              disabled={busy}
              onClick={() => void run(() => db.remove('plans', live.id))}
            >
              Удалить
            </button>
            <button type="button" className="btn" onClick={() => setAsking(null)}>
              Отмена
            </button>
          </div>
        </div>
      ) : (
        <div className="form__actions row--wrap">
          {live && (
            <button type="button" className="btn btn--danger" onClick={() => setAsking('delete')}>
              Удалить
            </button>
          )}
          {live?.doneDate !== undefined && (
            <button type="button" className="btn" onClick={() => setAsking('reopen')}>
              Вернуть в планы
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
