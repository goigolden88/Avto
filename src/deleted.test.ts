import { describe, expect, it } from 'vitest'
import { SYNCED_STORES, type StoreRecord } from './app/model.ts'
import { deletedRows } from './deleted.ts'
import { deletions } from './shared/core/deleted.ts'
import type { StoreData } from './shared/core/db.ts'

const plain = (text: string) => text.replace(/\s/g, ' ')

const EMPTY: StoreData<StoreRecord> = {
  cars: [],
  entries: [],
  points: [],
  routes: [],
  trips: [],
  parkings: [],
  parkingVisits: [],
  prefs: [],
  plans: [],
}

const titles = (data: Partial<StoreData<StoreRecord>>) =>
  deletions({ ...EMPTY, ...data }, { stores: SYNCED_STORES, rows: deletedRows, soft: ['entryId'], limit: 20 }).list.map((each) => ({
    records: each.records.map(({ title }) => plain(title)),
    along: each.along.map(({ title }) => plain(title)),
  }))

const early = { updatedAt: '2026-12-20T10:00:00.000Z', deleted: true }
const late = { updatedAt: '2026-12-21T10:00:00.000Z', deleted: true }

describe('подписи «Недавно удалённого»', () => {
  it('машина с заправкой — одно действие, сумма — в валюте настройки', () => {
    expect(
      titles({
        cars: [{ id: 'car-1', ...late, name: 'Солярис' }],
        entries: [{ id: 'e-1', ...late, carId: 'car-1', kind: 'fuel', date: '2026-12-01', amount: 2583.5 }],
        prefs: [{ id: 'prefs:main', updatedAt: early.updatedAt, currency: '€' }],
      }),
    ).toEqual([{ records: ['Машина: Солярис', 'Заправка, 2 583,50 €, 01.12.2026'], along: [] }])
  })

  it('поездка названа маршрутом и возвращается вместе с ним', () => {
    expect(
      titles({
        points: [
          { id: 'pt-1', updatedAt: early.updatedAt, name: 'Дом', city: 'Москва' },
          { id: 'pt-2', updatedAt: early.updatedAt, name: 'Работа', city: 'Москва' },
        ],
        routes: [{ id: 'r-1', ...late, fromId: 'pt-1', toId: 'pt-2', name: 'по МКАД' }],
        trips: [{ id: 't-1', ...early, routeId: 'r-1', date: '2026-12-02', start: '08:00', minutes: 40, source: 'manual' }],
      }),
    ).toEqual([
      { records: ['Маршрут: Дом → Работа · по МКАД'], along: [] },
      { records: ['Поездка: Дом → Работа · по МКАД, 02.12.2026'], along: ['Маршрут: Дом → Работа · по МКАД'] },
    ])
  })

  it('план живёт и без записи журнала: следом она не возвращается; валюта в списке не видна', () => {
    expect(
      titles({
        entries: [{ id: 'e-1', ...early, carId: 'car-1', kind: 'repair', date: '2026-12-01', amount: 100, what: 'колодки' }],
        plans: [{ id: 'p-1', ...late, carId: 'car-1', what: 'колодки', date: '2026-12-01', doneDate: '2026-12-01', entryId: 'e-1' }],
        prefs: [{ id: 'prefs:main', ...late, currency: '₽' }],
      }),
    ).toEqual([
      { records: ['План: колодки, 01.12.2026'], along: [] },
      { records: ['Ремонт: колодки, 100 ₽, 01.12.2026'], along: [] },
    ])
  })
})
