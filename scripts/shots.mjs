/**
 * Снимки всех экранов на демо-данных и замер вёрстки.
 *
 * Отвечает на два вопроса: как выглядит каждый экран на телефоне и на
 * компьютере — картинками в `shots/` — и где вёрстка вылезла за край.
 * Работу приложения проверяет прогон (`smoke.mjs`), не этот сценарий.
 *
 * Данные — только демо приложения (Я-44 «FamilyCore»), а до входа в него —
 * пустые экраны новой установки: браузер запускается с пустым временным
 * профилем, токена нет, запрос за пределы просмотра — ошибка. Темы — обе.
 * Часы страницы закреплены: два запуска дают одни и те же экраны.
 *
 * Запуск: `npm run shots` — все экраны; `npm run shots -- plans` — только те,
 * чьё имя начинается с этого слова. Собирает сам. Код 1 — новое нарушение
 * вёрстки (нет в `KNOWN`), ошибка в консоли или экран не открылся.
 *
 * Обвязка — своя короткая копия из `smoke.mjs`: без Playwright, протокол
 * отладки поверх WebSocket из Node 22+.
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, preview } from 'vite'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'shots')

/** Свой порт отладки: у прогона — 9333, оба могут идти рядом. */
const DEBUG_PORT = 9334

/** «Сегодня» снимков: демо собирается от него. */
const TODAY = '2026-10-21'

/** Ширины замера — общие правила вёрстки, п. 10. */
const WIDTHS = [320, 360, 390, 768, 1280, 1920]

/** С какой ширины окно — компьютер, а не телефон или планшет. */
const DESKTOP_FROM = 1024

/** Что снимается в каждом виде: телефоны — оба вида, компьютер — как открылся. */
const SHOT_WIDTHS = { open: [320, 360, 1280], unfolded: [360] }

/** Тёмная тема: вёрстка та же, поэтому только снимок «как открылся», без замера. */
const DARK_WIDTHS = [360, 1280]

const VIEW_NAMES = { open: 'как открылся', unfolded: 'всё раскрыто' }

/**
 * Экраны: имя (оно же начало имени файла), адрес и заголовок, по которому
 * видно, что открылся он, а не «Главная» вместо незнакомого адреса.
 * `prepare` — что нажать после открытия, в обоих видах. `empty` — экран новой
 * установки, снимается до входа в демо. `last` — меняет то, что помнит
 * устройство (идёт замер, новая запись в демо): снимается последним.
 * `openOnly` — только «как открылся»: раскрывать нечего, а у экрана на «Ниве»
 * к раскрытым видам `newdash` уже сменил ей щиток и `deleted` удалил её.
 */
