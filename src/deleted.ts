/** Подписи «Недавно удалённого» (Я-54 «FamilyCore») — по хранилищам. */

import type { DeletedRows } from './shared/core/deleted.ts'
import { formatDateLoose } from './shared/core/dates.ts'
import type { StoreRecord } from './app/model.ts'
import { KIND_LABELS } from './modules/log/entries.ts'
import { formatMoney } from './modules/log/numbers.ts'
import { readCurrency } from './modules/prefs/prefs.ts'
import { routeTitle } from './modules/routes/routes.ts'

/** В вопросе перед удалением: где искать, если удалили зря. */
export const UNDO_HINT = 'Вернуть можно: «Настройки» → «Недавно удалённое».'

/** Имена по id — и удалённых тоже: иначе у поездки не было бы маршрута. */
const names = (points: readonly { id: string; name: string }[]) => new Map(points.map((each) => [each.id, each.name]))

export const deletedRows: DeletedRows<StoreRecord> = {
  cars: (car) => `Машина: ${car.name}`,
  entries: (entry, data) =>
    `${KIND_LABELS[entry.kind]}${entry.what ? `: ${entry.what}` : ''}, ${formatMoney(entry.amount, readCurrency(data.prefs))}, ${formatDateLoose(entry.date)}`,
  points: (point) => `Точка: ${point.name}, ${point.city}`,
  routes: (route, data) => `Маршрут: ${routeTitle(route, names(data.points))}`,
  trips: (trip, data) => {
    const route = data.routes.find((each) => each.id === trip.routeId)
    return `Поездка: ${route ? routeTitle(route, names(data.points)) : 'маршрут удалён'}, ${formatDateLoose(trip.date)}`
  },
  parkings: (place) => `Место: ${place.where}, ${place.city}`,
  parkingVisits: (visit, data) =>
    `Отметка места: ${data.parkings.find((each) => each.id === visit.parkingId)?.where ?? 'место удалено'}, ${formatDateLoose(visit.date)}`,
  plans: (plan) => `План: ${plan.what}${plan.date ? `, ${formatDateLoose(plan.date)}` : ''}`,
  prefs: null,
}
