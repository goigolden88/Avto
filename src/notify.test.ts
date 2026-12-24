import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from './app/core.ts'
import { reminders } from './notify.ts'
import { atTime, BELL_KEYS, type BellAlarm } from './shared/bell.ts'
import { addDays, nowIso, today } from './shared/core/dates.ts'

/** Сборка целиком — от записи плана до уведомления; правила — в `plans.test.ts`. */

const alarm = (day: string): BellAlarm => ({ id: `t1:${day}`, topic: 't1', kind: 'important', at: atTime(day, '00:00').getTime() })
const waits = (...days: string[]) => db.settings.set(BELL_KEYS.plan, { alarms: days.map(alarm), ok: true })
const put = (id: string, what: string, date: string, more = {}) => db.put('plans', { id, updatedAt: nowIso(), carId: 'car-1', what, date, ...more })

describe('звонок о сроке плана', () => {
  beforeEach(async () => {
    await db.put('cars', { id: 'car-1', updatedAt: nowIso(), name: 'Солярис' })
    await put('p-1', 'продлить ОСАГО', today())
    await put('p-2', 'ТО', addDays(today(), -1))
    await waits(today())
  })

  it('«Пора: …», тап ведёт на «Планы»; отзвонивший вчерашний срок не назван', async () => {
    const notice = await reminders.ring.notice('t1', alarm(today()))
    expect(notice?.title).toBe('Пора: продлить ОСАГО')
    expect((notice?.options?.data as { url: string }).url).toMatch(/#\/plans$/)
  })

  it('вчерашний звонок не пришёл — назван вместе с сегодняшним', async () => {
    await waits(addDays(today(), -1), today())
    const notice = await reminders.ring.notice('t1', alarm(today()))
    expect([notice?.title, notice?.options?.body]).toEqual(['Пора: 2 плана', 'ТО, продлить ОСАГО'])
  })

  it('сделали до звонка — повода нет, незнакомая тема молчит', async () => {
    await put('p-1', 'продлить ОСАГО', today(), { doneDate: today() })
    expect(await reminders.ring.notice('t1', alarm(today()))).toBeNull()
    expect(await reminders.ring.notice('t9', alarm(today()))).toBeNull()
  })
})