const SCREENS = [
  { name: 'empty-home', path: '/', title: 'Авто', empty: true },
  { name: 'empty-routes', path: '/routes', title: 'Маршруты', empty: true },
  { name: 'empty-places', path: '/routes/parkings', title: 'Места', empty: true },
  { name: 'empty-plans', path: '/plans', title: 'Планы', empty: true },
  // «Маршруты и места» есть, только пока вкладка спрятана (Р-38), — в демо раздела нет.
  { name: 'empty-settings', path: '/settings', title: 'Настройки', empty: true, prepare: () => press('Маршруты и места') },
  // Включённые напоминания (Р-39) — только вне демо: в демо звонка нет.
  { name: 'empty-reminders', path: '/settings', title: 'Настройки', empty: true, prepare: turnReminders },
  // «Рядом» (Р-43) — тоже только вне демо: последним из пустых, заводит машину и запись.
  { name: 'empty-nearbyset', path: '/settings', title: 'Настройки', empty: true, prepare: () => openFold('Рядом') },
  { name: 'empty-nearby', path: '/', title: 'Авто', empty: true, prepare: openNearby },
  { name: 'home', path: '/', title: 'Авто' },
  // «Месяц» в отборе: стрелки, итоги за месяц, цена километра.
  { name: 'month', path: '/', title: 'Авто', prepare: () => press('Месяц') },
  // «Год» одной машины: график по месяцам, литр, АЗС, самое дорогое, прошлый год.
  { name: 'year', path: '/', title: 'Авто', prepare: () => openYear('Солярис') },
  { name: 'allyear', path: '/', title: 'Авто', prepare: () => openYear('Все машины') },
  { name: 'fuel', path: '/', title: 'Авто', prepare: () => press('Добавить запись') },
  { name: 'fine', path: '/', title: 'Авто', prepare: openFine },
  // Далёкий год (Р-46): вопрос с галочкой — с одной датой и с двумя.
  { name: 'yearask', path: '/', title: 'Авто', prepare: () => askYear(['date']), openOnly: true },
  { name: 'yeartwo', path: '/', title: 'Авто', prepare: () => askYear(['date', 'paidDate']), openOnly: true },
  { name: 'routes', path: '/routes', title: 'Маршруты' },
  { name: 'pair', path: '/routes', title: 'Маршруты', prepare: () => tapFirst('.pair__head') },
  { name: 'routeform', path: '/routes', title: 'Маршруты', prepare: () => press('Добавить маршрут') },
  { name: 'tripform', path: '/routes', title: 'Маршруты', prepare: () => press('Вписать поездку') },
  { name: 'places', path: '/routes/parkings', title: 'Места' },
  { name: 'place', path: '/routes/parkings', title: 'Места', prepare: () => tapFirst('.parking__open') },
  // Участок дороги: подписи таблиц длиннее, чем у парковки.
  { name: 'road', path: '/routes/parkings', title: 'Места', prepare: () => openPlace('перекрёсток') },
  { name: 'placeform', path: '/routes/parkings', title: 'Места', prepare: () => press('Добавить место') },
  { name: 'visitform', path: '/routes/parkings', title: 'Места', prepare: () => press('Отметить') },
  { name: 'plans', path: '/plans', title: 'Планы' },
  { name: 'planform', path: '/plans', title: 'Планы', prepare: openEveryPlan },
  { name: 'plandone', path: '/plans', title: 'Планы', prepare: () => press('Сделано') },
  { name: 'plandelete', path: '/plans', title: 'Планы', prepare: askPlanDelete },
  { name: 'settings', path: '/settings', title: 'Настройки' },
  { name: 'carform', path: '/settings?block=cars', title: 'Настройки', prepare: () => press('Добавить машину') },
  { name: 'pauseform', path: '/settings?block=cars', title: 'Настройки', prepare: () => openPauseForm(), openOnly: true },
  { name: 'help', path: '/help', title: 'Справка' },
  // «Спросить ИИ»: «всё раскрыто» — с текстом, который уйдёт.
  { name: 'ask', path: '/ai', title: 'Спросить ИИ', prepare: askReady },
  { name: 'askown', path: '/ai', title: 'Спросить ИИ', prepare: () => press('Свой вопрос') },
  { name: 'timer', path: '/routes', title: 'Маршруты', prepare: startTimer, last: true },
  // Длинное слово и сумма от миллиона: в демо их нет, а у человека бывают.
  { name: 'longplan', path: '/plans', title: 'Планы', prepare: addLongPlan, last: true },
  // Все три строки планов: «пора», «Проверьте одометр», «Что впереди».
  { name: 'longahead', path: '/', title: 'Авто', prepare: openLongAhead, last: true, openOnly: true },
  { name: 'longsum', path: '/', title: 'Авто', prepare: addLongSum, last: true },
  { name: 'longyear', path: '/', title: 'Авто', prepare: openLongYear, last: true },
  // «АЗС подешевле»: «Газпромнефть» целым словом и название длиннее строки.
  { name: 'longstation', path: '/', title: 'Авто', prepare: addLongStations, last: true },
  // Замена щитка внутри отрезка: оговорка под ценой километра.
  { name: 'newdash', path: '/', title: 'Авто', prepare: addNewDash, last: true, openOnly: true },
  // «Недавно удалённое»: запись с длинным словом и машина со всеми записями.
  { name: 'deleted', path: '/settings', title: 'Настройки', prepare: openDeleted, last: true },
  // Запись правили в двух окнах (Р-49): ответ формы и вопрос об удалённой — после «удалённого», оно считает строки.
  { name: 'edited', path: '/plans', title: 'Планы', prepare: () => savePlanAfter({ what: 'сменить ремень', odometer: 71_000 }), last: true, openOnly: true },
  { name: 'gone', path: '/plans', title: 'Планы', prepare: () => savePlanAfter({ deleted: true }), last: true, openOnly: true },
  // Машина на паузе (Р-50) — в самом конце: ориентиры планов «Соляриса» замолкают.
  { name: 'pausecars', path: '/settings?block=cars', title: 'Настройки', prepare: pauseCar, last: true, openOnly: true },
  { name: 'pausecar', path: '/settings?block=cars', title: 'Настройки', prepare: openPausedCar, last: true, openOnly: true },
  { name: 'pauseplans', path: '/plans', title: 'Планы', prepare: openPausedPlans, last: true, openOnly: true },
  // Заправка на паузе (Р-51): «— на паузе» в выборе машины и вопрос; потом паузу сняли — «без … дней паузы» у темпа.
  { name: 'pauseask', path: '/', title: 'Авто', prepare: askPause, last: true, openOnly: true },
  { name: 'pausepace', path: '/plans', title: 'Планы', prepare: openPaceAfterPause, last: true, openOnly: true },
]

/**
 * Нарушения, которые уже есть: их чинят своими задачами, а не этот сценарий.
 * Сверяются экран, ширина, вид нарушения и текст элемента — как в выводе.
 * Исправленное отсюда убирают: сценарий назовёт лишние строки сам.
 */
const KNOWN = []

const BROWSERS = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
]

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

/** С какого часа `TODAY` начинаются часы каждой страницы. */
const START_HOUR = 12

/**
 * Часы страницы — с часа `hour` дня `TODAY` и дальше идут как обычно. На каждой
 * открытой странице — заново: между страницами время не идёт (`pinClock`).
 */
const clockFrom = (hour) => `(() => {
  const Real = Date;
  const [year, month, day] = ${JSON.stringify(TODAY)}.split('-').map(Number);
  const shift = new Real(year, month - 1, day, ${hour}).getTime() - Real.now();
  function Pinned(...args) {
    if (!new.target) return new Real(Real.now() + shift).toString();
    return args.length > 0 ? new Real(...args) : new Real(Real.now() + shift);
  }
  Pinned.prototype = Real.prototype;
  Pinned.now = () => Real.now() + shift;
  Pinned.parse = Real.parse;
  Pinned.UTC = Real.UTC;
  globalThis.Date = Pinned;
})();`

