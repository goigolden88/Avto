import { useState } from 'react'
import { db } from '../app/core.ts'
import type { StoreRecord, SyncedStore } from '../app/model.ts'
import type { Edited, EditOptions } from '../shared/core/edited.ts'
import { differs } from '../shared/ui/leave.ts'
import { useUnsaved } from '../shared/ui/useUnsaved.ts'

/**
 * Форма записи — новой и правки: что ей помнить с открытия и чем писать (Р-49,
 * Я-68 «FamilyCore»). Правка пишет только изменённое поверх записи, какая лежит
 * в базе сейчас; новая — целиком. Заодно говорит ядру о несохранённом (Р-47).
 *
 * `base` — запись, с которой форму открыли, нет — новая; дальше форма собирает
 * запись из `opened`, а не из живой: иначе старое в полях сойдёт за правку.
 * `draft` — набранное сейчас. Ответ `result` показывает `EditedNote` ядра.
 */
export function useEdited<S extends SyncedStore, D>(store: S, base: StoreRecord[S] | undefined, draft: D) {
  const [opened, setOpened] = useState(base)
  const [start, setStart] = useState(draft)
  const [result, setResult] = useState<Edited<StoreRecord[S]> | null>(null)
  const dirty = differs(start, draft)
  useUnsaved(dirty)

  /** Записать. Вернёт записанное — форму пора закрыть; `null` — осталась: ей есть что сказать. */
  async function save(made: StoreRecord[S], options: EditOptions<StoreRecord[S]>): Promise<StoreRecord[S] | null> {
    if (!opened) return db.put(store, made)
    const saved = await db.putEdited(store, opened, made, options)
    if (saved.kind === 'saved') return saved.record
    if (saved.kind === 'over') {
      // Записано: дальше открытым считается прежнее с правками человека, без чужих.
      setOpened(saved.opened)
      setStart(draft)
    }
    setResult(saved)
    return null
  }

  return {
    opened,
    /** Черновик, каким он был при открытии, — для `untouched`. */
    start,
    result,
    save,
    /** Убрать ответ: он о прежнем «Сохранить». */
    forget: () => setResult(null),
    /** «Понятно» и «Оставить удалённой»: после ответа дописали — убрать только ответ. */
    close: (onDone: () => void) => (result?.kind === 'over' && dirty ? setResult(null) : onDone()),
  }
}
