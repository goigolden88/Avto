/**
 * Видна ли вкладка «Маршруты» (Р-38): пока маршрутов и мест нет, она спрятана,
 * а вход — из «Настроек». Решают записи, своего переключателя нет.
 *
 * Чистые функции, без React и без базы.
 */

import type { StoreRecord, SyncedStore } from '../../app/model.ts'
import type { Timer } from './timer.ts'

/** Хранилища, запись в которых держит вкладку. Отметка без места — тоже запись. */
export const ROUTES_STORES = ['points', 'routes', 'trips', 'parkings', 'parkingVisits'] as const satisfies readonly SyncedStore[]

export type RoutesStore = (typeof ROUTES_STORES)[number]

/** Записи хранилищ вкладки; удалённые среди них не считаются. */
export type RoutesRecords = { [S in RoutesStore]: readonly StoreRecord[S][] }

/** Пользуются ли маршрутами: ещё не прочитано, пусто, что-то есть, база не открылась. */
export type RoutesUse = 'unknown' | 'empty' | 'used' | 'failed'

/** Есть ли хоть одна живая запись любого из этих видов. */
export function hasRoutesRecords(records: RoutesRecords): boolean {
  return ROUTES_STORES.some((store) => records[store].some((record) => !record.deleted))
}

/** Записи есть или идёт замер этого устройства — маршрутами пользуются. */
export function routesUse(hasRecords: boolean, timer: Timer | null): 'empty' | 'used' {
  return hasRecords || timer !== null ? 'used' : 'empty'
}

/** Адрес «Маршрутов» — и вкладки, и экранов внутри неё. */
export const ROUTES_PATH = '/routes'

/**
 * Видна ли вкладка на экране с этим адресом. На самих «Маршрутах» и «Местах»
 * она есть и у пустых: удалили последнее — вкладка пропадает после ухода,
 * а не под пальцем. База не открылась — видна: прятать не по чему.
 */
export function routesTabShown(use: RoutesUse, path: string): boolean {
  if (use === 'used' || use === 'failed') return true
  return path === ROUTES_PATH || path.startsWith(`${ROUTES_PATH}/`)
}