/**
 * Набранное на прошлом экране сценарий бросает намеренно, а приложение просит
 * браузер спросить «уйти со страницы?» (Р-47). Без нажатий человека Chrome не
 * спрашивает, а пишет ошибку в консоль. Свой слушатель встаёт раньше
 * приложения и вопрос гасит; на пустой странице он не нужен — уход с неё
 * со слушателем зависал.
 */
const LEAVE_FREELY = `if (location.protocol.startsWith('http')) {
  window.addEventListener('beforeunload', (event) => event.stopImmediatePropagation());
}`

// ─── Браузер ───────────────────────────────────────────────────────────────

/** Ошибки браузера и сценария. Любая — код 1. */
const problems = []

/** Адрес собранного приложения. Заполняется, когда поднимется сервер. */
let APP = ''

/**
 * Время сборки тоже закреплено: «О приложении» показывает его, и снимок
 * «Настроек» иначе менялся бы с каждым запуском.
 */
async function startServer() {
  const define = { __BUILD_TIME__: JSON.stringify(`${TODAY}T09:00:00.000Z`) }
  await build({ root: ROOT, logLevel: 'warn', define })
  const started = await preview({ root: ROOT })
  const url = started.resolvedUrls?.local?.[0]
  if (!url) {
    await started.close()
    throw new Error('Сервер просмотра не назвал адрес')
  }
  APP = url
  return started
}

function startBrowser(dir) {
  const found = BROWSERS.find((path) => path && existsSync(path))
  if (!found) throw new Error('Браузер на Chromium не найден. Укажите путь в переменной CHROME_PATH.')
  return spawn(
    found,
    [
      '--headless=new',
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${dir}`,
      '--no-first-run',
      '--disable-gpu',
      'about:blank',
    ],
    { stdio: 'ignore' },
  )
}

async function pageSocket() {
  for (let i = 0; i < 40; i++) {
    try {
      const tabs = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`).then((r) => r.json())
      const page = tabs.find((tab) => tab.type === 'page')
      if (page) return page.webSocketDebuggerUrl
    } catch {
      // Браузер ещё не открыл порт.
    }
    await sleep(250)
  }
  throw new Error('Браузер не отдал порт отладки')
}

let socket
let seq = 0
const waiting = new Map()

function connect(url) {
  socket = new WebSocket(url)
  socket.onmessage = (event) => {
    const { id, method, params, result, error } = JSON.parse(event.data)
    if (id !== undefined) {
      const { done, fail } = waiting.get(id)
      waiting.delete(id)
      if (error) fail(new Error(`протокол: ${error.message}`))
      else done(result)
      return
    }
    if (method === 'Runtime.exceptionThrown') {
      problems.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text)
    }
    if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
      problems.push(params.args.map((arg) => arg.value ?? arg.description).join(' '))
    }
    if (method === 'Log.entryAdded' && params.entry.level === 'error') {
      problems.push(`${params.entry.text} ${params.entry.url ?? ''}`.trim())
    }
    if (method === 'Network.requestWillBeSent') {
      const asked = new URL(params.request.url)
      if (asked.protocol.startsWith('http') && asked.origin !== new URL(APP).origin) {
        problems.push(`запрос наружу: ${asked.origin}${asked.pathname}`)
      }
    }
  }
  return new Promise((done, fail) => {
    socket.onopen = done
    socket.onerror = () => fail(new Error('Браузер не принял соединение'))
    // Браузер закрылся посреди работы: без этого сценарий ждал бы вечно.
    socket.onclose = () => {
      for (const each of waiting.values()) each.fail(new Error('Браузер закрыл соединение'))
      waiting.clear()
    }
  })
}

function send(method, params = {}) {
  const id = ++seq
  return new Promise((done, fail) => {
    waiting.set(id, { done, fail })
    socket.send(JSON.stringify({ id, method, params }))
  })
}

/** Выражение на странице. Исключение там — исключение здесь. */
async function run(expression) {
  const { result, exceptionDetails } = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  })
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? 'ошибка на странице')
  return result.value
}

async function waitFor(expression, what, ms = 20_000) {
  for (let spent = 0; spent < ms; spent += 100) {
    if (await run(`Boolean(${expression})`)) return
    await sleep(100)
  }
  throw new Error(`не дождались: ${what}`)
}

let clockScript

/** С какого часа идут часы страниц, открытых после этого. */
async function pinClock(hour) {
  if (clockScript) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: clockScript })
  clockScript = (await send('Page.addScriptToEvaluateOnNewDocument', { source: clockFrom(hour) })).identifier
}

// ─── Экран ─────────────────────────────────────────────────────────────────

function resize(width, height) {
  const mobile = width < DESKTOP_FROM
  return send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile })
}

const windowHeight = (width) => (width < DESKTOP_FROM ? 780 : 900)

/**
 * Ждёт, пока экран дочитает базу и перестанет меняться: шрифты на месте,
 * строк «Читаю…», «Считаю…», «Загрузка…» нет, текст и размеры не меняются несколько раз подряд.
 */
