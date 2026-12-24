/**
 * Service worker «Авто» — точка входа `injectManifest`. Кеш, работа без
 * сети, автообновление и тап по уведомлению — ядра (`shared/sw.ts`).
 * О чём напоминать — `notify.ts`; звонки сервера слушает клиент «Звонка» (Р-39).
 */

import { listen } from '../zvonok/client/worker.ts'
import { reminders } from './notify.ts'
import { zvonok } from './push.ts'
import { startWorker } from './shared/sw.ts'

startWorker({ remind: reminders.remind })
listen(zvonok, reminders.ring)
