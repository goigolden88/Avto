import { describe, expect, it } from 'vitest'
import { hasRoutesRecords, ROUTES_STORES, routesTabShown, routesUse, type RoutesRecords } from './tab.ts'
import type { Timer } from './timer.ts'

const base = { id: '1', updatedAt: '2026-12-24T10:00:00.000Z' }

const NONE: RoutesRecords = { points: [], routes: [], trips: [], parkings: [], parkingVisits: [] }

/** По одной записи каждого вида. Отметка — без своего места. */
const ONE: RoutesRecords = {
  points: [{ ...base, name: 'Дом', city: 'Москва' }],
  routes: [{ ...base, fromId: 'P1', toId: 'P2', name: 'по МКАД' }],
  trips: [{ ...base, routeId: 'R1', date: '2026-12-24', start: '08:00', minutes: 30, source: 'manual' }],
  parkings: [{ ...base, city: 'Москва', where: 'двор' }],
  parkingVisits: [{ ...base, parkingId: 'нет такого', date: '2026-12-24', time: '08:00', result: 'easy' }],
}

/** Видна ли вкладка на экране: по записям, замеру и адресу. */
const shown = (records: RoutesRecords, timer: Timer | null, path: string) =>
  routesTabShown(routesUse(hasRoutesRecords(records), timer), path)

const onHome = (records: RoutesRecords, timer: Timer | null = null) => shown(records, timer, '/')

describe('вкладка «Маршруты»', () => {
  it('ничего нет — спрятана на любом чужом экране', () => {
    for (const path of ['/', '/plans', '/settings', '/help', '/routesx']) {
      expect(shown(NONE, null, path)).toBe(false)
    }
  })

  it.each(ROUTES_STORES)('одна живая запись в %s — видна', (store) => {
    expect(onHome({ ...NONE, [store]: ONE[store] })).toBe(true)
  })

  it('только удалённые — спрятана, живая рядом с удалённой — видна', () => {
    const dead: RoutesRecords = {
      points: ONE.points.map((each) => ({ ...each, deleted: true })),
      routes: ONE.routes.map((each) => ({ ...each, deleted: true })),
      trips: ONE.trips.map((each) => ({ ...each, deleted: true })),
      parkings: ONE.parkings.map((each) => ({ ...each, deleted: true })),
      parkingVisits: ONE.parkingVisits.map((each) => ({ ...each, deleted: true })),
    }
    expect(onHome(dead)).toBe(false)
    expect(onHome({ ...dead, points: [...dead.points, ...ONE.points] })).toBe(true)
  })

  it('идёт замер — видна, даже если записей нет', () => {
    expect(onHome(NONE, { routeId: 'R1', startedAt: 1 })).toBe(true)
  })

  it('открыты «Маршруты» или «Места» — видна и пустая', () => {
    expect(shown(NONE, null, '/routes')).toBe(true)
    expect(shown(NONE, null, '/routes/parkings')).toBe(true)
  })

  it('база не открылась — видна', () => {
    expect(routesTabShown('failed', '/')).toBe(true)
  })
})