async function settle() {
  await run('document.fonts.ready.then(() => true)')
  let was = ''
  let same = 0
  for (let spent = 0; spent < 15_000; spent += 60) {
    const now = await run(`(() => {
      const text = document.querySelector('#root')?.innerText ?? '';
      const loading = [...document.querySelectorAll('p.muted')].some((el) => /^[А-Я][а-я]+…$/.test(el.textContent.trim()));
      if (!text.trim() || loading) return '';
      const page = document.documentElement;
      return [innerWidth, innerHeight, page.scrollWidth, page.scrollHeight, text].join('|');
    })()`)
    same = now && now === was ? same + 1 : 0
    if (same >= 4) return
    was = now
    await sleep(60)
  }
  throw new Error('экран не успокоился: читает или меняется')
}

/**
 * Открывает адрес заново, через пустую страницу: смена одного хеша оставила
 * бы раскрытое и нажатое на прошлом виде экрана.
 */
async function openPath(path) {
  await send('Page.navigate', { url: 'about:blank' })
  await send('Page.navigate', { url: `${APP}#${path}` })
  await waitFor(`document.querySelector('#root h1')`, `экран ${path}`)
  await settle()
}

/** Нажать кнопку по подписи: первую на экране; её нет — ошибка. */
async function press(label) {
  await run(`(() => {
    const button = [...document.querySelectorAll('button')].find((el) => el.textContent.trim() === ${JSON.stringify(label)});
    if (!button) throw new Error('нет кнопки «' + ${JSON.stringify(label)} + '»');
    button.click();
  })()`)
  await settle()
}

/** Нажать первый элемент по селектору. */
async function tapFirst(selector) {
  await run(`document.querySelector(${JSON.stringify(selector)}).click()`)
  await settle()
}

/** Новая запись «Штраф» с отметкой «Оплачен»: видна и дата оплаты. */
async function openFine() {
  await press('Добавить запись')
  await press('Штраф')
  await tapFirst('input[name="paid"]')
}

/** Оплаченный штраф с опечаткой в годе у названных дат: «Сохранить» спрашивает и не пишет. */
async function askYear(names) {
  await openFine()
  await fill('amount', '500')
  const typos = ['1026-10-15', '2062-10-20']
  for (const [i, name] of names.entries()) await fill(name, typos[i])
  await press('Сохранить')
  await waitFor(`document.querySelector('[name="far-year"]')`, 'вопрос о годе')
}

/** Текст для ИИ собран — до этого «Скопировать» неактивна. */
async function askReady() {
  await waitFor(`[...document.querySelectorAll('button')].some((el) => el.textContent.trim() === 'Скопировать' && !el.disabled)`, 'текст для ИИ')
  await settle()
}

/** Новый регулярный план: первый срок и «каждые, мес.». */
async function openEveryPlan() {
  await press('Добавить план')
  await press('Регулярно')
}

/** Замер помнит устройство: идёт с прошлого вида — второй раз «Поехал» не нажать. */
async function startTimer() {
  if (await run(`Boolean(document.querySelector('.timer'))`)) return
  await press('Поехал')
  await waitFor(`document.querySelector('.timer')`, 'карточка замера')
  await settle()
}

