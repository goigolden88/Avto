import { useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { config } from '../app/config.ts'
import { db, importing } from '../app/core.ts'
import {
  RECORD_STORES,
  SCHEMA_VERSION,
  SYNCED_STORES,
  type Prefs,
  type StoreRecord,
  type SyncedStore,
} from '../app/model.ts'
import { CHANGES } from '../changes.ts'
import { deletedRows } from '../deleted.ts'
import { defaultCarId, sortCars } from '../modules/log/cars.ts'
import { IMPORT_SPECS, planLogImport } from '../modules/log/import.ts'
import { REMIND_EARLY_TEXT, STATE_LABELS } from '../modules/plans/plans.ts'
import { CURRENCY_HINTS, CURRENCY_MAX, DEFAULT_CURRENCY, PREFS_ID, readCurrency, withCurrency } from '../modules/prefs/prefs.ts'
import { ROUTES_PATH } from '../modules/routes/tab.ts'
import { reminders } from '../notify.ts'
import { formatDate, nowIso } from '../shared/core/dates.ts'
import { ImportRecords } from '../shared/screens/ImportRecords.tsx'
import { RecentlyDeleted } from '../shared/screens/RecentlyDeleted.tsx'
import { DemoSettings } from '../shared/ui/Demo.tsx'
import { Fold } from '../shared/ui/Fold.tsx'
import { InstallNote } from '../shared/ui/Install.tsx'
import { askToLeave, differs } from '../shared/ui/leave.ts'
import { NearbySetting } from '../shared/ui/Nearby.tsx'
import { ReminderSettings } from '../shared/ui/ReminderSettings.tsx'
import { ReportBug } from '../shared/ui/Report.tsx'
import { SyncSettings } from '../shared/ui/SyncSettings.tsx'
import { useUnsaved } from '../shared/ui/useUnsaved.ts'
import { isEmptyBase } from '../shared/screens/firstRun.ts'
import { ChangeList } from '../shared/screens/WhatsNew.tsx'
import { BackupSettings } from './Backup.tsx'
import { CarsSettings } from './Cars.tsx'
import { useLog, useMainCar } from './useLog.ts'

const LABELS: Record<SyncedStore, string> = {
  cars: 'Машины',
  entries: 'Записи журнала',
  points: 'Точки маршрутов',
  routes: 'Маршруты',
  trips: 'Поездки',
  parkings: 'Места',
  parkingVisits: 'Отметки мест',
  prefs: 'Общие настройки',
  plans: 'Планы',
}

/** О чём напоминания (Р-39) — видно и до включения. */
const REMIND_ABOUT =
  `Уведомление в день срока плана — ОСАГО, ТО, ремонт; у плана, который повторяется раз в год и реже, — ещё и за ${REMIND_EARLY_TEXT}. ` +
  'Каждый день не зовёт: нет планов со сроком — нет и уведомлений.'

type Row = { store: SyncedStore; live: number; total: number }

type State = { status: 'loading' } | { status: 'ready'; rows: Row[] } | { status: 'failed'; message: string }

function describe(error: unknown): string {
  return error instanceof Error ? error.message : 'Неизвестная ошибка'
}

/**
 * Настройки разделами, свёрнутыми: в них заходят за чем-то одним, и экран
 * читается как оглавление. Устройство — «Трапезы» и «Злотых».
 *
 * Разделов десять: «Синхронизация» — первой, за ней «Напоминания» (Р-39),
 * «Рядом» (Р-43; в демо его нет), «Копия данных», «Машины» (Р-04), «Валюта» (Р-17), «Импорт записей» (Р-10),
 * «Недавно удалённое» (Я-54 «FamilyCore»), «Демо-данные» (Я-44, Я-45
 * «FamilyCore») и «О приложении». Пока вкладка «Маршруты» спрятана
 * (`routesHidden`), после импорта — ещё «Маршруты и места» (Р-38).
 *
 * `?block=cars` — пришли с «Главной» завести машину: «Машины» раскрываются.
 */
export function Settings({ routesHidden }: { routesHidden: boolean }) {
  const [state, setState] = useState<State>({ status: 'loading' })
  const [params] = useSearchParams()

  const load = useCallback(async () => {
    try {
      await db.ready()
      const rows: Row[] = []
      for (const store of SYNCED_STORES) {
        rows.push({ store, live: await db.count(store), total: await db.count(store, { includeDeleted: true }) })
      }
      setState({ status: 'ready', rows })
    } catch (error) {
      setState({ status: 'failed', message: describe(error) })
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <>
      <header className="screen-head">
        <h1>Настройки</h1>
      </header>

      <SyncSettings onChanged={load} />

      <ReminderSettings reminders={reminders} about={REMIND_ABOUT} />

      {/* В демо соседей нет — нечего и выключать. */}
      {!db.demo && (
        <Fold id="settings:nearby" title="Рядом" folded>
          <NearbySetting />
          <p className="muted">
            Показ — только на этом устройстве. Соседи видят от «Авто» один повод — «штрафы не оплачены», а нет таких —
            «планы машин: {STATE_LABELS.due}» — и сколько их, без сумм, машин и названий.
          </p>
        </Fold>
      )}

      <BackupSettings onChanged={load} />

      <CarsSettings reveal={params.get('block') === 'cars'} />

      <CurrencySettings />

      <ImportSettings onChanged={load} />

      {routesHidden && <RoutesSettings />}

      {/* План живёт и без записи журнала: по `entryId` удалённое следом не возвращается. */}
      <RecentlyDeleted rows={deletedRows} soft={['entryId']} />

      <DemoSettings />

      <About state={state} />
    </>
  )
}

// ─── Валюта (Р-17) ─────────────────────────────────────────────────────────

/**
 * Валюта — свободная строка с подсказками. Не настройка устройства, а
 * синхронизируемая запись `prefs:main`: её видит второе устройство.
 * Сохраняется кнопкой подсказки сразу, а набранная руками — по «Сохранить»
 * или уходу из поля.
 */
function CurrencySettings() {
  // null — запись ещё читается: поле не мигает умолчанием.
  const [records, setRecords] = useState<Prefs[] | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    const load = () =>
      void db
        .getAll('prefs')
        .then((list) => {
          if (!alive) return
          setRecords(list)
          setDraft(readCurrency(list))
        })
        .catch((failure) => alive && setError(describe(failure)))
    load()
    // Правка с другого устройства приходит синхронизацией — поле за ней.
    const off = db.onChange((event) => {
      if (event.store === 'prefs') load()
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  const currency = records === null ? null : readCurrency(records)
  // «Назад» телефона с поля не уводит: уведёт окно вопроса, валюта запишется, и переход
  // пройдёт сам. Пустое поле не пишется — терять в нём нечего.
  useUnsaved(currency !== null && draft.trim() !== '' && differs(currency, draft))

  async function save(input: string) {
    if (records === null) return
    const next = withCurrency(records, input, nowIso())
    if (next === null) {
      // Пустое или слишком длинное — вернуть то, что стоит.
      if (currency !== null) setDraft(currency)
      return
    }
    setError('')
    try {
      // Одно поле — поверх свежей записи (Р-49); записи ещё нет — первая правка её заводит.
      const { currency: chosen } = next
      const written = await db.update('prefs', PREFS_ID, (fresh) => ({ ...fresh, currency: chosen }))
      if (written === null) await db.put('prefs', next)
    } catch (failure) {
      setError(describe(failure))
    }
  }

  return (
    <Fold id="settings:currency" title="Валюта" summary={currency ?? undefined} folded>
      {currency !== null && (
        <>
          <p className="muted">
            В ней пишутся суммы журнала и цена километра. Общая для всех устройств; по умолчанию —{' '}
            {DEFAULT_CURRENCY}. Суммы при смене не пересчитываются — меняется только подпись.
          </p>
          <div className="row row--wrap" role="group" aria-label="Подсказки валюты">
            {CURRENCY_HINTS.map((hint) => (
              <button
                key={hint}
                type="button"
                className={hint === currency ? 'btn btn--primary' : 'btn'}
                aria-pressed={hint === currency}
                onClick={() => {
                  setDraft(hint)
                  void save(hint)
                }}
              >
                {hint}
              </button>
            ))}
          </div>
          <div className="row row--wrap">
            <label className="field">
              <span>Своя</span>
              <input
                name="currency"
                value={draft}
                maxLength={CURRENCY_MAX}
                autoComplete="off"
                onChange={(event) => setDraft(event.target.value)}
                onBlur={() => void save(draft)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void save(draft)
                }}
              />
            </label>
            <button type="button" className="btn" disabled={draft.trim() === currency} onClick={() => void save(draft)}>
              Сохранить
            </button>
          </div>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </Fold>
  )
}

// ─── Импорт записей (Р-10) ─────────────────────────────────────────────────

/**
 * Excel владельца через ИИ: промпт, ответ, сводка, запись по кнопке —
 * `ImportRecords` ядра. Своё — выбор машины: в формате её нет, все записи
 * файла идут к выбранной. По умолчанию — главная этого устройства, иначе
 * машина последней записи (Р-21); архивная выбирается тоже — история
 * проданной машины.
 *
 * Смена машины сбрасывает разобранное: сводка не должна обещать записи
 * одной машине, а записать другой. Набрано ли там что-то, знает только экран
 * ядра, поэтому спрашивает `askToLeave` — и о соседней форме тоже (Р-47).
 *
 * Сама машина не меняется (Р-48): с какой блок впервые развернули, та и
 * остаётся до ухода с экрана — главная сменилась, машину убрали в архив или
 * приехала запись другой, а вставленное на месте. Помнится здесь, а не
 * внутри блока: свёрнутое содержимое ядро убирает с экрана.
 */
function ImportSettings({ onChanged }: { onChanged: () => Promise<void> }) {
  const [held, setHeld] = useState<string | null>(null)

  return (
    <Fold id="settings:import" title="Импорт записей" folded>
      <ImportBlock held={held} onCar={setHeld} onChanged={onChanged} />
    </Fold>
  )
}

/** Содержимое блока: появляется, когда его развернули, — и первую машину называет тогда же. */
function ImportBlock({
  held,
  onCar,
  onChanged,
}: {
  held: string | null
  onCar: (id: string) => void
  onChanged: () => Promise<void>
}) {
  const { data, error } = useLog()
  const main = useMainCar()

  const cars = data ? sortCars(data.cars) : []
  const fallback = data && main.known ? (defaultCarId(data.cars, data.entries, main.mainId) ?? cars[0]?.id ?? null) : null
  // Машину удалили — снова по умолчанию.
  const carId = held !== null && cars.some((car) => car.id === held) ? held : fallback

  useEffect(() => {
    if (carId !== null && carId !== held) onCar(carId)
  }, [carId, held, onCar])

  return (
    <>
      {error && <p className="error">База не открылась: {error}</p>}
      {data && cars.length === 0 && (
        <p className="muted">Сначала заведите машину в «Машинах» выше: записи файла ложатся к ней.</p>
      )}
      {cars.length > 0 && carId !== null && (
        <ImportRecords<StoreRecord>
          key={carId}
          planImport={(text, base, context) => planLogImport(importing.readImportFile(text), base, context, carId)}
          importPrompt={(day) => importing.buildPrompt(IMPORT_SPECS, day)}
          intro={
            <>
              <p className="muted">
                Заправки, мойки, ремонты и штрафы из своей таблицы — через ИИ. Загружайте на одном устройстве:
                остальные получат записи синхронизацией.
              </p>
              <label className="field">
                <span>К какой машине отнести записи файла</span>
                <select
                  name="import-car"
                  value={carId}
                  onChange={(event) => {
                    const next = event.target.value
                    askToLeave(() => onCar(next))
                  }}
                >
                  {cars.map((car) => (
                    <option key={car.id} value={car.id}>
                      {car.archived ? `${car.name} · в архиве` : car.name}
                    </option>
                  ))}
                </select>
              </label>
            </>
          }
          onChanged={onChanged}
        />
      )}
    </>
  )
}

// ─── Маршруты и места (Р-38) ───────────────────────────────────────────────

/** Вход в «Маршруты», пока вкладки нет. Заведут первую запись — раздел пропадёт, вкладка останется. */
function RoutesSettings() {
  return (
    <Fold id="settings:routes" title="Маршруты и места" folded>
      <p className="muted">
        Какой дорогой ехать быстрее и где проще встать — по вашим поездкам и отметкам; заведёте первую точку или место —
        «Маршруты» останутся вкладкой внизу.
      </p>
      <div className="row">
        <Link className="btn" to={ROUTES_PATH}>
          Открыть «Маршруты»
        </Link>
      </div>
    </Fold>
  )
}

// ─── О приложении ──────────────────────────────────────────────────────────

/**
 * Версия, сборка и что лежит в базе. Сюда смотрят, когда что-то не так,
 * и когда проверяют, доехало ли обновление.
 */
function About({ state }: { state: State }) {
  const last = CHANGES.at(-1)

  // Дата сборки — в итоге у заголовка: по ней проверяют, доехало ли
  // обновление, и разворачивать ради этого раздел незачем.
  const built = new Date(__BUILD_TIME__)
  const short = built.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

  return (
    <Fold id="settings:about" title="О приложении" summary={`сборка ${short}`} folded>
      <p className="muted">
        {config.name}: {config.about.data}. Всё хранится на этом устройстве и работает без сети.
      </p>

      <Fold id="settings:about:stores" title="Что где лежит" summary={`схема ${SCHEMA_VERSION}`} sub folded>
        {state.status === 'loading' && <p className="muted">Открываю базу…</p>}
        {state.status === 'failed' && <p className="error">База не открылась: {state.message}</p>}
        {state.status === 'ready' && (
          <table className="stats">
            <tbody>
              {state.rows.map((row) => (
                <tr key={row.store}>
                  <td>{LABELS[row.store]}</td>
                  <td className="num">{row.live}</td>
                  <td className="num muted">{row.total > row.live ? `+${row.total - row.live} удал.` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="muted">
          Версия схемы данных: {SCHEMA_VERSION}. Сборка: {built.toLocaleString('ru-RU')}.
        </p>
      </Fold>

      <Fold id="settings:about:install" title="Установка" sub folded>
        <InstallNote
          empty={
            state.status !== 'ready' ||
            isEmptyBase(Object.fromEntries(state.rows.map((row) => [row.store, row.live])), RECORD_STORES)
          }
        />
      </Fold>

      {/* Весь список изменений: блок на главном экране закрыли, а спросить
          «что тогда поменялось» можно и потом. */}
      <Fold id="settings:about:changes" title="Что нового" summary={last && formatDate(last.date)} sub folded>
        <ChangeList changes={CHANGES} />
      </Fold>

      <Fold id="settings:about:report" title="Сообщить об ошибке" sub folded>
        <ReportBug />
      </Fold>
    </Fold>
  )
}
