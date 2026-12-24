/**
 * Напоминания «Авто» (Р-39): срок плана — в его день, у повтора раз в год
 * и реже ещё за две недели. Механика — ядра (`createReminders`, Я-51
 * «FamilyCore»), о каких планах и какими словами — `modules/plans/plans.ts`.
 *
 * Ежедневных тем нет: каждый день «Авто» звать не о чем. Поэтому без «Звонка»
 * напоминаний нет, а пробуждение браузера договаривает то, о чём звонок не сказал.
 */

import { db, sync } from './app/core.ts'
import { daysOfRing, plansToRemind, REMIND_TOPIC, remindDays, remindText } from './modules/plans/plans.ts'
import { zvonok } from './push.ts'
import { atTime, BELL_KEYS, type BellAlarm } from './shared/bell.ts'
import { toDateStr } from './shared/core/dates.ts'
import { createReminders } from './shared/notify.ts'

const PLANS_PATH = '/plans'

/** Планы и машины; удалённые машины — тоже: об их планах не напоминается. */
async function read() {
  const [plans, cars] = await Promise.all([db.getAll('plans'), db.getAll('cars', { includeDeleted: true })])
  return { plans, cars }
}

/** Назначенные звонки о сроках, которые ещё не звонили: прозвонившие ядро из плана убирает. */
async function waiting(): Promise<Date[]> {
  const plan = await db.settings.get<{ alarms: BellAlarm[] }>(BELL_KEYS.plan)
  return (plan?.alarms ?? []).filter(({ topic }) => topic === REMIND_TOPIC).map(({ at }) => new Date(at))
}

export const reminders = createReminders(
  db.settings,
  {
    topics: async () => [],
    idle: {
      title: 'Уведомления доходят',
      body: 'О сроке плана напомнит звонок в выбранный час, когда напоминания включены.',
      tag: 'idle',
      target: PLANS_PATH,
    },
  },
  {
    zvonok,
    db,
    time: '12:00',
    topics: [{ topic: REMIND_TOPIC, label: 'Срок плана' }],
    idle: {
      title: 'Планы: сейчас ничего срочного',
      body: 'План, о котором был звонок, уже сделан, удалён или перенесён.',
      target: PLANS_PATH,
    },
    important: {
      list: async (now, time) => {
        const { plans, cars } = await read()
        return remindDays(plans, cars, toDateStr(now)).map((day) => ({ topic: REMIND_TOPIC, at: atTime(day, time) }))
      },
      notice: async (topic, now) => {
        if (topic !== REMIND_TOPIC) return null
        const { plans, cars } = await read()
        const own = daysOfRing(await waiting(), now).flatMap((day) => plansToRemind(plans, cars, day))
        const text = remindText(own, cars, toDateStr(now))
        return text && { ...text, target: PLANS_PATH }
      },
    },
    // День срока могли поменять на другом устройстве: свежее — до показа.
    refresh: async () => sync?.syncNow(),
  },
)
