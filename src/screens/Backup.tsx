import { useEffect, useRef, useState } from 'react'
import { config } from '../app/config.ts'
import { db } from '../app/core.ts'
import { nowIso, today } from '../shared/core/dates.ts'
import { backupNote, backupSummary } from '../shared/ui/backup.ts'
import { canShareFiles, deliver, type Via } from '../shared/ui/deliver.ts'
import { Fold } from '../shared/ui/Fold.tsx'
import { useOnce } from '../shared/ui/once.ts'
import { useSyncStatus } from '../shared/ui/useSync.ts'

/** Когда с этого устройства в последний раз забирали копию. Настройка устройства, не данных. */
const LAST_EXPORT = 'lastExport'

function describe(error: unknown): string {
  return error instanceof Error ? error.message : 'Неизвестная ошибка'
}

/**
 * «Настройки» → «Копия данных»: всё в файл и обратно. Механика — ядра
 * (`exportAll`, `parseSnapshot`, `importAll`), устройство — «Злотых» и
 * «Трапезы». Единственная копия у того, кто не заводил синхронизацию,
 * и запасная — у остальных.
 *
 * Токена и настроек устройства в файле нет: `exportAll` берёт только
 * синхронизируемые хранилища. В демо раздел работает с базой демо.
 */
export function BackupSettings({ onChanged }: { onChanged: () => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null)
  const sync = useSyncStatus()
  const { busy, once } = useOnce()
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  // undefined — ещё не прочитано: «копии нет» красным не мигает.
  const [lastSaved, setLastSaved] = useState<string | null | undefined>(undefined)
  const [sharable] = useState(canShareFiles)

  useEffect(() => {
    db.settings
      .get<string>(LAST_EXPORT)
      .then((value) => setLastSaved(value ?? null))
      .catch((failure) => setError(describe(failure)))
  }, [])

  /** Одно действие за раз; сбой — словами под кнопками. */
  function run(work: () => Promise<void>) {
    void once(async () => {
      setNote('')
      setError('')
      try {
        await work()
      } catch (failure) {
        setError(describe(failure))
      }
    })
  }

  function save(via: Via) {
    run(async () => {
      const text = JSON.stringify(await db.exportAll(), null, 2)
      // false — меню «Поделиться» закрыли: копии нет, отметки тоже.
      if (!(await deliver(via, `${config.dbName}-${today()}.json`, text, 'application/json'))) return
      // Дошёл ли файл до диска, браузер не сообщает: отметка значит «копию
      // забирали», а не «копия точно есть».
      const at = nowIso()
      await db.settings.set(LAST_EXPORT, at)
      setLastSaved(at)
      setNote(via === 'share' ? 'Копия отправлена' : 'Файл сохранён')
    })
  }

  function restore(file: File) {
    run(async () => {
      // Разбор — до записи: негодный файл отвергается целиком, база не тронута.
      const applied = await db.importAll(db.parseSnapshot(await file.text()))
      await onChanged()
      setNote(
        applied === 0
          ? 'Ничего не изменилось: в файле нет записей новее здешних'
          : `Загружено записей: ${applied}`,
      )
    })
  }

  const summary = lastSaved === undefined ? undefined : backupSummary(lastSaved, sync, today())
  const state = lastSaved === undefined ? undefined : backupNote(lastSaved, sync, today())

  return (
    <Fold
      id="settings:backup"
      title="Копия данных"
      summary={summary && (summary.tone === 'error' ? <span className="error">{summary.text}</span> : summary.text)}
      folded
    >
      {state && <p className={state.tone}>{state.text}</p>}

      <div className="row row--wrap">
        <button type="button" className="btn" disabled={busy} onClick={() => save('file')}>
          Сохранить копию
        </button>
        {/* На телефоне файл уходит сразу в мессенджер или на диск. Не умеет браузер — кнопки нет. */}
        {sharable && (
          <button type="button" className="btn" disabled={busy} onClick={() => save('share')}>
            Поделиться
          </button>
        )}
        <button type="button" className="btn" disabled={busy} onClick={() => input.current?.click()}>
          Восстановить из копии
        </button>
      </div>

      {/* .txt — копия, отправленная через «Поделиться». */}
      <input
        ref={input}
        name="backup-file"
        type="file"
        accept=".json,.txt,application/json,text/plain"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) restore(file)
          // Без сброса второй выбор того же файла не даёт события.
          event.target.value = ''
        }}
      />

      {note && <p className="muted">{note}</p>}
      {error && <p className="error">{error}</p>}

      <p className="muted">
        Восстановление не стирает то, что уже есть: записи сливаются по времени правки, побеждает поздняя.{' '}
        <strong>Удалённое в приложении копия не вернёт</strong> — она спасает от потери браузера и устройства.
      </p>
    </Fold>
  )
}