/** Вписать в поле по имени — так, чтобы это увидел React. */
function fill(name, value) {
  return run(`(() => {
    const field = document.querySelector('[name=' + ${JSON.stringify(name)} + ']');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
}

const LONG_WORD = 'Амортизаторстойкистабилизатора'

/**
 * План с длинным словом, сроком завтра и ориентиром, до которого по расчёту
 * пара недель; второй вид экрана — план уже есть.
 */
async function addLongPlan() {
  if (await run(`document.querySelector('#root').innerText.includes(${JSON.stringify(LONG_WORD)})`)) return
  await press('Добавить план')
  await fill('plan-what', LONG_WORD)
  await press('К дате')
  await fill('plan-date', '2026-10-22')
  await fill('plan-odometer', '64000')
  await press('Сохранить')
  await waitFor(`document.querySelector('#root').innerText.includes(${JSON.stringify(LONG_WORD)})`, 'план с длинным словом')
}

const CHECK_PLAN = 'Масло в раздатке'

/**
 * План «Нивы» с ориентиром между последним показанием демо и пробегом по
 * расчёту: проверить одометр.
 */
async function addCheckPlan() {
  await press('Добавить план')
  await choose('plan-car', 'Нива')
  await fill('plan-what', CHECK_PLAN)
  await fill('plan-odometer', '99440')
  await press('Сохранить')
  await waitFor(`document.querySelector('#root').innerText.includes(${JSON.stringify(CHECK_PLAN)})`, 'план с пройденным ориентиром')
}

/** Все три строки планов на «Главной», в «Что впереди» — длинное слово: планы заводятся, если их ещё нет. */
async function openLongAhead() {
  await openPath('/plans')
  await addLongPlan()
  await addCheckPlan()
  await openPath('/')
  for (const text of ['Планы: пора', `Проверьте одометр: ${CHECK_PLAN}`, `Что впереди: ${LONG_WORD}`]) {
    await waitFor(`document.querySelector('.plans-line')?.innerText.includes(${JSON.stringify(text)})`, `строка «${text}» на «Главной»`)
  }
}

/** Ремонт на сумму от миллиона; второй вид экрана — запись уже есть. */
async function addLongSum() {
  // Именно в журнале: то же слово стоит и в «Что впереди» над ним.
  const seen = `[...document.querySelectorAll('.entry')].some((el) => el.textContent.includes(${JSON.stringify(LONG_WORD)}))`
  if (await run(seen)) return
  await press('Добавить запись')
  await press('Ремонт')
  await fill('what', LONG_WORD)
  await fill('amount', '1234567,89')
  await press('Сохранить')
  await waitFor(seen, 'запись с длинным словом')
}

/** Место по названию или его части. */
async function openPlace(part) {
  await run(`(() => {
    const place = [...document.querySelectorAll('.parking__open')].find((el) => el.textContent.includes(${JSON.stringify(part)}));
    if (!place) throw new Error('нет места «' + ${JSON.stringify(part)} + '»');
    place.click();
  })()`)
  await waitFor(`document.querySelector('.stats')`, 'таблицы места')
  await settle()
}

const LONG_STATION = 'Газпромнефтьавтозаправка'

/**
 * Заправки на АЗС с длинными названиями: обычным, которое должно стоять целым
 * словом, и длиннее строки; второй вид экрана — записи уже есть. Отбор
 * «Месяц» — чтобы таблица не терялась над годом журнала.
 */
async function addLongStations() {
  for (const [name, price] of [['Газпромнефть', '59,9'], [LONG_STATION, '1234,56']]) {
    const seen = `[...document.querySelectorAll('.stats--stations td')].some((el) => el.textContent.trim() === ${JSON.stringify(name)})`
    if (await run(seen)) continue
    await press('Добавить запись')
    await fill('station', name)
    await fill('liters', '40')
    await fill('price', price)
    await press('Сохранить')
    await waitFor(seen, `«${name}» в «АЗС подешевле»`)
  }
  await press('Месяц')
}

/** Две записи «Нивы» с пробегом нового щитка. */
async function addNewDash() {
  await choose('filter-car', 'Нива')
  for (const km of ['120', '480']) {
    await press('Добавить запись')
    await press('Прочее')
    await choose('car', 'Нива')
    await fill('what', 'новый щиток')
    await fill('amount', '500')
    await fill('odometer', km)
    await press('Сохранить')
  }
  await waitFor(`document.querySelector('#root').innerText.includes('новый щиток')`, 'записи с новым щитком')
}

/** Выбрать в списке по имени поля — так, чтобы это увидел React. */
async function choose(name, label) {
  await run(`(() => {
    const select = document.querySelector('[name=' + ${JSON.stringify(JSON.stringify(name))} + ']');
    const option = [...select.options].find((each) => each.textContent.trim() === ${JSON.stringify(label)});
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, option.value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await settle()
}

/** Отбор «Год» у машины; у одной машины на экране есть график. */
async function openYear(car) {
  await choose('filter-car', car)
  await press('Год')
  if (car !== 'Все машины') await waitFor(`document.querySelector('.chart a.chart__col')`, 'столбцы года')
}

/** Год с длинным словом и суммой от миллиона в «Самом дорогом». */
async function openLongYear() {
  await addLongSum()
  await openYear('Солярис')
}

/**
 * Включает напоминания. Разрешение и молчащий сервер — подставные, до
 * перезагрузки страницы: настоящий сервер звонков сценарий не зовёт.
 */
async function turnReminders() {
  await run(`(() => {
    Object.defineProperty(Notification, 'permission', { configurable: true, get: () => 'granted' });
    Notification.requestPermission = async () => 'granted';
    window.fetch = async () => { throw new TypeError('сети нет'); };
  })()`)
  await openFold('Напоминания')
  await press('Включить напоминания')
  await waitFor(`document.querySelector('input[type="time"]')`, 'поле «Напоминать в»')
  await settle()
}

/** «Рядом» над журналом с одной заправкой: зовут двое, у второго повод длинный. */
async function openNearby() {
  await openPath('/settings?block=cars')
  await press('Добавить машину')
  await fill('car-name', 'Солярис')
  await press('Сохранить')
  await waitFor(`document.querySelector('.car')`, 'машина в списке')
  await openPath('/')
  await press('Добавить запись')
  await fill('liters', '40')
  await fill('price', '55,5')
  await press('Сохранить')
  await waitFor(`document.querySelector('.entry')`, 'запись в журнале')
  await run(`new Promise((done, fail) => {
    const open = indexedDB.open('nearby');
    open.onerror = () => fail(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('apps', 'readwrite');
      const put = (key, name, path, label, count) => tx.objectStore('apps').put({
        key, value: { name, path, computedOn: '${TODAY}', attention: [{ label, count, day: '${TODAY}', link: '/' }] },
      });
      put('zloty', 'Злотые', '/Zloty/', 'Регулярные не внесены', 1);
      put('delu-vremya', 'Делу Время', '/DeluVremya/', 'Дела просрочены дольше недели и ждут решения', 12);
      tx.oncomplete = () => { open.result.close(); done(true); };
      tx.onerror = () => fail(tx.error);
    };
  })`)
  await openPath('/')
  await waitFor(`document.querySelectorAll('.nearby__row').length === 2`, 'две строки «Рядом»')
  await settle()
}

/** Вопрос перед удалением плана. */
async function askPlanDelete() {
  await tapFirst('.plan__open, .plan button')
  await press('Удалить')
}

/**
 * Первый план открыт, а его тем временем поправили мимо экрана — как в другом
 * окне; «Сохранить» — и форма отвечает.
 */
async function savePlanAfter(aside) {
  await tapFirst('.plan__open')
  await run(`new Promise((done, fail) => {
    const what = document.querySelector('[name="plan-what"]').value;
    const open = indexedDB.open('avto-demo');
    open.onerror = () => fail(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('plans', 'readwrite');
      const plans = tx.objectStore('plans');
      plans.getAll().onsuccess = (event) => {
        const plan = event.target.result.find((each) => each.what === what && !each.deleted);
        plans.put({ ...plan, ...${JSON.stringify(aside)} });
      };
      tx.oncomplete = () => { open.result.close(); done(true); };
      tx.onerror = () => fail(tx.error);
    };
  })`)
  await fill('plan-what', 'заменить ремень и ролики')
  await fill('plan-odometer', '72000')
  await press('Сохранить')
  await waitFor(`document.querySelector('form [role="alert"]')`, 'ответ формы')
}

/** Форма машины из списка — по части имени. */
async function openCar(part) {
  await openFold('Машины')
  await run(`[...document.querySelectorAll('.car')].find((el) => el.textContent.includes(${JSON.stringify(part)})).click()`)
  await settle()
}

/** Форма новой паузы, набрана целиком. */
async function openPauseForm() {
  await openCar('Солярис')
  await press('Поставить на паузу')
  await fill('pause-from', '2026-10-15')
  await fill('pause-to', '2027-03-15')
  await fill('pause-why', 'в гараже')
  await settle()
}

/** «Солярис» на паузе с длинной причиной; следующий экран — уже на паузе. */
async function pauseCar() {
  await openFold('Машины')
  const seen = `[...document.querySelectorAll('.car')].some((el) => el.textContent.includes('на паузе с 15.10.2026'))`
  if (await run(seen)) return
  await openPauseForm()
  await fill('pause-why', `в гараже до весны: ${LONG_WORD}`)
  await press('Сохранить')
  await waitFor(seen, 'машина на паузе в списке')
  await settle()
}

async function openPausedCar() {
  await pauseCar()
  await openCar('Солярис')
}

/** «Планы» с «машина на паузе» у ориентира. */
async function openPausedPlans() {
  await openPath('/settings?block=cars')
  await pauseCar()
  await openPath('/plans')
  await waitFor(`document.querySelector('.plans').innerText.includes('машина на паузе')`, '«машина на паузе» у плана')
}

/** Новая заправка «Соляриса», который на паузе: «Сохранить» спрашивает и не пишет. */
async function askPause() {
  await openPath('/settings?block=cars')
  await pauseCar()
  await openPath('/')
  await press('Добавить запись')
  await choose('car', 'Солярис — на паузе')
  await fill('liters', '40')
  await fill('price', '55,5')
  await press('Сохранить')
  await waitFor(`document.querySelector('.pause-ask')`, 'вопрос о паузе')
}

/** Заправка с пробегом, ответ «снять» — и «Планы», где в темп попала стоянка. */
async function openPaceAfterPause() {
  await askPause()
  await fill('odometer', '64000')
  await press('Сохранить и снять паузу')
  await waitFor(`!document.querySelector('.entry-form')`, 'заправка записана')
  await openPath('/plans')
  await waitFor(`/без \\d+\\s\\S+ паузы/.test(document.querySelector('.plans').innerText)`, '«без … дней паузы» у плана')
}

/** Раскрывает блок по заголовку, если он свёрнут. */
async function openFold(title) {
  await run(`(() => {
    const fold = [...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === ${JSON.stringify(title)});
    if (!fold) throw new Error('нет блока «' + ${JSON.stringify(title)} + '»');
    if (fold.getAttribute('aria-expanded') === 'false') fold.click();
  })()`)
  await settle()
}

/**
 * Удаляет запись с длинным словом и машину с записями; второй вид экрана — уже удалены.
 *
 * Каждое удаление — в свой час. Ядро собирает удалённое в одно действие по
 * времени, а часы каждой страницы идут с полудня: удаления с двух страниц
 * попадали в одну секунду — с записями, которые прежние экраны завели в эту
 * же, — и строк выходило то одна, то три.
 */
async function openDeleted() {
  await openFold('Недавно удалённое')
  if (await run(`Boolean(document.querySelector('.deleted__row'))`)) return
  try {
    await deleteTwo()
  } finally {
    await pinClock(START_HOUR)
  }
}

async function deleteTwo() {
  await pinClock(START_HOUR + 1)
  await openPath('/')
  await addLongSum()
  await run(`[...document.querySelectorAll('.entry')].find((el) => el.textContent.includes(${JSON.stringify(LONG_WORD)})).click()`)
  await settle()
  await press('Удалить')
  await press('Удалить')
  await pinClock(START_HOUR + 2)
  await openPath('/settings')
  await openFold('Машины')
  await run(`[...document.querySelectorAll('.car')].find((el) => el.textContent.includes('Нива')).click()`)
  await settle()
  await press('Удалить')
  await press('Удалить с записями')
  await waitFor(`document.querySelectorAll('.deleted__row').length === 2`, 'два удаления в списке')
  await settle()
}

/** Раскрывает все блоки: внутри раскрытого бывают свои, поэтому в несколько проходов. */
async function unfoldAll() {
  for (let pass = 0; pass < 10; pass++) {
    const clicked = await run(`(() => {
      const folded = [...document.querySelectorAll('.fold__btn[aria-expanded="false"]')];
      for (const each of folded) each.click();
      return folded.length;
    })()`)
    if (clicked === 0) return
    await settle()
  }
  throw new Error('блоки не раскрылись все')
}

/** Вход в демо из настроек, как в прогоне; вопрос при входе — «да». */
async function enterDemo() {
  await openPath('/settings')
  await run(`(() => {
    const fold = [...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === 'Демо-данные');
    if (fold.getAttribute('aria-expanded') === 'false') fold.click();
  })()`)
  await settle()
  await run('window.confirm = () => true')
  await press('Открыть демо')
  await waitFor(`document.querySelector('.demo-bar')`, 'полоса демо')
  await settle()
  // «Что нового» закрывает пол-экрана на «Главной» и меняется с каждым обновлением.
  await openPath('/')
  if (await run(`[...document.querySelectorAll('button')].some((el) => el.textContent.trim() === 'Понятно')`)) await press('Понятно')
}

// ─── Замер ─────────────────────────────────────────────────────────────────

/**
 * Замер на странице: что вылезло и на сколько.
 *
 * Край — `clientWidth` страницы, а не `innerWidth`: в окне телефона
 * распёртая страница отдаляется, и `innerWidth` растёт вместе с ней.
 * Надпись — ближайший нестрочный предок каждого куска текста: так в замер
 * попадают кнопки, чипы и подписи без списка классов.
 */
const MEASURE = `(() => {
  const page = document.documentElement;
  const edge = page.clientWidth;
  const shown = (el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const scrolls = (el) => {
    for (let each = el; each && each !== page && each !== document.body; each = each.parentElement) {
      if (/^(auto|scroll)$/.test(getComputedStyle(each).overflowX)) return true;
    }
    return false;
  };
  const textOf = (el) => (el.getAttribute('aria-label') ?? el.textContent).replace(/\\s+/g, ' ').trim().slice(0, 60)
    || el.tagName.toLowerCase();
  const beyond = new Map();
  const labels = new Set();
  const look = (el, rect) => {
    if (rect.width === 0 || rect.height === 0) return;
    const over = Math.max(-rect.left, rect.right - edge);
    if (over > 0.5) beyond.set(el, Math.max(over, beyond.get(el) ?? 0));
  };
  for (const el of document.body.querySelectorAll('*')) {
    if (el.closest('option, textarea') || !shown(el) || scrolls(el)) continue;
    look(el, el.getBoundingClientRect());
    for (const node of el.childNodes) {
      if (node.nodeType !== Node.TEXT_NODE || !node.data.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      look(el, range.getBoundingClientRect());
      if (el instanceof SVGElement) continue;
      let box = el;
      while (/^(inline|contents)$/.test(getComputedStyle(box).display)) box = box.parentElement;
      labels.add(box);
    }
  }
  const found = [];
  const wide = page.scrollWidth - page.clientWidth;
  if (wide > 0) {
    const worst = [...beyond].sort((a, b) => b[1] - a[1])[0];
    found.push({ what: 'прокрутка вбок', text: worst ? textOf(worst[0]) : 'страница', over: wide });
  }
  for (const [el, over] of beyond) {
    // Из вложенных друг в друга — самый внутренний: он и есть причина.
    if ([...beyond.keys()].some((each) => each !== el && el.contains(each))) continue;
    found.push({ what: 'за краем окна', text: textOf(el), over: Math.ceil(over) });
  }
  for (const el of labels) {
    const over = el.scrollWidth - el.clientWidth;
    if (over > 0) found.push({ what: 'надпись шире места', text: textOf(el), over });
  }
  return found;
})()`

/** Новые нарушения — строками отчёта. */
const fresh = []
const seenKnown = new Set()
let knownHits = 0

async function measure(screen, view) {
  for (const width of WIDTHS) {
    await resize(width, windowHeight(width))
    await settle()
    for (const { what, text, over } of await run(MEASURE)) {
      const known = KNOWN.find(
        (each) => each.screen === screen.name && each.width === width && each.what === what && each.text === text,
      )
      if (known) {
        seenKnown.add(known)
        knownHits++
      } else {
        fresh.push(`${screen.name} · ${VIEW_NAMES[view]} · ${width} px · ${what}: «${text}» — на ${over} px`)
      }
    }
  }
}

/** Тема и анимация — не от настроек компьютера, на котором снимают. */
function setTheme(scheme) {
  return send('Emulation.setEmulatedMedia', {
    features: [
      { name: 'prefers-color-scheme', value: scheme },
      { name: 'prefers-reduced-motion', value: 'reduce' },
    ],
  })
}

/**
 * Снимок всей высоты: окно растягивается до высоты страницы, чтобы полоса
 * демо и панель вкладок встали по краям, а не посреди снимка.
 */
async function shoot(screen, view, width, theme = '') {
  let height = windowHeight(width)
  for (let pass = 0; pass < 3; pass++) {
    await resize(width, height)
    await settle()
    const full = await run('document.documentElement.scrollHeight')
    if (full <= height) break
    height = full
  }
  const { data } = await send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    clip: { x: 0, y: 0, width, height, scale: 1 },
  })
  writeFileSync(join(OUT, `${screen.name}-${view}-${width}${theme}.png`), Buffer.from(data, 'base64'))
}

// ─── Проход ────────────────────────────────────────────────────────────────

/** Один экран в одном виде: открыть, убедиться, что это он, замерить и снять. */
async function visit(screen, view) {
  await resize(360, windowHeight(360))
  const { path, title } = screen
  await openPath(path)
  const opened = await run(`document.querySelector('#root h1').textContent.trim()`)
  if (opened !== title) throw new Error(`открылся «${opened}», а не «${title}»`)
  const demo = await run(`Boolean(document.querySelector('.demo-bar'))`)
  if (demo === Boolean(screen.empty)) throw new Error(demo ? 'открылся в демо' : 'открылся не в демо')
  await screen.prepare?.()

  if (view === 'unfolded') {
    if (!(await run(`Boolean(document.querySelector('.fold__btn'))`))) return
    await unfoldAll()
  }
  await measure(screen, view)
  for (const width of SHOT_WIDTHS[view]) await shoot(screen, view, width)
  if (view === 'open') {
    await setTheme('dark')
    for (const width of DARK_WIDTHS) await shoot(screen, view, width, '-dark')
    await setTheme('light')
  }
  console.log(`  снято: ${screen.name} · ${VIEW_NAMES[view]}`)
}

const asked = process.argv.slice(2)
const unknown = asked.filter((word) => !SCREENS.some((each) => each.name.startsWith(word)))
if (unknown.length > 0) {
  console.log(`Нет экрана: ${unknown.join(', ')}. Есть: ${SCREENS.map((each) => each.name).join(', ')}`)
  process.exit(1)
}
const chosen = SCREENS.filter((each) => asked.length === 0 || asked.some((word) => each.name.startsWith(word)))

let server
let browser
let profile

try {
  mkdirSync(OUT, { recursive: true })
  // Прошлые снимки этих экранов — прочь: упавший экран не должен выглядеть снятым.
  for (const file of readdirSync(OUT)) {
    if (chosen.some((each) => new RegExp(`^${each.name}-(open|unfolded)-\\d+(-dark)?\\.png$`).test(file))) rmSync(join(OUT, file))
  }

  server = await startServer()
  profile = mkdtempSync(join(tmpdir(), 'shots-'))
  browser = startBrowser(profile)
  await connect(await pageSocket())
  for (const domain of ['Runtime', 'Page', 'Network', 'Log']) await send(`${domain}.enable`)
  await pinClock(START_HOUR)
  await send('Page.addScriptToEvaluateOnNewDocument', { source: LEAVE_FREELY })
  await setTheme('light')

  /** Проход по экранам: упавший не останавливает остальные. */
  const pass = async (screens, views) => {
    for (const view of views) {
      for (const screen of screens) {
        if (screen.openOnly && view !== 'open') continue
        try {
          await visit(screen, view)
        } catch (failure) {
          problems.push(`${screen.name} · ${VIEW_NAMES[view]}: ${failure.message}`)
        }
      }
    }
  }

  const demo = chosen.filter((each) => !each.empty)
  await pass(chosen.filter((each) => each.empty), ['open'])
  if (demo.length > 0) {
    await enterDemo()
    // Сначала все экраны как открылись, потом раскрытые: что раскрыто, помнит устройство.
    await pass(demo.filter((each) => !each.last), ['open', 'unfolded'])
    await pass(demo.filter((each) => each.last), ['open', 'unfolded'])
  }
} catch (failure) {
  problems.push(failure instanceof Error ? failure.message : String(failure))
} finally {
  socket?.close()
  browser?.kill()
  await server?.close()
}

// Браузер отпускает профиль не мгновенно: на Windows удаление сразу падает.
await sleep(500)
if (profile) {
  try {
    rmSync(profile, { recursive: true, force: true })
  } catch {
    // Уберётся с временными файлами.
  }
}

if (fresh.length > 0) {
  console.log('\nВёрстка вылезла:')
  for (const each of fresh) console.log(`  ${each}`)
}
if (problems.length > 0) {
  console.log('\nОшибки:')
  for (const each of problems) console.log(`  ${each}`)
}
const gone = KNOWN.filter((each) => chosen.some((screen) => screen.name === each.screen) && !seenKnown.has(each))
if (gone.length > 0 && problems.length === 0) {
  console.log('\nИзвестного нарушения больше нет — уберите из KNOWN:')
  for (const each of gone) console.log(`  ${each.screen} · ${each.width} px · ${each.what}: «${each.text}»`)
}

const bad = fresh.length > 0 || problems.length > 0
console.log(
  `\n${bad ? 'Снимки не прошли' : 'Снимки готовы'}: экранов ${chosen.length}, новых нарушений ${fresh.length}, ` +
    `известных ${knownHits}, ошибок ${problems.length}. Картинки — в shots/`,
)
process.exit(bad ? 1 : 0)
