/**
 * Прогон собранного приложения в настоящем браузере.
 *
 * Зачем он есть. Тестов React-экранов в проекте нет и не будет: их проверяет
 * прогон. Он не проверяет вёрстку и не заменяет тесты расчёта, он отвечает
 * на один вопрос — открывается ли приложение и не падает ли оно на обычном
 * пути.
 *
 * Почему не Playwright. Ради одного сценария он тянет свой Chromium
 * и сотню мегабайт в devDependencies. Здесь — уже установленный браузер
 * и протокол отладки поверх WebSocket, встроенного в Node 22+.
 * Ни одной зависимости.
 *
 * Данные не трогает: браузер запускается с пустым временным профилем,
 * и IndexedDB у него свой. Запросы к GitHub перехватываются и обслуживаются
 * подставным репозиторием в памяти — настоящий `AvtoData` не трогается.
 *
 * Запуск: `npm run smoke`. Собирает сам, поэтому проверяет ровно тот код,
 * который лежит в `src/` сейчас. Падает с ненулевым кодом, если браузер
 * сообщил об ошибке или проверка не сошлась.
 *
 * Сценарии идут частями — несколько браузеров разом (`smoke-parts.mjs`), у
 * каждой части своя пустая база. Состав частей — `PARTS` внизу файла; новый
 * сценарий вписать туда, иначе прогон упадёт. Одна часть: `npm run smoke -- plans`.
 *
 * Обвязка — из прогона «Трапезы», у них — из «Делу Время»; сценарий — свой:
 * скелет Авто-3 (главный экран, «Настройки», валюта, синхронизация, работа
 * без сети), задача 2 — машины и журнал, свои адреса установки (Р-22),
 * задача 4 — демо, задача 5 — импорт, задача 6 — маршруты, бак заправки
 * (#24), планы (#34), двойной тап (#55), копия данных (#56), «Недавно
 * удалённое» (#67), «Рядом» (#82), далёкий год (#89), набранное не пропадает молча (#90), импорт держит машину (#96), правка в двух окнах (#97), пауза машины (#101), заправка на паузе (#102). Проверки прибавляются вместе с экранами.
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { build, preview } from 'vite'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { reportPart, runSteps, splitRun } from './smoke-parts.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Адрес собранного приложения. Заполняется, когда поднимется сервер. */
let APP = ''

/**
 * Где искать браузер. Годится любой на Chromium: Chrome, Edge, Chromium.
 * Свой путь задаётся переменной CHROME_PATH.
 */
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

/** Отладочный вывод: `SMOKE_DEBUG=1 npm run smoke`. Без переменной молчит. */
const debug = (text) => {
  if (process.env.SMOKE_DEBUG) console.log(`[debug] ${text}`)
}

// ─── Запуск ────────────────────────────────────────────────────────────────

function findBrowser() {
  const found = BROWSERS.find((path) => path && existsSync(path))
  if (!found) throw new Error('Браузер на Chromium не найден. Укажите путь в переменной CHROME_PATH.')
  return found
}

/**
 * Поднимает просмотр собранного приложения.
 *
 * Через API Vite, а не отдельным процессом `npm run preview`: на Windows
 * Node не запускает `.cmd` без оболочки. Заодно адрес берётся у самого
 * сервера — вместе с `base` из vite.config.ts.
 */
async function startServer() {
  // Порт — любой свободный: части идут разом, и рядом может идти другой прогон.
  const server = await preview({ root: ROOT, preview: { port: 0 } })
  const url = server.resolvedUrls?.local?.[0]
  if (!url) {
    await server.close()
    throw new Error('Сервер просмотра не назвал адрес')
  }

  APP = url
  return server
}

/** Адрес вкладки в протоколе отладки. Порт браузер выбирает сам и пишет в профиль. */
async function pageSocket() {
  for (let i = 0; i < 120; i++) {
    try {
      const port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]
      const tabs = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())
      const page = tabs.find((tab) => tab.type === 'page')
      if (page) return page.webSocketDebuggerUrl
    } catch {
      // Браузер ещё не открыл порт.
    }
    await sleep(250)
  }
  throw new Error('Браузер не отдал порт отладки')
}

// ─── Разговор с браузером ──────────────────────────────────────────────────

/** Ошибки, о которых сообщил сам браузер. Любая из них валит прогон. */
const problems = []

/** Проверки сценария: что должно было оказаться на экране. */
const checks = []

function check(what, passed, seen = '') {
  checks.push({ what, passed, seen })
}

let socket
let seq = 0
const waiting = new Map()

function connect(url) {
  socket = new WebSocket(url)

  socket.onmessage = (event) => {
    const message = JSON.parse(event.data)

    if (message.id !== undefined) {
      waiting.get(message.id)?.(message)
      waiting.delete(message.id)
      return
    }

    // Запрос страницы к GitHub — отвечает подставной репозиторий прогона.
    if (message.method === 'Fetch.requestPaused') {
      void onGitHub(message.params)
      return
    }

    if (message.method === 'Runtime.exceptionThrown') {
      const details = message.params.exceptionDetails
      problems.push(details.exception?.description ?? details.text)
    }

    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      problems.push(message.params.args.map((arg) => arg.value ?? arg.description).join(' '))
    }
  }

  return new Promise((done, fail) => {
    socket.onopen = done
    socket.onerror = fail
  })
}

function send(method, params = {}) {
  const id = ++seq
  return new Promise((done) => {
    waiting.set(id, (message) => done(message.result))
    socket.send(JSON.stringify({ id, method, params }))
  })
}

/**
 * Выполняет выражение на странице. Исключение здесь — тоже ошибка прогона:
 * если сценарий не нашёл кнопку, значит экран не тот, каким его считали.
 */
async function run(expression) {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (result.exceptionDetails) {
    problems.push(result.exceptionDetails.exception?.description ?? 'ошибка в сценарии')
    return null
  }
  return result.result.value
}

/**
 * Помощники, доступные внутри каждого шага сценария.
 *
 * `set` пишет в поле так, как это делает человек: React слушает не
 * присваивание `value`, а событие с нативного сеттера. `blur` через
 * focusout по той же причине — обычный blur не всплывает.
 */
const HELPERS = `
  const set = (el, value) => {
    const setter = Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value').set
    setter.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const blur = (el) => {
    el.blur()
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  }
  const byText = (tag, label) =>
    [...document.querySelectorAll(tag)].find((el) => el.textContent.trim() === label)
  const choose = (el, value) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set
    setter.call(el, value)
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }
  const field = (name) => document.querySelector('[name="' + name + '"]')
  const optionByText = (name, label) =>
    [...field(name).options].find((option) => option.textContent.trim() === label)?.value
`

// Точка с запятой между помощниками и шагом: шаг, начатый с `[` или `(`,
// иначе склеился бы с последней строкой помощников в одно выражение.
const act = (body) => run(`(() => {${HELPERS};\n${body}\n})()`)

/** Неразрывные пробелы — обычными: «38 мин» и «40 %» на экране держатся ими, а образцы пишутся просто. */
const plainSpaces = (text) => (text ?? '').replace(/ /g, ' ')

/** Текст всего экрана. По нему и делаются проверки. */
const screen = async () => plainSpaces(await run('document.querySelector("#root")?.innerText ?? ""'))

/**
 * Есть ли на экране такой текст — без учёта регистра и неразрывных
 * пробелов: заголовки блоков рисуются капителью средствами CSS, и
 * `innerText` отдаёт их прописными.
 */
function has(text, needle) {
  const flat = (value) => (value ?? '').replace(/\u00A0/g, ' ').toLowerCase()
  return flat(text).includes(flat(needle))
}

/** Строка экрана с образцом внутри. Для внятного отчёта о непрошедшем. */
function line(text, part) {
  const flat = (value) => (value ?? '').replace(/\u00A0/g, ' ')
  return (
    flat(text)
      .split('\n')
      .find((each) => each.toLowerCase().includes(part.toLowerCase())) ?? ''
  )
}

/** Переход по хеш-роутингу с ожиданием перерисовки. */
async function go(hash) {
  await run(`location.hash = ${JSON.stringify(hash)}`)
  await sleep(700)
}

/** Разворачивает блок по заголовку, если он свёрнут. */
async function unfold(title) {
  await act(`
    const button = [...document.querySelectorAll('.fold__btn')]
      .find((el) => el.textContent.trim() === ${JSON.stringify(title)})
    if (button?.getAttribute('aria-expanded') === 'false') button.click()
  `)
  await sleep(400)
}

/** Итог у заголовка блока: «· €» у «Валюты». */
const foldSummary = (title) =>
  run(`[...document.querySelectorAll('.fold__btn')]
    .find((el) => el.textContent.trim() === ${JSON.stringify(title)})
    ?.closest('.fold__head')?.querySelector('.fold__summary')?.textContent.trim() ?? ''`)

/** Вкладки нижней панели через запятую. */
const TABS_TEXT = `[...document.querySelectorAll('.tab')].map((el) => el.textContent.trim()).join(', ')`
const ALL_TABS = 'Главная, Маршруты, Планы'
/** Чем кончается вопрос перед удалением. */
const UNDO_HINT = 'Вернуть можно: «Настройки» → «Недавно удалённое».'
const TWO_TABS = 'Главная, Планы'

/** Вкладки, когда панель уже заполнена: до чтения базы она пустая (Р-38). */
async function tabsText() {
  await waitFor(`document.querySelector('.tab') !== null`, 'вкладки внизу')
  return run(TABS_TEXT)
}

/**
 * Базы с данными через запятую. Базы клиента «Звонка» (Р-39) в списке нет: она
 * заводится, когда встал работник, — к первой проверке то успевает, то нет.
 */
const DATABASES = `indexedDB.databases().then((list) => list.map((each) => each.name).filter((name) => name !== 'zvonok').sort().join(', '))`

/**
 * Что страница спрашивала у сервера звонков: до «Включить напоминания» и в демо —
 * ничего. Сам прогон звонок не включает: ответил бы настоящий сервер.
 */
const bellRequests = () =>
  run(`performance.getEntriesByType('resource').map((each) => each.name).filter((name) => name.includes('zvonok')).join(', ')`)

/** Красный ли итог у «Копии данных» — класс `error`, а не цвет. */
const backupAlarm = () =>
  run(`[...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === 'Копия данных')
    ?.closest('.fold__head')?.querySelector('.fold__summary .error') instanceof Element`)

/**
 * Перехватывает файлы, которые страница отдаёт скачиванием: имя и текст —
 * в `window.__files`, на диск прогон ничего не пишет.
 */
const catchFiles = () =>
  run(`(() => {
    window.__files = []
    const blobs = new Map()
    const make = URL.createObjectURL.bind(URL)
    URL.createObjectURL = (blob) => {
      const url = make(blob)
      blobs.set(url, blob)
      return url
    }
    const click = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function () {
      const blob = this.download ? blobs.get(this.href) : undefined
      if (!blob) return click.call(this)
      const name = this.download
      void blob.text().then((text) => window.__files.push({ name, text }))
    }
  })()`)

/** «Выбирает» файл с этим текстом в «Восстановить из копии» — так же, как выбор человека: событием поля. */
async function restoreFrom(name, text) {
  await act(`
    const files = new DataTransfer()
    files.items.add(new File([${JSON.stringify(text)}], ${JSON.stringify(name)}))
    field('backup-file').files = files.files
    field('backup-file').dispatchEvent(new Event('change', { bubbles: true }))
  `)
  await sleep(1500)
}

/** Сколько ждать появления проверяемого, мс. Дольше — это уже поломка, а не медленный сервер. */
const WAIT_MS = 20000

/**
 * Ждёт, пока выражение на странице не станет истинным, но не дольше `WAIT_MS`.
 * Ошибка выполнения посреди перезагрузки (контекст страницы ушёл) — не конец:
 * опрос продолжается. Истечение срока валит прогон отдельной ошибкой.
 */
async function waitFor(expression, what) {
  const until = Date.now() + WAIT_MS
  while (Date.now() < until) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true })
    if (result?.result?.value === true) return true
    await sleep(100)
  }
  problems.push(`не дождался за ${WAIT_MS / 1000} с: ${what}`)
  return false
}

/** Главный экран дочитал базу: журнал выводится только после чтения машин и записей. */
const HOME_READY = `document.querySelector('.journal') !== null`

/**
 * Ждёт, пока откроется новая страница: старая отдаёт метку `__smokeOld`,
 * у новой её нет. Затем — загрузка закончена, в корне есть текст и
 * выполняется `until`.
 */
async function loaded(until, what) {
  await waitFor(
    `!window.__smokeOld && document.readyState === 'complete' &&
      (document.querySelector('#root')?.innerText ?? '').trim() !== '' && (${until})`,
    what,
  )
}

/** Помечает текущую страницу, чтобы `loaded` отличил её от новой. */
const markOld = () => send('Runtime.evaluate', { expression: 'window.__smokeOld = true' })

/** Полная загрузка страницы по адресу. */
async function open(url, until = HOME_READY, what = 'главный экран') {
  await markOld()
  await send('Page.navigate', { url })
  await loaded(until, what)
}

/** Перезагрузка страницы с ожиданием того же, что у `open`. */
async function reload(until = HOME_READY, what = 'главный экран') {
  await markOld()
  await send('Page.reload')
  await loaded(until, what)
}

/**
 * Вторая вкладка того же браузера с приложением — второе окно человека: база
 * одна. `there(work)` выполняет шаги в ней — помощники те же — и возвращается в
 * первую. Вкладка на время шагов — впереди: у задней браузер придерживает таймеры.
 */
async function secondTab() {
  const port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]
  const tab = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(APP)}`, { method: 'PUT' }).then((r) => r.json())
  const first = socket
  await connect(tab.webSocketDebuggerUrl)
  const second = socket

  const there = async (work) => {
    socket = second
    await send('Page.bringToFront')
    try {
      await work()
    } finally {
      socket = first
      await send('Page.bringToFront')
    }
  }
  await there(async () => {
    await send('Runtime.enable')
    await send('Page.enable')
    await loaded(HOME_READY, 'главный экран второй вкладки')
  })

  const close = async () => {
    second.close()
    await fetch(`http://127.0.0.1:${port}/json/close/${tab.id}`)
  }
  return { there, close }
}

/** Сеть вкл/выкл — для проверки работы из кеша service worker. */
async function offline(on) {
  await send('Network.enable')
  await send('Network.emulateNetworkConditions', {
    offline: on,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  })
}

// ─── Подставной GitHub ─────────────────────────────────────────────────────

/**
 * Репозиторий данных в памяти прогона. Блок взят из прогона «Трапезы»;
 * своё — только имя репозитория. Запросы страницы к api.github.com
 * перехватываются протоколом отладки и обслуживаются здесь: сеть не нужна,
 * настоящий репозиторий не трогается.
 *
 * Отвечает теми кодами, что GitHub: 409 «Git Repository is empty» у пустого
 * репозитория, 422 на сдвиг ветки не с головы, 401 на чужой токен.
 * Отпечаток файла — настоящий git blob sha.
 */
const GOOD_TOKEN = 'github_pat_smoke'
const REPO = 'me/avto-data'
const TOKEN_EXPIRES = '2027-09-01 12:00:00 +0300'

const github = {
  /** Голова ветки main. Null — в репозитории ни одного коммита. */
  head: null,
  /** sha коммита → { tree, parent, message } */
  commits: new Map(),
  /** sha дерева → Map путь → sha файла */
  trees: new Map(),
  /** sha файла → содержимое */
  blobs: new Map(),
  /** Сколько запросов страницы перехвачено: без настроенной синхронизации — ни одного. */
  requests: 0,
  seq: 0,
}

function blobSha(content) {
  const body = Buffer.from(content, 'utf8')
  return createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${body.length}\0`), body])).digest('hex')
}

function nextSha(kind) {
  github.seq += 1
  return createHash('sha1').update(`${kind}:${github.seq}`).digest('hex')
}

function putBlob(content) {
  const sha = blobSha(content)
  github.blobs.set(sha, content)
  return sha
}

function putTree(files) {
  const sha = nextSha('tree')
  github.trees.set(sha, files)
  return sha
}

function putCommit(tree, parent, message) {
  const sha = nextSha('commit')
  github.commits.set(sha, { tree, parent, message })
  return sha
}

/** Файлы дерева — по sha дерева или коммита: GitHub принимает оба. */
function filesAt(sha) {
  return github.trees.get(sha) ?? github.trees.get(github.commits.get(sha)?.tree) ?? new Map()
}

/** Файлы на голове ветки: путь → содержимое. */
function repoFiles() {
  return Object.fromEntries([...filesAt(github.head)].map(([path, sha]) => [path, github.blobs.get(sha)]))
}

/** Разобранный JSON файла на голове ветки. Нет файла или не JSON — null. */
function repoJson(path) {
  try {
    const text = repoFiles()[path]
    return text === undefined ? null : JSON.parse(text)
  } catch {
    return null
  }
}

/** Коммит «с другого устройства» — прямо в ветку, мимо приложения. */
function commitFromOtherDevice(changes) {
  const files = new Map(filesAt(github.head))
  for (const [path, records] of Object.entries(changes)) {
    files.set(path, putBlob(`${JSON.stringify(records, null, 2)}\n`))
  }
  github.head = putCommit(putTree(files), github.head, 'Другое устройство')
}

/** Ответ на запрос приложения: { status, body }. */
function answer(request, text) {
  const auth = Object.entries(request.headers).find(([name]) => name.toLowerCase() === 'authorization')?.[1]
  if (auth !== `Bearer ${GOOD_TOKEN}`) return { status: 401, body: { message: 'Bad credentials' } }

  const method = request.method
  const path = new URL(request.url).pathname.replace(/^\/repos\/[^/]+\/[^/]+/, '')
  const data = text ? JSON.parse(text) : {}
  let match

  if (method === 'GET' && path === '') {
    return {
      status: 200,
      body: { full_name: REPO, private: true, default_branch: 'main', permissions: { push: true } },
    }
  }

  if (method === 'GET' && path === '/git/ref/heads/main') {
    return github.head
      ? { status: 200, body: { object: { sha: github.head } } }
      : { status: 409, body: { message: 'Git Repository is empty.' } }
  }

  if (method === 'PUT' && path.startsWith('/contents/')) {
    if (github.head) return { status: 422, body: { message: 'Invalid request. "sha" wasn\'t supplied.' } }
    const file = decodeURIComponent(path.slice('/contents/'.length))
    const content = Buffer.from(data.content, 'base64').toString('utf8')
    github.head = putCommit(putTree(new Map([[file, putBlob(content)]])), null, data.message)
    return { status: 201, body: { commit: { sha: github.head } } }
  }

  if (method === 'GET' && (match = /^\/git\/trees\/(\w+)$/.exec(path))) {
    const files = filesAt(match[1])
    // Как у GitHub: с recursive=1 в дереве и каталоги — приложение их отбрасывает.
    const dirs = [...new Set([...files.keys()].filter((each) => each.includes('/')).map((each) => each.split('/')[0]))]
    return {
      status: 200,
      body: {
        tree: [
          ...dirs.map((dir) => ({ path: dir, sha: nextSha('dir'), type: 'tree' })),
          ...[...files].map(([file, sha]) => ({ path: file, sha, type: 'blob' })),
        ],
        truncated: false,
      },
    }
  }

  if (method === 'GET' && (match = /^\/git\/blobs\/(\w+)$/.exec(path))) {
    const content = github.blobs.get(match[1])
    return content === undefined
      ? { status: 404, body: { message: 'Not Found' } }
      : { status: 200, body: { content: Buffer.from(content, 'utf8').toString('base64'), encoding: 'base64' } }
  }

  if (method === 'POST' && path === '/git/trees') {
    const files = new Map(filesAt(data.base_tree))
    for (const entry of data.tree) files.set(entry.path, putBlob(entry.content))
    return { status: 201, body: { sha: putTree(files) } }
  }

  if (method === 'POST' && path === '/git/commits') {
    return { status: 201, body: { sha: putCommit(data.tree, data.parents[0] ?? null, data.message) } }
  }

  if (method === 'PATCH' && path === '/git/refs/heads/main') {
    const commit = github.commits.get(data.sha)
    if (!commit || commit.parent !== github.head) {
      return { status: 422, body: { message: 'Update is not a fast forward' } }
    }
    github.head = data.sha
    return { status: 200, body: { object: { sha: data.sha } } }
  }

  return { status: 404, body: { message: `Подставной GitHub не знает ${method} ${path}` } }
}

const CORS = [
  { name: 'Access-Control-Allow-Origin', value: '*' },
  { name: 'Access-Control-Expose-Headers', value: 'github-authentication-token-expiration' },
]

/**
 * Перехваченный запрос. Отвечает всегда: запрос без ответа повис бы,
 * и прогон ждал бы его молча.
 */
async function onGitHub({ requestId, request }) {
  debug(`перехвачен ${request.method} ${request.url}`)
  github.requests += 1

  if (request.method === 'OPTIONS') {
    await send('Fetch.fulfillRequest', {
      requestId,
      responseCode: 204,
      responseHeaders: [
        ...CORS,
        { name: 'Access-Control-Allow-Methods', value: 'GET, POST, PATCH, PUT' },
        { name: 'Access-Control-Allow-Headers', value: 'Authorization, Content-Type, Accept, X-GitHub-Api-Version' },
      ],
    })
    return
  }

  let reply
  let text = ''
  try {
    text =
      request.postData ??
      (request.postDataEntries ?? []).map((entry) => Buffer.from(entry.bytes ?? '', 'base64').toString('utf8')).join('')
    reply = answer(request, text)
  } catch (failure) {
    reply = { status: 500, body: { message: `Подставной GitHub упал: ${failure}` } }
  }
  debug(`github ${request.method} ${request.url} → ${reply.status}`)

  await send('Fetch.fulfillRequest', {
    requestId,
    responseCode: reply.status,
    responseHeaders: [
      ...CORS,
      { name: 'Content-Type', value: 'application/json; charset=utf-8' },
      { name: 'github-authentication-token-expiration', value: TOKEN_EXPIRES },
    ],
    body: Buffer.from(JSON.stringify(reply.body), 'utf8').toString('base64'),
  })
}

// ─── Сценарий ──────────────────────────────────────────────────────────────

/** Базовый адрес сайта (Р-01). С ним согласованы манифест и работник. */
const BASE = '/Avto/'

/**
 * Свои адреса установки (Р-22): первая установка на Android застряла,
 * новый адрес манифеста — новая установка. Больше не меняются.
 */
const MANIFEST = 'avto.webmanifest'
const INSTALL_ID = `${BASE}avto`
const START_URL = `${BASE}?app=avto`

/**
 * Скелет Авто-3: сайт по своему адресу, манифест и иконки, главный экран,
 * «Настройки», валюта через перезагрузку, синхронизация с подставным
 * репозиторием, работа без сети. Любая ошибка в консоли валит прогон.
 */
async function scenario() {
  await send('Runtime.enable')
  await send('Page.enable')
  // GitHub перехватывается с самого начала: так видно, что без настроенной
  // синхронизации приложение туда не ходит вовсе.
  await send('Fetch.enable', { patterns: [{ urlPattern: 'https://api.github.com/*' }] })

  // ─ Манифест и base. Главный тихий риск каркаса: сборка зелёная,
  // страница белая. Проверяется собранное, а не исходник.
  const base = new URL(APP).pathname
  check(`приложение отдаётся по ${BASE}`, base === BASE, APP)

  const manifest = await fetch(new URL(MANIFEST, APP)).then((r) => r.json())
  const paths = [manifest.id, manifest.start_url, manifest.scope, ...manifest.icons.map((icon) => icon.src)]
  const outside = paths.filter((path) => typeof path !== 'string' || !path.startsWith(BASE))
  check(`в манифесте id, start_url, scope и иконки — под ${BASE}`, outside.length === 0, outside.join(', '))
  check(
    `свои адреса установки — id ${INSTALL_ID}, start_url ${START_URL}, scope ${BASE} (Р-22)`,
    manifest.id === INSTALL_ID && manifest.start_url === START_URL && manifest.scope === BASE,
    `${manifest.id}, ${manifest.start_url}, ${manifest.scope}`,
  )
  check('в манифесте имя «Авто»', manifest.name === 'Авто' && manifest.short_name === 'Авто', manifest.name)

  const served = await Promise.all(
    [...manifest.icons.map((icon) => icon.src), `${BASE}favicon.svg`, `${BASE}apple-touch-icon-180x180.png`].map((src) =>
      fetch(new URL(src, APP)).then((r) => `${src} ${r.status}`),
    ),
  )
  check('иконки отдаются', served.every((each) => each.endsWith(' 200')), served.join('; '))
  check(
    'есть иконка maskable — для круглой маски Android',
    manifest.icons.some((icon) => icon.purpose === 'maskable'),
    JSON.stringify(manifest.icons.map((icon) => icon.purpose ?? 'any')),
  )

  // ─ Первый запуск: шапка «Авто», машины нет — сначала завести.
  await open(APP)
  const start = await screen()
  check(
    'главный экран: шапка «Авто», «Сначала заведите машину» и кнопка',
    has(start, 'Авто') && has(start, 'Сначала заведите машину') && has(start, 'Завести машину'),
    start.replace(/\s+/g, ' ').slice(0, 160),
  )
  const link = await run(`document.querySelector('link[rel="manifest"]')?.getAttribute('href') ?? 'нет'`)
  check(`страница ссылается на ${BASE}${MANIFEST}`, link === `${BASE}${MANIFEST}`, link)
  const tabs = await tabsText()
  check('пустая база: внизу две вкладки — «Главная» и «Планы» (Р-28, Р-38)', tabs === TWO_TABS, tabs)
  check('свежей установке «Что нового» не показано', !has(start, 'Что нового'))
  // Общие базы открываются следом за своей, не вместе с первым экраном: на занятой
  // машине GitHub `nearby` ещё не было (прогон 25.12).
  let database = await run(DATABASES)
  for (let tries = 0; tries < 50 && database !== 'avto, family, nearby'; tries += 1) {
    await sleep(100)
    database = await run(DATABASES)
  }
  check(
    'база данных называется avto, рядом — общие базы семьи family и nearby (Р-01, Я-35, Я-58 «FamilyCore»)',
    database === 'avto, family, nearby',
    `базы: ${database}`,
  )

  // ─ Предложение демо: пустая база, токена нет — один раз (Я-45 «FamilyCore»).
  await waitFor(`document.querySelector('.demo-offer') !== null`, 'предложение демо на первом запуске')
  const offer = await screen()
  check(
    'на первом запуске — «Посмотреть на демо-данных?» с «Открыть демо» и «Нет, начну своё»',
    has(offer, 'Посмотреть на демо-данных?') && has(offer, 'Открыть демо') && has(offer, 'Нет, начну своё'),
    line(offer, 'демо'),
  )
  await act(`byText('button', 'Нет, начну своё')?.click()`)
  await sleep(500)
  check('после «Нет, начну своё» предложения нет', !has(await screen(), 'Посмотреть на демо-данных?'))
  await reload()
  await sleep(1000)
  check('после перезагрузки предложение больше не показывается', !has(await screen(), 'Посмотреть на демо-данных?'))

  // ─ Незнакомый адрес — на главный.
  await go('/nowhere')
  check('незнакомый адрес открывает главный, а не пустоту', (await run('location.hash')) === '#/', await run('location.hash'))

  // ─ Справка: «?» рядом с шестерёнкой, разделы свёрнуты, открываются
  // нажатием, адрес переживает перезагрузку, «Назад» — на главный (Р-30).
  await act(`document.querySelector('.screen-head__tools [aria-label="Справка"]')?.click()`)
  await sleep(700)
  const help = await screen()
  check('справка открывается «?» в шапке «Главной»', (await run('location.hash')) === '#/help' && has(help, 'Справка'), await run('location.hash'))
  const helpFolds = await run(
    `[...document.querySelectorAll('.help .fold__btn')].map((el) => el.textContent.trim() + ':' + el.getAttribute('aria-expanded')).join(', ')`,
  )
  const helpTitles = ['Главная', 'Журнал', 'Запись', 'Маршруты', 'Места', 'Планы', 'Спросить ИИ', 'Настройки', 'Машины', 'Данные и синхронизация', 'Если что-то не так']
  check(
    'в справке разделы по экранам, «Данные и синхронизация» и «Если что-то не так» — все свёрнуты',
    helpFolds === helpTitles.map((title) => `${title}:false`).join(', '),
    helpFolds,
  )
  await unfold('Данные и синхронизация')
  const helpData = await screen()
  check(
    'раздел открывается нажатием: токен общий для приложений семьи, «Забыть» — во всех',
    has(helpData, 'общий для всех приложений семьи') && has(helpData, 'останавливает синхронизацию во всех приложениях семьи'),
    line(helpData, 'Токен вписывается'),
  )
  const wide = await run(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`)
  check('справка не шире экрана', wide === true)
  await unfold('Маршруты')
  check('в разделе «Маршруты» порог замера — из константы, числом', /дольше \d+ час/.test(await screen()), line(await screen(), 'дольше'))
  await unfold('Места')
  const helpPlaces = await screen()
  check(
    'в разделе «Места» — три вида и их подписи',
    has(helpPlaces, '«Места ›»') &&
      has(helpPlaces, '«парковка», «участок дороги» или «прочее»') &&
      has(helpPlaces, '«свободно», «плотно» или «стоим»') &&
      has(helpPlaces, '«легко», «с трудом» или «никак»') &&
      has(helpPlaces, 'Когда проще проехать'),
    line(helpPlaces, 'Кнопки'),
  )
  await unfold('Планы')
  check(
    'в разделе «Планы» — регулярный план заводит следующий от дня ремонта',
    has(await screen(), 'само заводит следующий — со сроком от дня ремонта'),
    line(await screen(), 'заводит'),
  )
  await act(`[...document.querySelectorAll('.help .fold__btn')].forEach((el) => el.getAttribute('aria-expanded') === 'true' && el.click())`)
  await sleep(300)
  check(
    'раздел закрывается нажатием',
    (await run(`[...document.querySelectorAll('.help .fold__btn')].every((el) => el.getAttribute('aria-expanded') === 'false')`)) === true,
  )
  await reload('document.querySelector(".help") !== null', 'справка после перезагрузки')
  check('после перезагрузки открыта справка', (await run('location.hash')) === '#/help' && has(await screen(), 'Если что-то не так'), await run('location.hash'))
  await run('history.back()')
  await waitFor(HOME_READY, 'главный экран после «Назад» из справки')
  check('«Назад» из справки — на главный', (await run('location.hash')) === '#/', await run('location.hash'))
  const helpTabs = await tabsText()
  check('в нижней панели справки нет', helpTabs === TWO_TABS, helpTabs)

  // ─ Настройки: шестерёнкой, разделы свёрнуты.
  await act(`document.querySelector('[aria-label="Настройки"]')?.click()`)
  await sleep(700)
  const settings = await screen()
  const settingsFolds = await run(
    `[...document.querySelectorAll('.fold__btn')].map((el) => el.textContent.trim() + ':' + el.getAttribute('aria-expanded')).join(', ')`,
  )
  const settingsTitles = ['Синхронизация', 'Напоминания', 'Рядом', 'Копия данных', 'Машины', 'Валюта', 'Импорт записей', 'Маршруты и места', 'Недавно удалённое', 'Демо-данные', 'О приложении']
  check(
    'настройки открываются шестерёнкой: одиннадцать разделов по порядку, все свёрнуты',
    settingsFolds === settingsTitles.map((title) => `${title}:false`).join(', '),
    settingsFolds,
  )
  check(
    'у свёрнутых разделов содержимого не видно',
    ['Сохранить копию', 'Добавить машину', 'Как подготовить файл', 'Открыть демо', 'Версия схемы'].every((each) => !has(settings, each)),
    settings.replace(/\s+/g, ' ').slice(0, 200),
  )
  check(
    'копии ещё не было: у заголовка «копии нет» красным',
    (await foldSummary('Копия данных')) === '· копии нет' && (await backupAlarm()) === true,
    await foldSummary('Копия данных'),
  )
  // Напоминания (Р-39): выключены — о чём они, без полей звонка; сервер не спрошен.
  await unfold('Напоминания')
  const bellOff = await screen()
  check(
    '«Напоминания» выключены: сказано, о чём они; часа и тихих часов нет, сервер звонков не зван',
    has(bellOff, 'Уведомление в день срока плана') && has(bellOff, 'ещё и за 2 недели') && !has(bellOff, 'Напоминать в') && (await bellRequests()) === '',
    `${await foldSummary('Напоминания')}; ${line(bellOff, 'Уведомление')}; ${await bellRequests()}`,
  )
  await unfold('Недавно удалённое')
  check('«Недавно удалённое» пусто, пока ничего не удаляли', has(await screen(), 'Удалённая запись появится здесь'), line(await screen(), 'Пусто'))
  // Раскрытое помнит устройство: список удалённого мешал бы проверкам «машины на экране больше нет».
  await act(`for (const title of ['Напоминания', 'Недавно удалённое']) byText('.fold__btn', title).click()`)
  await sleep(300)
  await unfold('Импорт записей')
  const noCars = await screen()
  check(
    'импорт без машин: «Сначала заведите машину», поля для ответа нет',
    has(noCars, 'Сначала заведите машину') && (await run(`document.querySelector('.import__text') === null`)) === true,
    line(noCars, 'Сначала'),
  )
  const defaultCurrency = await foldSummary('Валюта')
  check('валюта до первой правки — «₽», записи prefs:main ещё нет — Р-17', defaultCurrency === '· ₽', defaultCurrency)

  await unfold('О приложении')
  await unfold('Что где лежит')
  const about = await screen()
  check(
    'в «О приложении» — схема 2 и девять хранилищ, все пусты',
    has(about, 'Версия схемы данных: 2') &&
      ['Машины', 'Записи журнала', 'Точки маршрутов', 'Маршруты', 'Поездки', 'Места', 'Отметки мест', 'Общие настройки', 'Планы'].every(
        // \u042F\u0447\u0435\u0439\u043A\u0438 \u0442\u0430\u0431\u043B\u0438\u0446\u044B innerText \u0440\u0430\u0437\u0434\u0435\u043B\u044F\u0435\u0442 \u0442\u0430\u0431\u0443\u043B\u044F\u0446\u0438\u0435\u0439, \u043F\u0443\u0441\u0442\u0430\u044F \u0442\u0440\u0435\u0442\u044C\u044F \u2014 \u0442\u043E\u0436\u0435.
        (label) => new RegExp(`(?:^|\\n)${label}\\t0\\t*(?:\\n|$)`).test(about),
      ),
    line(about, 'Общие настройки'),
  )
  await unfold('Что нового')
  const news = await screen()
  check('«Что нового» — первая строка о рождении приложения', has(news, 'Первая сборка «Авто»'))
  check(
    '«Что нового» — строка о машинах и журнале',
    has(news, '«Настройки» → «Машины»') && has(news, 'Журнал на главном экране'),
    line(news, 'Журнал'),
  )
  check('«Что нового» — строка об установке на Android', has(news, 'Установка на Android'), line(news, 'Android'))
  check('«Что нового» — строка о расчётах и «Итогах»', has(news, 'Блок «Итоги» над журналом'), line(news, 'Итоги'))
  check('«Что нового» — строка о демо', has(news, 'Демо: «Авто» можно посмотреть'), line(news, 'Демо:'))
  check('«Что нового» — строка об импорте', has(news, 'Импорт из Excel — «Настройки» → «Импорт записей»'), line(news, 'Импорт'))
  check('«Что нового» — строка о маршрутах', has(news, 'Маршруты — новая вкладка внизу'), line(news, 'Маршруты —'))
  check('«Что нового» — строка о парковках', has(news, 'Парковки — ссылкой «Парковки» на вкладке «Маршруты»'), line(news, 'Парковки —'))
  check('«Что нового» — строка о «Вписать минуты» в замере', has(news, 'поездка запишется с отметкой «вручную», а не «замер»'), line(news, 'Вписать минуты'))
  check('«Что нового» — строка о «Планах»', has(news, 'Планы — третья вкладка внизу'), line(news, 'Планы —'))
  check('«Что нового» — строка о регулярных планах', has(news, 'Регулярные планы: у срока плана новая кнопка «Регулярно»'), line(news, 'Регулярные'))
  check('«Что нового» — строка о справке', has(news, 'Справка — «?» в шапке «Главной»'), line(news, 'Справка —'))
  check(
    '«Что нового» — строка о местах и их видах',
    has(news, 'Парковки стали «Местами» — ссылка «Места ›»') && has(news, 'парковка, участок дороги или прочее'),
    line(news, 'Парковки стали'),
  )
  check('«Что нового» — строка о «Без траты»', has(news, 'Планы: «Сделано» теперь можно и без суммы'), line(news, 'без суммы'))
  check('«Что нового» — строка о «Что впереди»', has(news, 'На «Главной» — «Что впереди»'), line(news, 'Что впереди'))
  check('«Что нового» — строка об итоге года', has(news, 'в «Итогах» появится «Год по месяцам»'), line(news, 'Итог года'))
  check('«Что нового» — строка о спрятанной вкладке «Маршруты»', has(news, 'а вход — «Настройки» → «Маршруты и места»'), line(news, 'Маршруты и места'))
  check('«Что нового» — строка о напоминаниях', has(news, 'Напоминания о сроках планов — «Настройки» → «Напоминания»'), line(news, 'Напоминания о'))
  check('«Что нового» — строка о «Недавно удалённом»', has(news, 'Удалённое теперь можно вернуть'), line(news, 'Удалённое теперь'))
  check('«Что нового» — строка о «Спросить ИИ»', has(news, '«Спросить ИИ» — новый значок на «Главной»'), line(news, 'Спросить ИИ'))
  check('«Что нового» — строка о «Рядом»', has(news, 'под «Добавить запись», — «Рядом»'), line(news, '«Рядом»'))
  check('«Что нового» — строка о копии данных',has(news, 'Копия данных — «Настройки» → «Копия данных»'), line(news, 'Копия данных —'))

  // ─ Валюта: «€» кнопкой подсказки, переживает перезагрузку.
  await unfold('Валюта')
  const hints = await run(`[...document.querySelectorAll('[aria-label="Подсказки валюты"] button')].map((el) => el.textContent.trim()).join(' ')`)
  check('подсказки валюты — ₽ € $ zł', hints === '₽ € $ zł', hints)
  await act(`byText('button', '€')?.click()`)
  await sleep(700)
  check('валюта сменилась на «€»', (await foldSummary('Валюта')) === '· €', await foldSummary('Валюта'))
  await reload('document.querySelector(".fold__btn") !== null', 'настройки после перезагрузки')
  await sleep(500)
  const afterReload = await foldSummary('Валюта')
  check('после перезагрузки стоит «€»', afterReload === '· €', afterReload)

  // Своя валюта — свободной строкой, сохраняется по «Сохранить».
  await act(`set(document.querySelector('[name="currency"]'), 'Kč')`)
  await sleep(200)
  await act(`byText('button', 'Сохранить')?.click()`)
  await sleep(700)
  check('своя валюта сохраняется по «Сохранить»', (await foldSummary('Валюта')) === '· Kč', await foldSummary('Валюта'))
  await act(`byText('button', '€')?.click()`)
  await sleep(700)

  check(
    'без настроенной синхронизации приложение в GitHub не ходит',
    github.requests === 0,
    `запросов к GitHub: ${github.requests}`,
  )

}

/**
 * Установленное приложение: адрес запуска, «Рядом», демо и работа без сети.
 * В журнале к этому моменту одна заправка, валюта «$».
 */
async function launchScenario() {
  // ─ Адрес запуска установленного приложения — та же «Главная»: ?app=avto
  // ничего не переключает (Р-22).
  await open(new URL(START_URL, APP).href)
  const launched = await screen()
  check(
    `по ${START_URL} — «Главная» с журналом`,
    has(launched, 'Лукойл') && has(launched, '1 запись'),
    line(launched, 'Лукойл'),
  )

  // Сосед остаётся в общей базе на время демо: там его быть не должно. Дальше он чужой — убирается.
  await nearbyScenario()
  await demoScenario()
  await nearbyBase(`apps.delete('zloty')`)

  // ─ Service worker: без него нет ни офлайна, ни автообновления.
  const worker = await run(`Promise.race([
    navigator.serviceWorker.ready.then((r) => r.active?.state ?? 'нет'),
    new Promise((done) => setTimeout(() => done('не дождался'), 5000)),
  ])`)
  check('service worker встал и активен', worker === 'activated', `состояние ${worker}`)

  // ─ Без сети. Проверяется и то, что страницу отдал работник: иначе при
  // непойманном офлайне проверка прошла бы на обычной загрузке из сети.
  await offline(true)
  await open(`${APP}?offline=1`)
  const cached = await screen()
  const controlled = await run('navigator.serviceWorker.controller !== null')
  check(
    'без сети приложение открывается из кеша',
    has(cached, 'Авто') && controlled === true,
    `работник ${controlled ? 'управляет' : 'не управляет'} страницей`,
  )
  check('без сети журнал на месте: заправка Лукойл', has(cached, 'Лукойл') && has(cached, '1 запись'), line(cached, 'Лукойл'))
  await open(new URL(START_URL, APP).href)
  check(
    `без сети открывается и по ${START_URL}`,
    has(await screen(), 'Лукойл') && (await run('navigator.serviceWorker.controller !== null')) === true,
    line(await screen(), 'Лукойл'),
  )
  await go('/settings')
  const offlineCurrency = await foldSummary('Валюта')
  check('без сети данные на месте: валюта та, что пришла синхронизацией', offlineCurrency === '· $', offlineCurrency)
  await offline(false)
}

/**
 * Копия данных (#56): файл → база стёрта → восстановление из файла. Идёт
 * последним в своей части, после двойного тапа: к этому моменту записи есть во всех хранилищах, а базу «avto»
 * сценарий стирает.
 */
async function backupScenario() {
  const STORES = ['cars', 'entries', 'points', 'routes', 'trips', 'parkings', 'parkingVisits', 'prefs', 'plans']
  const READY = `document.querySelector('.fold__btn') !== null`
  const tap = async (label, wait = 800) => {
    await act(`byText('button', ${JSON.stringify(label)})?.click()`)
    await sleep(wait)
  }
  /** Все хранилища целиком, с метками удаления, — мимо экрана. */
  const dump = () =>
    run(`new Promise((done, fail) => {
      const open = indexedDB.open('avto')
      open.onsuccess = () => {
        const names = ${JSON.stringify(STORES)}
        const tx = open.result.transaction(names)
        const all = names.map((name) => [name, tx.objectStore(name).getAll()])
        tx.oncomplete = () => { open.result.close(); done(Object.fromEntries(all.map(([name, got]) => [name, got.result]))) }
        tx.onerror = () => fail(tx.error)
      }
    })`)
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const counts = (data) => STORES.map((store) => `${store} ${data?.[store]?.length}`).join(', ')
  const total = (data) => STORES.reduce((sum, store) => sum + data[store].length, 0)

  // ─ «Поделиться»: браузер прогона делиться файлами не умеет — подставное меню.
  await go('/settings')
  await run(`(() => {
    window.__shared = []
    window.__cancel = true
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true })
    Object.defineProperty(navigator, 'share', { configurable: true, value: async ({ files }) => {
      if (window.__cancel) throw new DOMException('закрыли меню', 'AbortError')
      window.__shared.push({ name: files[0].name, type: files[0].type, text: await files[0].text() })
    } })
  })()`)
  await go('/')
  await go('/settings')
  await unfold('Копия данных')
  const opened = await screen()
  check(
    'в «Копии данных» — состояние, три кнопки и честная оговорка об удалённом',
    has(opened, 'Копию ещё ни разу не забирали') &&
      has(opened, 'Сохранить копию') &&
      has(opened, 'Поделиться') &&
      has(opened, 'Восстановить из копии') &&
      has(opened, 'Удалённое в приложении копия не вернёт'),
    line(opened, 'Копию ещё'),
  )

  // ─ Узкий телефон: ряд переносится, кнопки под палец, вбок не едет. Соседние
  // разделы, раскрытые прежними шагами, свёрнуты: меряется «Копия данных».
  await act(`
    for (const el of document.querySelectorAll('.fold__btn[aria-expanded="true"]')) {
      if (el.textContent.trim() !== 'Копия данных') el.click()
    }
  `)
  await sleep(400)
  for (const width of [320, 390]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 720, deviceScaleFactor: 1, mobile: true })
    await sleep(300)
    const fit = await run(`(() => {
      const row = [...document.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Сохранить копию').parentElement
      return [...row.querySelectorAll('button')].filter((el) => {
        const box = el.getBoundingClientRect()
        return box.height < 44 || box.left < 0 || box.right > innerWidth || el.scrollWidth > el.clientWidth
      }).map((el) => el.textContent.trim())
        .concat(document.documentElement.scrollWidth > document.documentElement.clientWidth ? ['прокрутка вбок'] : []).join(', ')
    })()`)
    check(`кнопки копии на ширине ${width}: от 44 px, целиком, без прокрутки вбок`, fit === '', String(fit))
  }
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)

  await tap('Поделиться')
  check(
    'меню «Поделиться» закрыли — ни ошибки, ни отметки о копии',
    (await foldSummary('Копия данных')) === '· копии нет' &&
      !has(await screen(), 'Копия отправлена') &&
      !has(await screen(), 'закрыли меню'),
    await foldSummary('Копия данных'),
  )
  await run('window.__cancel = false')
  await tap('Поделиться')
  const shared = await run('window.__shared')
  check(
    '«Поделиться» отдаёт avto-ГГГГ-ММ-ДД.txt текстом, отметка — «файлом сегодня»',
    shared?.length === 1 &&
      /^avto-\d{4}-\d{2}-\d{2}\.txt$/.test(shared[0].name) &&
      shared[0].type === 'text/plain' &&
      has(await screen(), 'Копия отправлена') &&
      (await foldSummary('Копия данных')) === '· файлом сегодня' &&
      (await backupAlarm()) === false,
    `${shared?.[0]?.name}; ${await foldSummary('Копия данных')}`,
  )

  // ─ «Сохранить копию»: двойной тап — один файл, в нём все хранилища и ничего лишнего.
  await catchFiles()
  await act(`const button = byText('button', 'Сохранить копию'); button.click(); button.click()`)
  await waitFor(`window.__files.length > 0`, 'файл копии')
  await sleep(500)
  const files = await run('window.__files')
  const before = await dump()
  check('к копии записи есть во всех хранилищах', STORES.every((store) => before?.[store]?.length > 0), counts(before))
  check('двойной тап по «Сохранить копию» — файл один, avto-ГГГГ-ММ-ДД.json', files?.length === 1 && /^avto-\d{4}-\d{2}-\d{2}\.json$/.test(files[0].name), files?.map((file) => file.name).join(', '))
  const { name, text } = files?.[0] ?? { name: 'нет', text: '{}' }
  const saved = JSON.parse(text)
  check(
    'в файле все хранилища целиком, настроек устройства и токена нет',
    saved.app === 'avto' && same(Object.keys(saved.data ?? {}).sort(), [...STORES].sort()) && STORES.every((store) => same(saved.data[store], before[store])) && !text.includes(GOOD_TOKEN) && !text.includes(REPO),
    `${Object.keys(saved).join(', ')}; ${counts(saved.data)}`,
  )
  check('«Поделиться» и «Сохранить копию» отдают одни и те же данные', same(JSON.parse(shared?.[0]?.text ?? '{}').data, saved.data))

  // ─ Мусор и чужая копия вместо файла: ошибка словами, база цела.
  await restoreFrom('мусор.json', 'это не копия')
  check('мусор вместо файла — ошибка, база цела', has(await screen(), 'Это не JSON') && same(await dump(), before), line(await screen(), 'JSON'))
  await restoreFrom('чужая.json', JSON.stringify({ ...saved, app: 'trapeza' }))
  check('копия другого приложения — ошибка, база цела', has(await screen(), 'Это копия другого приложения') && same(await dump(), before), line(await screen(), 'другого приложения'))

  // ─ База стёрта, как при очистке данных браузера, — и восстановлена из файла.
  const wiped = await run(`new Promise((done) => {
    const drop = indexedDB.deleteDatabase('avto')
    drop.onsuccess = () => done('стёрта')
    drop.onerror = () => done('ошибка')
  })`)
  await reload(READY, 'настройки после очистки базы')
  await sleep(1000)
  const empty = await dump()
  check('база стёрта: записей нет, «копии нет»', wiped === 'стёрта' && total(empty) === 0 && (await foldSummary('Копия данных')) === '· копии нет', counts(empty))
  check('база пуста — вкладок снова две', (await tabsText()) === TWO_TABS, await tabsText())

  await unfold('Копия данных')
  const picked = await act(`
    let asked = false
    field('backup-file').addEventListener('click', (event) => { event.preventDefault(); asked = true }, { once: true })
    byText('button', 'Восстановить из копии').click()
    return asked && field('backup-file').accept.includes('.json') && field('backup-file').accept.includes('.txt')
  `)
  check('«Восстановить из копии» открывает выбор .json и .txt', picked === true)
  await restoreFrom(name, text)
  const after = await dump()
  check(
    'восстановлено всё: записей столько же, те же id и содержимое',
    same(after, before) && has(await screen(), `Загружено записей: ${total(before)}`),
    `${line(await screen(), 'Загружено')}; ${counts(after)}`,
  )
  check('маршруты приехали из файла — вкладка появилась сама, без перезагрузки', (await tabsText()) === ALL_TABS, await tabsText())
  const cars = before.cars.filter((car) => !car.deleted && !car.archived).length
  check('машины видны сразу, без перезагрузки', (await foldSummary('Машины')).startsWith(`· ${cars}`), await foldSummary('Машины'))
  check('поле выбора сброшено: тот же файл выбирается второй раз', (await run(`document.querySelector('[name="backup-file"]').files.length`)) === 0)
  await restoreFrom(name.replace('.json', '.txt'), text)
  check(
    'повторная загрузка, уже .txt, — «Ничего не изменилось»',
    has(await screen(), 'Ничего не изменилось: в файле нет записей новее здешних') && same(await dump(), before),
    line(await screen(), 'Ничего не'),
  )
}

/**
 * Маршруты (Авто-3, задача 6; Р-12…Р-14, Р-24): вкладка, подсказка на
 * пустой, точки с подставленным городом, маршруты с запретом одной точки,
 * пары, замер через перезагрузку и строку на «Главной», поездка вручную
 * с проверкой минут, сравнение пары, правка и удаление поездки, точки и
 * маршрута, замер дольше 12 часов с вписанными минутами («вручную», Р-26)
 * и замер удалённого маршрута. Машина к
 * этому моменту одна — «Солярис 2».
 */
async function routesScenario() {
  const tap = async (label, wait = 500) => {
    await act(`byText('button', ${JSON.stringify(label)})?.click()`)
    await sleep(wait)
  }
  const value = (name) => run(`document.querySelector('[name="${name}"]')?.value ?? null`)
  const selected = (name) =>
    run(`document.querySelector('[name="${name}"]')?.selectedOptions[0]?.textContent.trim() ?? null`)
  const flat = (text) => (text ?? '').replace(/\s+/g, ' ').slice(0, 200)
  const READY = `document.querySelector('.routes .fold__btn') !== null`
  /** Заголовки пар в обзоре — через « | ». */
  const pairs = () => run(`[...document.querySelectorAll('.pair__head .car__name')].map((el) => el.textContent.trim()).join(' | ')`)
  /** Маршруты в сравнении пары — по порядку, через « | ». */
  const ranked = () =>
    run(`[...document.querySelectorAll('.routes > section.block > .fold__head .fold__btn')].map((el) => el.textContent.trim()).join(' | ')`)
  /** Блок маршрута в сравнении пары — выражение на странице. */
  const block = (name) =>
    `[...document.querySelectorAll('.routes > section.block')].find((el) => el.querySelector('.fold__btn')?.textContent.trim() === ${JSON.stringify(name)})`
  const blockText = async (name) => plainSpaces(await run(`${block(name)}?.innerText ?? ''`))
  const tapIn = async (name, label, wait = 500) => {
    await act(`[...(${block(name)}?.querySelectorAll('button') ?? [])].find((el) => el.textContent.trim() === ${JSON.stringify(label)})?.click()`)
    await sleep(wait)
  }
  const openPair = async (title) => {
    await act(`[...document.querySelectorAll('.pair__head')].find((el) => el.querySelector('.car__name')?.textContent.trim() === ${JSON.stringify(title)})?.click()`)
    await sleep(600)
  }
  const openPoint = async (name) => {
    await act(`[...document.querySelectorAll('.routes .car')].find((el) => el.querySelector('.car__name')?.textContent.trim() === ${JSON.stringify(name)})?.click()`)
    await sleep(400)
  }
  const card = () => run(`document.querySelector('.timer')?.innerText ?? ''`)
  const cardButtons = () => run(`[...document.querySelectorAll('.timer button')].map((el) => el.textContent.trim()).join(', ')`)
  /** Сдвигает «Поехал» идущего замера в прошлое — мимо экрана, прямо в настройках устройства. */
  const startedAgo = (ms) =>
    run(`new Promise((done, fail) => {
      const open = indexedDB.open('avto')
      open.onsuccess = () => {
        const base = open.result
        const tx = base.transaction('settings', 'readwrite')
        const store = tx.objectStore('settings')
        const get = store.get('tripTimer')
        get.onsuccess = () => store.put({ key: 'tripTimer', value: { ...get.result.value, startedAt: Date.now() - ${ms} } })
        tx.oncomplete = () => { base.close(); done(true) }
        tx.onerror = () => fail(tx.error)
      }
    })`)
  /** Живых поездок в базе — мимо экрана. */
  const liveTrips = () =>
    run(`new Promise((done) => {
      const open = indexedDB.open('avto')
      open.onsuccess = () => {
        const all = open.result.transaction('trips').objectStore('trips').getAll()
        all.onsuccess = () => { open.result.close(); done(all.result.filter((trip) => !trip.deleted).length) }
      }
    })`)
  /** Последняя живая поездка в базе — мимо экрана. */
  const lastTrip = () =>
    run(`new Promise((done) => {
      const open = indexedDB.open('avto')
      open.onsuccess = () => {
        const all = open.result.transaction('trips').objectStore('trips').getAll()
        all.onsuccess = () => { open.result.close(); done(all.result.filter((trip) => !trip.deleted).sort((a, b) => a.id.localeCompare(b.id)).at(-1) ?? null) }
      }
    })`)
  /** «Поехал» идущего замера — «ГГГГ-ММ-ДД ЧЧ:ММ» по местному времени, из настроек устройства. */
  const timerStarted = () =>
    run(`new Promise((done) => {
      const open = indexedDB.open('avto')
      open.onsuccess = () => {
        const get = open.result.transaction('settings').objectStore('settings').get('tripTimer')
        get.onsuccess = () => {
          open.result.close()
          const at = new Date(get.result.value.startedAt)
          const p = (n) => String(n).padStart(2, '0')
          done(at.getFullYear() + '-' + p(at.getMonth() + 1) + '-' + p(at.getDate()) + ' ' + p(at.getHours()) + ':' + p(at.getMinutes()))
        }
      }
    })`)
  const MINUTE = 60_000

  // ─ Пусто — вкладки нет (Р-38): по старой ссылке экран открывается, и вкладка
  // видна, пока он открыт.
  await go('/routes/parkings')
  check('пустые «Места» по ссылке: вкладка «Маршруты» на это время видна', (await tabsText()) === ALL_TABS, await tabsText())
  await go('/')
  check('ушли, ничего не заведя, — вкладки снова две', (await tabsText()) === TWO_TABS, await tabsText())

  // Вход — из «Настроек»: раздел раскрыт, кнопка под палец, ничего не вылезает.
  const enter = async () => {
    await go('/settings')
    await unfold('Маршруты и места')
    await act(`byText('a', 'Открыть «Маршруты»')?.click()`)
    await waitFor(READY, '«Маршруты» из «Настроек»')
  }
  await go('/settings')
  await unfold('Маршруты и места')
  for (const width of [320, 390]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 720, deviceScaleFactor: 1, mobile: true })
    await sleep(300)
    const box = await run(`(() => {
      const link = [...document.querySelectorAll('a')].find((el) => el.textContent.trim() === 'Открыть «Маршруты»')
      const { left, right, height } = link.getBoundingClientRect()
      return { left, right, height, over: link.scrollWidth - link.clientWidth, edge: document.documentElement.clientWidth }
    })()`)
    check(
      `«Открыть „Маршруты“» на ширине ${width}: от 44 px и целиком`,
      box?.height >= 44 && box.left >= 0 && box.right <= box.edge && box.over <= 0,
      JSON.stringify(box),
    )
  }
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)

  // ─ Вкладка: пусто — подсказка про две точки и маршрут.
  await enter()
  const empty = await screen()
  check(
    '«Настройки» → «Открыть „Маршруты“»: пусто — «сначала две точки, потом маршрут», вкладка видна',
    (await run('location.hash')) === '#/routes' &&
      has(empty, 'Маршрутов пока нет') &&
      has(empty, 'Сначала заведите две точки') &&
      (await tabsText()) === ALL_TABS,
    `${await tabsText()}; ${flat(empty)}`,
  )

  // ─ Завели точку — вкладка осталась; удалили — пропала после ухода, а не на экране.
  await tap('Добавить точку')
  await act(`set(field('point-name'), 'Проба'); set(field('point-city'), 'Псков')`)
  await sleep(200)
  await tap('Сохранить', 800)
  await go('/')
  check('завели точку — на «Главной» вкладок три', (await tabsText()) === ALL_TABS, await tabsText())
  await go('/settings')
  check(
    'вкладка видна — раздела «Маршруты и места» в «Настройках» нет',
    (await act(`return byText('.fold__btn', 'О приложении') !== undefined && byText('.fold__btn', 'Маршруты и места') === undefined`)) === true,
  )
  await go('/')
  // Каждый новый вид панели при запуске — в список: «пусто, потом все три», без «двух» между ними.
  const watcher = await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      window.__tabsSeen = []
      new MutationObserver(() => {
        if (!document.querySelector('.tabs')) return
        const now = ${TABS_TEXT}
        if (window.__tabsSeen.at(-1) !== now) window.__tabsSeen.push(now)
      }).observe(document, { childList: true, subtree: true, characterData: true })
    `,
  })
  await reload()
  check('после перезапуска вкладок три', (await tabsText()) === ALL_TABS, await tabsText())
  await sleep(500)
  const seen = await run('window.__tabsSeen')
  check('при запуске вкладки не прыгают: панель пустая, потом сразу все', seen?.filter((each) => each !== '').join(' | ') === ALL_TABS, JSON.stringify(seen))
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: watcher.identifier })

  await go('/routes')
  await waitFor(READY, 'вкладка «Маршруты»')
  await unfold('Точки')
  await openPoint('Проба')
  await tap('Удалить', 300)
  await tap('Удалить', 800)
  check(
    'удалили последнюю точку — на самом экране вкладка ещё есть',
    has(await screen(), 'Точек пока нет') && (await tabsText()) === ALL_TABS,
    await tabsText(),
  )
  await go('/')
  check('ушли с экрана — вкладок две', (await tabsText()) === TWO_TABS, await tabsText())
  await enter()

  // ─ Точки: имя и город обязательны; город второй — из первой.
  await tap('Добавить точку')
  await tap('Сохранить', 300)
  check('точку без имени и города не сохранить', has(await screen(), 'Впишите имя точки') && has(await screen(), 'Впишите город'))
  await act(`set(field('point-name'), 'Дом'); set(field('point-city'), 'Москва')`)
  await sleep(200)
  await tap('Сохранить', 800)
  await tap('Добавить точку')
  check('город новой точки — из последней заведённой', (await value('point-city')) === 'Москва', await value('point-city'))
  await act(`set(field('point-name'), 'Работа')`)
  await sleep(200)
  await tap('Сохранить', 800)
  check('с двумя точками подсказка зовёт завести маршрут', has(await screen(), 'Точки есть — теперь заведите маршрут'), flat(line(await screen(), 'Точки есть')))

  // ─ Маршрут: откуда и куда — из своих точек; одна точка — нельзя.
  await tap('Добавить маршрут')
  check(
    'в новом маршруте подставлены первые две точки',
    (await selected('route-from')) === 'Дом' && (await selected('route-to')) === 'Работа',
    `${await selected('route-from')} → ${await selected('route-to')}`,
  )
  await act(`choose(field('route-to'), optionByText('route-to', 'Дом')); set(field('route-name'), 'по кругу')`)
  await sleep(200)
  await tap('Сохранить', 400)
  check('«откуда» и «куда» — одна точка: понятная фраза, не сохранено', has(await screen(), '«Откуда» и «куда» — одна точка') && has(await screen(), 'Новый маршрут'))
  await act(`choose(field('route-to'), optionByText('route-to', 'Работа')); set(field('route-name'), 'по МКАД'); set(field('route-link'), 'https://yandex.ru/maps/')`)
  await sleep(200)
  await tap('Сохранить', 800)
  await tap('Добавить маршрут')
  await act(`set(field('route-name'), 'через центр')`)
  await sleep(200)
  await tap('Сохранить', 800)
  await tap('Добавить маршрут')
  await act(`choose(field('route-from'), optionByText('route-from', 'Работа')); choose(field('route-to'), optionByText('route-to', 'Дом')); set(field('route-name'), 'по МКАД')`)
  await sleep(200)
  await tap('Сохранить', 800)
  check('маршруты собраны по парам: «Дом → Работа» и «Работа → Дом» — разные', (await pairs()) === 'Дом → Работа | Работа → Дом', await pairs())
  check('у маршрута без поездок — «поездок нет», а не «0 мин»', has(await screen(), 'поездок нет') && !has(await screen(), '0 мин'), flat(line(await screen(), 'поездок')))

  // ─ Замер: «Поехал» — карточка сверху, второго «Поехал» нет.
  await act(`
    const pair = [...document.querySelectorAll('.pair')].find((el) => el.querySelector('.car__name')?.textContent.trim() === 'Дом → Работа')
    ;[...pair.querySelectorAll('.pair__route')].find((el) => el.textContent.includes('по МКАД'))?.querySelector('button')?.click()
  `)
  await sleep(600)
  check('«Поехал» — карточка замера: маршрут и минуты', has(await card(), 'Замер · Дом → Работа · по МКАД') && has(await card(), '1 мин'), flat(await card()))
  check('пока идёт замер, второго «Поехал» нет', (await act(`return byText('button', 'Поехал') === undefined`)) === true)
  check('в карточке — «Приехал», «Вписать минуты», «Выбросить»', (await cardButtons()) === 'Приехал, Вписать минуты, Выбросить', await cardButtons())

  // Перезагрузка: карточка на месте, минуты — от «Поехал».
  await startedAgo(37 * MINUTE)
  await reload(`document.querySelector('.timer') !== null`, 'карточка замера после перезагрузки')
  check('после перезагрузки карточка на месте, минуты — от «Поехал»', /3[78] мин/.test(await card()), flat(await card()))

  // На «Главной» — строка о замере со ссылкой на «Маршруты».
  await go('/')
  await waitFor(`document.querySelector('.timer-line') !== null`, 'строка о замере на «Главной»')
  const homeLine = plainSpaces(await run(`document.querySelector('.timer-line')?.innerText ?? ''`))
  check(
    'на «Главной» — строка о замере со ссылкой',
    /Идёт замер: Дом → Работа · по МКАД, 3[78] мин в пути/.test(homeLine) && has(homeLine, 'На «Маршруты»'),
    flat(homeLine),
  )
  await act(`byText('a', 'На «Маршруты»')?.click()`)
  await waitFor(READY, 'вкладка «Маршруты» по ссылке')
  await tap('Приехал', 800)
  check('«Приехал» — карточки нет, поездка в базе', (await run(`document.querySelector('.timer') === null`)) === true && (await liveTrips()) === 1, `поездок ${await liveTrips()}`)

  // ─ Пара: поездка замером, вписанная вручную — с проверкой минут.
  await openPair('Дом → Работа')
  check('тап по паре — сравнение пары', (await run('location.hash')).startsWith('#/routes?from='), await run('location.hash'))
  check('замер: медиана с основанием, «все замером»', /3[78] мин — медиана 1 поездки/.test(await blockText('по МКАД')) && has(await blockText('по МКАД'), 'все замером'), flat(await blockText('по МКАД')))

  await tap('Вписать поездку')
  const todayInPage = await run(`(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') })()`)
  check(
    'поездка вручную: сегодня, машина — последней записи',
    (await value('trip-date')) === todayInPage && (await selected('trip-car')) === 'Солярис 2' && has(await screen(), 'Поездка вручную'),
    `${await value('trip-date')}, ${await selected('trip-car')}`,
  )
  await act(`choose(field('trip-route'), optionByText('trip-route', 'Дом → Работа · через центр')); set(field('trip-start'), '07:20'); set(field('trip-minutes'), '0')`)
  await sleep(200)
  await tap('Сохранить', 400)
  check('ноль минут — понятная фраза, поездка не сохранена', has(await screen(), 'Минуты — целое число больше нуля') && has(await screen(), 'Поездка вручную'))
  await act(`set(field('trip-minutes'), '29'); set(field('trip-note'), 'ливень')`)
  await sleep(200)
  await tap('Сохранить', 800)
  check('маршруты пары — по возрастанию медианы: «через центр» сверху', (await ranked()) === 'через центр | по МКАД', await ranked())
  const center = await blockText('через центр')
  check(
    'медиана с основанием, ручные, по часу, будни и выходные',
    has(center, '29 мин — медиана 1 поездки') &&
      has(center, 'вручную — 1 из 1') &&
      has(center, '7 ч\t29 мин\t1 поездка') &&
      has(center, 'Будни\t') &&
      has(center, 'Выходные\t') &&
      has(center, 'поездок нет'),
    flat(center),
  )

  // ─ Поездки маршрута: заметка выделена; тап — правка и удаление.
  await unfold('Поездки')
  const noted = await run(`document.querySelector('.trip--noted')?.innerText ?? ''`)
  check('поездка с заметкой выделена: дата, 07:20, 29 мин, «вручную», «ливень»', ['07:20', '29 мин', 'вручную', 'ливень'].every((part) => has(noted, part)), flat(noted))
  await act(`document.querySelector('.trip')?.click()`)
  await sleep(500)
  check('тап по поездке — форма с её минутами', (await value('trip-minutes')) === '29' && has(await screen(), 'Поездка · вручную'), await value('trip-minutes'))
  await act(`set(field('trip-minutes'), '31')`)
  await sleep(200)
  await tap('Сохранить', 800)
  check('правка поездки видна в медиане', has(await blockText('через центр'), '31 мин — медиана 1 поездки'), flat(await blockText('через центр')))
  await act(`document.querySelector('.trip')?.click()`)
  await sleep(500)
  await tap('Удалить', 300)
  check('удаление поездки спрашивает подтверждение', has(await screen(), `Удалить поездку? ${UNDO_HINT}`))
  await tap('Удалить', 800)
  check('поездка удалена — у маршрута «поездок нет»', has(await blockText('через центр'), 'поездок нет') && (await liveTrips()) === 1, flat(await blockText('через центр')))

  // ─ Точка: новое имя — везде; в маршрутах — не удаляется.
  await tap('‹ Все маршруты')
  await unfold('Точки')
  await openPoint('Дом')
  await act(`set(field('point-name'), 'Дом 2')`)
  await sleep(200)
  await tap('Сохранить', 800)
  check('новое имя точки — во всех парах', (await pairs()) === 'Дом 2 → Работа | Работа → Дом 2', await pairs())
  await openPoint('Дом 2')
  await tap('Удалить', 300)
  check('точка в маршрутах не удаляется: «сначала удалите маршруты: 3»', has(await screen(), 'Сначала удалите маршруты: 3'), flat(line(await screen(), 'маршруты:')))
  await tap('Понятно', 200)
  await tap('Отмена', 400)

  // ─ Маршрут: новое имя, поездки остаются; удаление — вопрос с числом поездок.
  await openPair('Дом 2 → Работа')
  await tapIn('по МКАД', 'Править')
  await act(`set(field('route-name'), 'по МКАД и Ленинскому')`)
  await sleep(200)
  await tap('Сохранить', 800)
  check('новое имя маршрута, поездка на месте', (await ranked()) === 'по МКАД и Ленинскому | через центр' && has(await blockText('по МКАД и Ленинскому'), 'медиана 1 поездки'), await ranked())
  await tapIn('по МКАД и Ленинскому', 'Править')
  await tap('Удалить', 300)
  const ask = await screen()
  check('удаление маршрута: сколько поездок уйдёт, где вернуть', has(ask, 'удалится 1 поездка') && has(ask, UNDO_HINT), flat(line(ask, 'удалится')))
  await tap('Удалить с поездками', 800)
  check('маршрут удалён вместе с поездками', (await ranked()) === 'через центр' && (await liveTrips()) === 0, `${await ranked()}; поездок ${await liveTrips()}`)

  // ─ Замер дольше 12 часов: «Приехал» нет — вписать минуты или выбросить.
  await tapIn('через центр', 'Поехал')
  await startedAgo(13 * 60 * MINUTE)
  await reload(`document.querySelector('.timer') !== null`, 'карточка долгого замера')
  check(
    'замер дольше 12 часов: сказано прямо, «Приехал» нет',
    has(await card(), 'Замер идёт больше 12 часов') && (await cardButtons()) === 'Вписать минуты, Выбросить',
    `${flat(await card())}; ${await cardButtons()}`,
  )
  await tap('Вписать минуты', 300)
  await act(`set(field('timer-minutes'), 'долго')`)
  await sleep(200)
  await tap('Сохранить', 400)
  check('вписанные минуты — текстом: понятная фраза, не сохранено', has(await card(), 'Минуты — целое число больше нуля') && (await liveTrips()) === 0, flat(await card()))

  // Вписанные минуты — по памяти (Р-26): отметка «вручную», выезд — с «Поехал», машина — из карточки.
  const timerCar = await value('timer-car')
  const started = await timerStarted()
  await act(`set(field('timer-minutes'), '45')`)
  await sleep(200)
  await tap('Сохранить', 800)
  const typed = await lastTrip()
  check(
    '«Вписать минуты» — поездка «вручную»: 45 мин, выезд с «Поехал», машина из карточки',
    (await run(`document.querySelector('.timer') === null`)) === true &&
      (await liveTrips()) === 1 &&
      typed?.source === 'manual' &&
      typed?.minutes === 45 &&
      `${typed?.date} ${typed?.start}` === started &&
      Boolean(timerCar) &&
      typed?.carId === timerCar,
    `${JSON.stringify(typed)}; выезд ${started}; машина ${timerCar}`,
  )
  const typedBlock = await blockText('через центр')
  check(
    'в сравнении пары вписанная поездка — среди ручных: «вручную — 1 из 1»',
    has(typedBlock, '45 мин — медиана 1 поездки') && has(typedBlock, 'вручную — 1 из 1'),
    flat(typedBlock),
  )
  await unfold('Поездки')
  const typedRow = await run(`document.querySelector('.trip')?.innerText ?? ''`)
  check('в списке поездок — отметка «вручную», а не «замер»', has(typedRow, 'вручную') && !has(typedRow, 'замер'), flat(typedRow))

  // «Выбросить» — ничего не пишется.
  await tapIn('через центр', 'Поехал')
  await tap('Выбросить', 600)
  check('«Выбросить» — карточки нет, новой поездки нет', (await run(`document.querySelector('.timer') === null`)) === true && (await liveTrips()) === 1)

  // ─ Маршрут замера удалён — карточка говорит об этом, остаётся «Выбросить».
  await tapIn('через центр', 'Поехал')
  await tapIn('через центр', 'Править')
  await tap('Удалить', 300)
  await tap('Удалить с поездками', 800)
  check(
    'маршрут замера удалён: «Маршрут удалён», только «Выбросить»',
    has(await card(), 'Маршрут удалён') && (await cardButtons()) === 'Выбросить' && has(await screen(), 'У этой пары точек маршрутов нет'),
    `${flat(await card())}; ${await cardButtons()}`,
  )
  await tap('Выбросить', 600)
  await tap('‹ Все маршруты')
  check('замера нет, в обзоре осталась пара «Работа → Дом 2»', (await run(`document.querySelector('.timer') === null`)) === true && (await pairs()) === 'Работа → Дом 2', await pairs())
}

/**
 * Парковки (Авто-3, задача 6, #21; Р-16, Р-24): ссылка с «Маршрутов» и назад,
 * подсказка на пустом, места с подставленным городом и точкой, по городу,
 * отметки с проверкой минут, доли, по часу и дню недели, медиана минут,
 * правка и удаление отметки и места, точка у места не удаляется, точка
 * места удалена на другом устройстве, свёрнутое помнится. К этому моменту
 * точки — «Дом 2» и «Работа», маршрут — «Работа → Дом 2 · по МКАД».
 */
async function parkingsScenario() {
  const tap = async (label, wait = 500) => {
    await act(`byText('button', ${JSON.stringify(label)})?.click()`)
    await sleep(wait)
  }
  const value = (name) => run(`document.querySelector('[name="${name}"]')?.value ?? null`)
  const selected = (name) =>
    run(`document.querySelector('[name="${name}"]')?.selectedOptions[0]?.textContent.trim() ?? null`)
  const flat = (text) => (text ?? '').replace(/\s+/g, ' ').slice(0, 240)
  const READY = `document.querySelector('.parkings .row') !== null`
  /** Заголовки блоков экрана — через « | ». */
  const folds = () => run(`[...document.querySelectorAll('.parkings .fold__btn')].map((el) => el.textContent.trim()).join(' | ')`)
  /** Строка места в списке — выражение на странице. */
  const place = (where) =>
    `[...document.querySelectorAll('.parking')].find((el) => el.querySelector('.car__name')?.textContent.trim() === ${JSON.stringify(where)})`
  const placeText = (where) => run(`${place(where)}?.innerText ?? ''`)
  const openPlace = async (where) => {
    await act(`${place(where)}?.querySelector('.parking__open')?.click()`)
    await sleep(600)
  }
  const markAt = async (where) => {
    await act(`${place(where)}?.querySelector('.btn')?.click()`)
    await sleep(500)
  }
  /** Живых отметок в базе — мимо экрана. */
  const liveVisits = () =>
    run(`new Promise((done) => {
      const open = indexedDB.open('avto')
      open.onsuccess = () => {
        const all = open.result.transaction('parkingVisits').objectStore('parkingVisits').getAll()
        all.onsuccess = () => { open.result.close(); done(all.result.filter((visit) => !visit.deleted).length) }
      }
    })`)
  /** Точку удалили на другом устройстве: метка `deleted` — мимо экрана. */
  const deletePointElsewhere = (name) =>
    run(`new Promise((done, fail) => {
      const open = indexedDB.open('avto')
      open.onsuccess = () => {
        const base = open.result
        const tx = base.transaction('points', 'readwrite')
        const store = tx.objectStore('points')
        const all = store.getAll()
        all.onsuccess = () => {
          const point = all.result.find((each) => each.name === ${JSON.stringify(name)})
          store.put({ ...point, deleted: true })
        }
        tx.oncomplete = () => { base.close(); done(true) }
        tx.onerror = () => fail(tx.error)
      }
    })`)
  const todayInPage = await run(`(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') })()`)
  const weekdayInPage = await run(`['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'][new Date().getDay()]`)

  /** Кнопки группы с выбранной — «сразу*, с трудом, мест нет». */
  const group = (label) =>
    run(`[...document.querySelectorAll('[aria-label="${label}"] button')].map((el) => el.textContent.trim() + (el.getAttribute('aria-pressed') === 'true' ? '*' : '')).join(', ')`)

  // ─ Ссылка с «Маршрутов»; отдельной вкладки нет; пусто — подсказка.
  await go('/routes')
  await waitFor(`document.querySelector('.routes .fold__btn') !== null`, 'вкладка «Маршруты»')
  check(
    'на «Маршрутах» — ссылка «Места ›», «Парковок ›» нет',
    (await act(`return byText('a', 'Места ›') !== undefined && byText('a', 'Парковки ›') === undefined`)) === true,
  )
  await act(`byText('a', 'Места ›')?.click()`)
  await waitFor(READY, 'экран мест')
  const empty = await screen()
  const tabs = await tabsText()
  check(
    'экран «Места» по ссылке: пусто — подсказка о трёх видах мест и отметках, вкладки внизу нет',
    (await run('location.hash')) === '#/routes/parkings' &&
      (await run(`document.querySelector('h1')?.textContent.trim()`)) === 'Места' &&
      has(empty, 'Мест пока нет') &&
      has(empty, 'Сначала заведите место') &&
      ['парковка', 'участок дороги', 'прочее'].every((kind) => has(empty, kind)) &&
      has(empty, 'Потом ставьте отметки') &&
      tabs === ALL_TABS,
    `${await run('location.hash')}; ${tabs}; ${flat(empty)}`,
  )
  await act(`byText('a', '‹ Маршруты')?.click()`)
  await sleep(600)
  check('«‹ Маршруты» — назад на «Маршруты»', (await run('location.hash')) === '#/routes', await run('location.hash'))
  await act(`byText('a', 'Места ›')?.click()`)
  await waitFor(READY, 'экран мест ещё раз')

  // ─ Место: «где» и город обязательны; город — из последней точки, потом — из последнего места.
  await tap('Добавить место')
  check('город первого места — из последней точки', (await value('parking-city')) === 'Москва', await value('parking-city'))
  check('у нового места «Вид» — три кнопки, выбрана «парковка»', (await group('Вид места')) === 'парковка*, участок дороги, прочее', await group('Вид места'))
  await tap('Сохранить', 300)
  check('место без «где» не сохранить', has(await screen(), 'Впишите, где место') && has(await screen(), 'Новое место'))
  await act(`set(field('parking-where'), 'вдоль забора'); choose(field('parking-point'), optionByText('parking-point', 'Работа')); set(field('parking-price'), 'бесплатно'); set(field('parking-link'), 'https://yandex.ru/maps/')`)
  await sleep(200)
  await tap('Сохранить', 800)
  await tap('Добавить место')
  check('город следующего места — из последнего места', (await value('parking-city')) === 'Москва', await value('parking-city'))
  await act(`set(field('parking-where'), 'у вокзала'); set(field('parking-city'), 'Тверь')`)
  await sleep(200)
  await tap('Сохранить', 800)
  check('места собраны по городу', (await folds()) === 'Москва | Тверь', await folds())
  const fence = await placeText('вдоль забора')
  check(
    'у места с точкой — вид, имя точки и цена; отметок нет — «отметок нет», а не «0 %»',
    has(fence, 'парковка · у точки «Работа» · бесплатно') && has(fence, 'отметок нет') && !has(fence, '%'),
    flat(fence),
  )

  // ─ Отметка: «Отметить» у места — место подставлено, дата — сегодня, время — сейчас.
  await markAt('вдоль забора')
  check(
    'отметка у места: место подставлено, сегодня, время — сейчас',
    (await selected('visit-place')) === 'вдоль забора · Москва' &&
      (await value('visit-date')) === todayInPage &&
      /^\d\d:\d\d$/.test((await value('visit-time')) ?? ''),
    `${await selected('visit-place')}, ${await value('visit-date')}, ${await value('visit-time')}`,
  )
  await tap('Сохранить', 300)
  check('без результата отметку не сохранить', has(await screen(), 'Отметьте, как встали') && has(await screen(), 'Новая отметка'))
  await tap('сразу', 200)
  check('результат — одной кнопкой из трёх', (await group('Как встали')) === 'сразу*, с трудом, мест нет', await group('Как встали'))
  await act(`set(field('visit-minutes'), '-3')`)
  await sleep(200)
  await tap('Сохранить', 400)
  check('минус в минутах поиска — понятная фраза, не сохранено', has(await screen(), 'Минуты поиска — целое число от 0') && (await liveVisits()) === 0)
  await act(`set(field('visit-minutes'), 'долго')`)
  await sleep(200)
  await tap('Сохранить', 400)
  check('текст в минутах поиска — понятная фраза, не сохранено', has(await screen(), 'Минуты поиска — целое число от 0') && (await liveVisits()) === 0)
  await act(`set(field('visit-minutes'), '0'); set(field('visit-time'), '08:10')`)
  await sleep(200)
  await tap('Сохранить', 800)

  // Общая «Отметить» — место последней отметки.
  await tap('Отметить')
  check('общая «Отметить» — место последней отметки', (await selected('visit-place')) === 'вдоль забора · Москва', await selected('visit-place'))
  await tap('с трудом', 200)
  await act(`set(field('visit-time'), '08:40'); set(field('visit-minutes'), '7')`)
  await sleep(200)
  await tap('Сохранить', 800)
  await tap('Отметить')
  await tap('мест нет', 200)
  await act(`set(field('visit-time'), '18:20'); set(field('visit-note'), 'ярмарка')`)
  await sleep(200)
  await tap('Сохранить', 800)
  check('три отметки в базе', (await liveVisits()) === 3, `отметок ${await liveVisits()}`)

  // ─ Место: доли, по часу и дню недели, медиана минут с основанием.
  await openPlace('вдоль забора')
  check('тап по месту — его экран', (await run('location.hash')).startsWith('#/routes/parkings?place='), await run('location.hash'))
  let view = await screen()
  check(
    'доли с числом отметок; медиана минут — без отметки без минут',
    has(view, 'сразу 33 %, с трудом 33 %, мест нет 33 % — по 3 отметкам') &&
      has(view, 'Поиск: 4 мин — медиана 2 отметок') &&
      has(view, 'без минут — 1 из 3'),
    flat(view),
  )
  check(
    'по часу — только часы с отметками, с числом отметок',
    has(view, '8 ч\t50 %\t50 %\t0 %\t2 отметки') && has(view, '18 ч\t0 %\t0 %\t100 %\t1 отметка') && !has(view, '9 ч\t'),
    flat(line(view, ' ч\t')),
  )
  check('по дню недели — только дни с отметками', has(view, `${weekdayInPage}\t33 %\t33 %\t33 %\t3 отметки`), flat(line(view, `${weekdayInPage}\t`)))
  const noted = await run(`document.querySelector('.visit--noted')?.innerText ?? ''`)
  check('отметка с заметкой выделена: время, результат, заметка', ['18:20', 'мест нет', 'ярмарка'].every((part) => has(noted, part)), flat(noted))
  check('ноль минут в списке — «встал без поиска»', has(view, 'встал без поиска') && has(view, '7 мин поиска'), flat(line(view, 'поиска')))

  // ─ Свёрнутое помнится после перезагрузки.
  await act(`byText('button', 'Когда проще встать')?.click()`)
  await sleep(400)
  await reload(`document.querySelector('.parkings .fold__btn') !== null`, 'место после перезагрузки')
  await sleep(500)
  check(
    'свёрнутый блок места после перезагрузки свёрнут',
    (await run(`[...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === 'Когда проще встать')?.getAttribute('aria-expanded')`)) === 'false' &&
      !has(await screen(), 'По часу'),
  )
  await unfold('Когда проще встать')

  // ─ Отметка: тап — правка; удаление — с вопросом.
  await act(`document.querySelector('.visit--noted')?.click()`)
  await sleep(500)
  check('тап по отметке — форма с её данными', has(await screen(), 'Отметка') && (await value('visit-note')) === 'ярмарка' && (await value('visit-time')) === '18:20', await value('visit-note'))
  await act(`set(field('visit-minutes'), '15')`)
  await sleep(200)
  await tap('Сохранить', 800)
  view = await screen()
  check('правка отметки видна в медиане; без минут не осталось', has(view, 'Поиск: 7 мин — медиана 3 отметок') && !has(view, 'без минут —'), flat(line(view, 'Поиск')))
  await act(`document.querySelector('.visit--noted')?.click()`)
  await sleep(500)
  await tap('Удалить', 300)
  check('удаление отметки спрашивает подтверждение', has(await screen(), `Удалить отметку? ${UNDO_HINT}`))
  await tap('Удалить', 800)
  check('отметка удалена — по 2 отметкам', has(await screen(), '— по 2 отметкам') && (await liveVisits()) === 2, flat(line(await screen(), 'по 2')))

  // ─ Место: правка — отметки остаются.
  await tap('Править')
  await act(`set(field('parking-where'), 'вдоль забора у работы')`)
  await sleep(200)
  await tap('Сохранить', 800)
  check(
    'новое имя места, отметки на месте',
    (await run(`document.querySelector('.parkings h2')?.textContent.trim() ?? ''`)) === 'вдоль забора у работы' && has(await screen(), '— по 2 отметкам'),
    await run(`document.querySelector('.parkings h2')?.textContent.trim() ?? ''`),
  )

  // ─ Точка у места не удаляется — фраза называет и маршруты, и места.
  await go('/routes')
  await waitFor(`document.querySelector('.routes .fold__btn') !== null`, 'вкладка «Маршруты»')
  await unfold('Точки')
  await act(`[...document.querySelectorAll('.routes .car')].find((el) => el.querySelector('.car__name')?.textContent.trim() === 'Работа')?.click()`)
  await sleep(400)
  await tap('Удалить', 300)
  check(
    'точка в маршрутах и у мест не удаляется: «сначала удалите маршруты: 1 и уберите точку у мест: 1»',
    has(await screen(), 'Сначала удалите маршруты: 1 и уберите точку у мест: 1'),
    flat(line(await screen(), 'Сначала')),
  )
  await tap('Понятно', 200)
  await tap('Отмена', 400)

  // ─ Точку места удалили на другом устройстве — место остаётся, «точка не найдена».
  await tap('Добавить точку')
  await act(`set(field('point-name'), 'Вокзал'); set(field('point-city'), 'Тверь')`)
  await sleep(200)
  await tap('Сохранить', 800)
  await act(`byText('a', 'Места ›')?.click()`)
  await waitFor(READY, 'экран мест')
  await openPlace('у вокзала')
  await tap('Отметить')
  await tap('сразу', 200)
  await tap('Сохранить', 800)
  await tap('Править')
  await act(`choose(field('parking-point'), optionByText('parking-point', 'Вокзал'))`)
  await sleep(200)
  await tap('Сохранить', 800)
  await deletePointElsewhere('Вокзал')
  await reload(`document.querySelector('.parkings h2') !== null`, 'место после удаления точки')
  await sleep(500)
  check(
    'точка места удалена на другом устройстве: место на месте, «точка не найдена», отметка цела',
    has(await screen(), 'Тверь · точка не найдена') && has(await screen(), '— по 1 отметке'),
    flat(line(await screen(), 'Тверь')),
  )

  // ─ Удаление места с отметками — вопрос с числом; уходят и место, и отметки.
  await tap('‹ Все места')
  await openPlace('вдоль забора у работы')
  await tap('Править')
  await tap('Удалить', 300)
  check('удаление места: сколько отметок уйдёт, где вернуть', has(await screen(), 'удалятся 2 отметки') && has(await screen(), UNDO_HINT), flat(line(await screen(), 'удалятся')))
  await tap('Удалить с отметками', 800)
  check(
    'место удалено вместе с отметками, экран — список мест',
    (await run('location.hash')) === '#/routes/parkings' && (await folds()) === 'Тверь' && (await liveVisits()) === 1,
    `${await run('location.hash')}; ${await folds()}; отметок ${await liveVisits()}`,
  )

  // ─ Участок дороги (#42, Р-31): свои подписи кнопок, минут и итога.
  const road = 'съезд на Волоколамку'
  await tap('Добавить место')
  await tap('участок дороги', 200)
  check('вид места — кнопкой', (await group('Вид места')) === 'парковка, участок дороги*, прочее', await group('Вид места'))
  await act(`set(field('parking-where'), ${JSON.stringify(road)}); set(field('parking-city'), 'Москва')`)
  await sleep(200)
  await tap('Сохранить', 800)
  check('в списке у участка виден вид', has(await placeText(road), 'участок дороги') && has(await placeText(road), 'отметок нет'), flat(await placeText(road)))

  await markAt(road)
  check(
    'отметка участка: «свободно, плотно, стоим» и «Минут проезда»',
    (await group('Как проехали')) === 'свободно, плотно, стоим' && has(await screen(), 'Минут проезда'),
    await group('Как проехали'),
  )
  await tap('Сохранить', 300)
  check('без результата не сохранить — словами участка', has(await screen(), 'Отметьте, как проехали: свободно, плотно или стоим'), flat(line(await screen(), 'Отметьте')))
  await tap('плотно', 200)
  await act(`set(field('visit-time'), '08:30'); set(field('visit-minutes'), '12')`)
  await sleep(200)
  await tap('Сохранить', 800)

  // Смена места другого вида — подписи меняются, выбор сбрасывается.
  await tap('Отметить')
  check('общая «Отметить» — участок последней отметки', (await selected('visit-place')) === `${road} · Москва`, await selected('visit-place'))
  await tap('стоим', 200)
  await act(`choose(field('visit-place'), optionByText('visit-place', 'у вокзала · Тверь'))`)
  await sleep(300)
  check('место другого вида: кнопки парковки, выбор сброшен', (await group('Как встали')) === 'сразу, с трудом, мест нет', await group('Как встали'))
  await act(`choose(field('visit-place'), optionByText('visit-place', ${JSON.stringify(`${road} · Москва`)}))`)
  await sleep(300)
  await tap('стоим', 200)
  await act(`set(field('visit-time'), '18:10')`)
  await sleep(200)
  await tap('Сохранить', 800)

  await openPlace(road)
  view = await screen()
  check(
    'участок: «Когда проще проехать», доли словами участка, медиана минут проезда с «без минут»',
    (await folds()) === 'Когда проще проехать | Отметки' &&
      has(view, 'свободно 0 %, плотно 50 %, стоим 50 % — по 2 отметкам') &&
      has(view, 'Проезд: 12 мин — медиана 1 отметки') &&
      has(view, 'без минут — 1 из 2') &&
      has(view, 'свободно\tплотно\tстоим'),
    `${await folds()}; ${flat(view)}`,
  )
  check('в списке отметок — «плотно», «12 мин проезда»', has(view, 'плотно') && has(view, '12 мин проезда'), flat(line(view, 'проезда')))

  // Правка вида — отметки остаются и показываются словами нового вида.
  await tap('Править')
  await tap('прочее', 200)
  await tap('Сохранить', 800)
  view = await screen()
  check(
    'вид сменили на «прочее»: «Когда проще», «легко / с трудом / никак», «12 мин ушло», отметки на месте',
    (await folds()) === 'Когда проще | Отметки' &&
      has(view, 'легко 0 %, с трудом 50 %, никак 50 % — по 2 отметкам') &&
      has(view, '12 мин ушло') &&
      (await liveVisits()) === 3,
    `${await folds()}; ${flat(view)}`,
  )

  // Убрать за собой: дальше сценарии ждут одно место в Твери с одной отметкой.
  await tap('Править')
  await tap('Удалить', 300)
  await tap('Удалить с отметками', 800)
  check('участок удалён с отметками', (await folds()) === 'Тверь' && (await liveVisits()) === 1, `${await folds()}; отметок ${await liveVisits()}`)
}

/**
 * Планы (#34, Р-28): третья вкладка, подсказка на пустой, план с машиной
 * по умолчанию, «по» раньше «с» — не сохранить, порядок и пометки, ориентир
 * по пробегу с последним пробегом журнала, строка «пора» и «Что впереди» на
 * «Главной», расчётная дата и «пора по пробегу» (#61, Р-36), «Проверьте
 * одометр» и смена дня на открытом экране (#79, Р-42),
 * правка и удаление, «Сделано» с отменой и с сохранением, свёрнутое
 * «Сделано» помнится. Машина к этому моменту одна — «Солярис 2», в журнале
 * одна заправка сегодня с пробегом 10 000 км. Записи из «Сделано»
 * в конце удаляются: дальше сценарий ждёт в журнале одну запись. Там же —
 * «Без траты», «Вернуть в планы» и вид записи «Прочее» (#57, Р-34).
 */
async function plansScenario() {
  const tap = async (label, wait = 500) => {
    await act(`byText('button', ${JSON.stringify(label)})?.click()`)
    await sleep(wait)
  }
  const value = (name) => run(`document.querySelector('[name="${name}"]')?.value ?? null`)
  const selected = (name) =>
    run(`document.querySelector('[name="${name}"]')?.selectedOptions[0]?.textContent.trim() ?? null`)
  const pressed = (group) =>
    run(`document.querySelector('[aria-label="${group}"] [aria-pressed="true"]')?.textContent.trim() ?? null`)
  const plain = async () => (await screen()).replace(/[  ]/g, ' ')
  const flat = (text) => (text ?? '').replace(/\s+/g, ' ').slice(0, 240)
  const READY = `document.querySelector('.plans .home-empty, .plans .plans__add') !== null`
  /** День от сегодняшнего в странице, ГГГГ-ММ-ДД. */
  const dayInPage = (offset) =>
    run(`(() => { const d = new Date(); d.setDate(d.getDate() + ${offset}); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') })()`)
  const shown = (date) => date.split('-').reverse().join('.')
  /** Несделанные планы в списке — по порядку, через « | ». */
  const order = () => run(`[...document.querySelectorAll('.plan .car__name')].map((el) => el.textContent.trim()).join(' | ')`)
  const row = (what) =>
    `[...document.querySelectorAll('.plan')].find((el) => el.querySelector('.car__name')?.textContent.trim() === ${JSON.stringify(what)})`
  const rowText = (what) => run(`${row(what)}?.innerText.replace(/[\\u00A0\\u202F]/g, ' ') ?? ''`)
  const openPlan = async (what) => {
    await act(`${row(what)}?.querySelector('.plan__open')?.click()`)
    await sleep(500)
  }
  const donePlan = async (what) => {
    await act(`[...(${row(what)}?.querySelectorAll('button') ?? [])].find((el) => el.textContent.trim() === 'Сделано')?.click()`)
    await sleep(500)
  }
  /** Планы в базе — мимо экрана: живые, с «что», датой «сделано» и записью. */
  const plansInBase = () =>
    run(`new Promise((done) => {
      const open = indexedDB.open('avto')
      open.onsuccess = () => {
        const all = open.result.transaction('plans').objectStore('plans').getAll()
        all.onsuccess = () => { open.result.close(); done(all.result.filter((plan) => !plan.deleted)) }
      }
    })`)
  const entryInBase = (id) =>
    run(`new Promise((done) => {
      const open = indexedDB.open('avto')
      open.onsuccess = () => {
        const get = open.result.transaction('entries').objectStore('entries').get(${JSON.stringify(id)})
        get.onsuccess = () => { open.result.close(); done(get.result ?? null) }
      }
    })`)
  const addPlan = async (fields) => {
    await tap('Добавить план')
    await act(`set(field('plan-what'), ${JSON.stringify(fields.what)})`)
    await sleep(100)
    if (fields.term) await tap(fields.term, 200)
    const sets = []
    if (fields.date) sets.push(`set(field('plan-date'), ${JSON.stringify(fields.date)})`)
    if (fields.until) sets.push(`set(field('plan-until'), ${JSON.stringify(fields.until)})`)
    if (fields.odometer) sets.push(`set(field('plan-odometer'), ${JSON.stringify(fields.odometer)})`)
    if (fields.note) sets.push(`set(field('plan-note'), ${JSON.stringify(fields.note)})`)
    if (sets.length > 0) await act(sets.join('; '))
    await sleep(200)
    await tap('Сохранить', 800)
  }

  const today = await dayInPage(0)

  // ─ Пусто: на «Главной» строки нет, на «Планах» — подсказка.
  await go('/')
  await waitFor(HOME_READY, 'главный экран перед планами')
  check('без планов на «Главной» строки о планах нет', (await run(`document.querySelector('.plans-line') === null`)) === true)
  await act(`[...document.querySelectorAll('.tab')].find((el) => el.textContent.trim() === 'Планы')?.click()`)
  await waitFor(READY, 'вкладка «Планы»')
  const empty = await screen()
  check(
    'вкладка «Планы»: пусто — подсказка, что сюда писать, и «Добавить план»',
    (await run('location.hash')) === '#/plans' &&
      has(empty, 'Планов пока нет') &&
      has(empty, 'совет мастера') &&
      has(empty, '«Регулярно»') &&
      has(empty, 'Добавить план'),
    flat(empty),
  )

  // ─ Новый план: машина подставлена, без срока; «что сделать» обязательно.
  await tap('Добавить план')
  check(
    'новый план: машина — как в журнале, срок — «Без срока»',
    (await selected('plan-car')) === 'Солярис 2' && (await pressed('Срок')) === 'Без срока' && has(await screen(), 'Новый план'),
    `${await selected('plan-car')}, ${await pressed('Срок')}`,
  )
  await tap('Сохранить', 300)
  check('план без «что сделать» не сохранить', has(await screen(), 'Впишите, что сделать') && has(await screen(), 'Новый план'))

  // «С… по…»: «с» подставлено сегодня; «по» раньше «с» — понятная фраза.
  await act(`set(field('plan-what'), 'заменить колодки')`)
  await sleep(100)
  await tap('С… по…', 300)
  check('«С… по…» — «с» подставлено сегодня, «по» пусто', (await value('plan-date')) === today && (await value('plan-until')) === '', `${await value('plan-date')} – ${await value('plan-until')}`)
  await act(`set(field('plan-until'), ${JSON.stringify(await dayInPage(-1))})`)
  await sleep(200)
  await tap('Сохранить', 400)
  check(
    '«по» раньше «с» — понятная фраза, план не сохранён',
    has(await screen(), '«По» раньше, чем «с»') && has(await screen(), 'Новый план') && (await plansInBase()).length === 0,
    flat(line(await screen(), '«По»')),
  )
  await act(`set(field('plan-until'), ${JSON.stringify(await dayInPage(10))})`)
  await sleep(200)
  await tap('Сохранить', 800)

  await addPlan({ what: 'ТО-2', term: 'К дате', date: await dayInPage(30) })
  await addPlan({ what: 'заменить ремень ГРМ', odometer: '120 000', note: 'совет мастера' })
  await addPlan({ what: 'поменять щётки', term: 'К дате', date: await dayInPage(-3) })

  // ─ Порядок: пришедшие сверху (просроченный, «пора»), дальше по сроку, внизу без срока.
  check(
    'порядок: просроченный, «пора», со сроком впереди, без срока',
    (await order()) === 'поменять щётки | заменить колодки | ТО-2 | заменить ремень ГРМ',
    await order(),
  )
  const states = await run(`[...document.querySelectorAll('.plan__state')].map((el) => el.textContent.trim()).join(', ')`)
  check('пометки — «просрочено» и «пора» только у пришедших', states === 'просрочено, пора', states)
  const range = await rowText('заменить колодки')
  check(
    'у плана — имя машины и срок «с… по…»',
    has(range, `Солярис 2 · с ${shown(today)} по ${shown(await dayInPage(10))}`),
    flat(range),
  )
  const belt = await rowText('заменить ремень ГРМ')
  check(
    'ориентир по пробегу — рядом последний пробег журнала: «к 120 000 км · сейчас 10 000 км (дд.мм)»',
    has(belt, `к 120 000 км · сейчас 10 000 км (${shown(today).slice(0, 5)})`) && has(belt, 'без срока') && has(belt, 'совет мастера'),
    flat(belt),
  )
  check('показание одно — вместо даты причина', has(belt, 'дата появится, когда будет три показания за месяц'), flat(belt))
  const service = await rowText('ТО-2')
  check('у срока впереди — «через 30 дней»', has(service, `срок ${shown(await dayInPage(30))} · через 30 дней`), flat(service))

  // ─ «Главная»: строка «пора» и «Что впереди», нажимаются целиком — на «Планы».
  const homeLine = async () => {
    await go('/')
    await waitFor(`document.querySelector('.plans-line') !== null`, 'строка о планах на «Главной»')
    return (await run(`document.querySelector('.plans-line')?.innerText ?? ''`)).replace(/[  ]/g, ' ')
  }
  const dueLine = await homeLine()
  check('на «Главной» — «Планы: пора — 2» со ссылкой', has(dueLine, 'Планы: пора — 2') && has(dueLine, 'На «Планы»'), flat(dueLine))
  check('под ней — «Что впереди: ТО-2 — через 30 дней»', has(dueLine, 'Что впереди: ТО-2 — через 30 дней'), flat(dueLine))
  await act(`document.querySelector('.plans-line')?.click()`)
  await waitFor(READY, '«Планы» по ссылке с «Главной»')
  check('ссылка ведёт на «Планы»', (await run('location.hash')) === '#/plans', await run('location.hash'))

  // ─ Темп езды (#61, Р-36): ещё два показания — и у ориентира расчётная дата с
  // основанием. Пробег в журнале дошёл до ориентира — «пора по пробегу».
  const paceIds = ['01JPACE0000000000000000001', '01JPACE0000000000000000002']
  /** Показания для темпа — мимо экрана: 50 км в день до сегодняшних 10 000 км. */
  const putPace = async (deleted) => {
    const { carId } = (await plansInBase())[0]
    const records = await Promise.all(
      [
        [-40, 8000],
        [-20, 9000],
      ].map(async ([offset, odometer], i) => ({
        id: paceIds[i],
        updatedAt: new Date().toISOString(),
        carId,
        kind: 'wash',
        date: await dayInPage(offset),
        amount: 500,
        odometer,
        ...(deleted ? { deleted: true } : {}),
      })),
    )
    await run(`new Promise((done) => {
      const open = indexedDB.open('avto')
      open.onsuccess = () => {
        const tx = open.result.transaction('entries', 'readwrite')
        for (const record of ${JSON.stringify(records)}) tx.objectStore('entries').put(record)
        tx.oncomplete = () => { open.result.close(); done(true) }
      }
    })`)
  }
  await addPlan({ what: 'сменить свечи', odometer: '10 500' })
  await putPace(false)
  // Записаны мимо экрана: «Планы» перечитают журнал, когда откроются заново.
  await homeLine()
  await go('/plans')
  await waitFor(READY, '«Планы» с темпом')
  const plugs = await rowText('сменить свечи')
  const paceFrom = shown(await dayInPage(-40))
  check(
    'темп есть — у ориентира расчётная дата и основание',
    has(plugs, 'к 10 500 км · сейчас около 10 000 км · примерно через неделю') &&
      has(plugs, `по 3 показаниям с ${paceFrom.slice(6) === today.slice(0, 4) ? paceFrom.slice(0, 5) : paceFrom}, 50 км в день`),
    flat(plugs),
  )
  const soonLine = await homeLine()
  check('на «Главной» — примерная дата ближайшим', has(soonLine, 'Что впереди: сменить свечи — примерно через неделю · ТО-2 — через 30 дней'), flat(soonLine))

  // ─ Полночь (#79): экран открыт, день сменился — он пересчитывается сам. Завтра
  // план «заменить фильтр» по расчёту уже проехан (Р-42): просьба проверить
  // одометр — своей строкой, а два ближайших плана — на месте.
  await go('/plans')
  await waitFor(READY, '«Планы» перед сменой дня')
  await addPlan({ what: 'заменить фильтр', odometer: '10 010' })
  const eveLine = await homeLine()
  check(
    'до полуночи — план на завтра в «Что впереди», одометр проверять не просят',
    has(eveLine, 'Что впереди: заменить фильтр — примерно завтра · сменить свечи — примерно через неделю') && !has(eveLine, 'Проверьте одометр'),
    flat(eveLine),
  )
  /** Часы страницы — на `days` суток вперёд, и сигнал, что приложение снова на виду; 0 — как были. */
  const shiftClock = async (days) => {
    await run(`(() => {
      const Real = globalThis.RealDate ?? Date
      globalThis.RealDate = Real
      const now = () => Real.now() + ${days} * 86400000
      globalThis.Date = ${days} === 0 ? Real : class extends Real {
        constructor(...args) { super(...(args.length > 0 ? args : [now()])) }
        static now() { return now() }
      }
      document.dispatchEvent(new Event('visibilitychange'))
    })()`)
    await sleep(500)
  }
  await shiftClock(1)
  const nextLine = plainSpaces(await run(`document.querySelector('.plans-line')?.innerText ?? ''`))
  check(
    'день сменился — «Проверьте одометр» и два ближайших плана видны вместе, экран пересчитался сам',
    has(nextLine, 'Планы: пора — 2') &&
      has(nextLine, 'Проверьте одометр: заменить фильтр — по расчёту уже проехали') &&
      has(nextLine, 'Что впереди: сменить свечи — примерно через неделю · ТО-2 — через 29 дней'),
    flat(nextLine),
  )
  await shiftClock(0)
  await go('/plans')
  await waitFor(READY, '«Планы» до смены дня')
  await shiftClock(1)
  const nextService = await rowText('ТО-2')
  const nextFilter = await rowText('заменить фильтр')
  check(
    'на «Планах» день сменился сам: срок — «через 29 дней», у ориентира — «проверьте одометр»',
    has(nextService, 'через 29 дней') && has(nextFilter, 'по расчёту — уже, проверьте одометр'),
    `${flat(nextService)}; ${flat(nextFilter)}`,
  )
  await shiftClock(0)
  await openPlan('заменить фильтр')
  await tap('Удалить', 300)
  await tap('Удалить', 800)
  await homeLine()

  await tap('Добавить запись')
  await tap('Мойка', 300)
  await act(`set(field('amount'), '300'); set(field('odometer'), '10800')`)
  await sleep(200)
  await tap('Сохранить', 1000)
  const reachedLine = await homeLine()
  check(
    'запись с пробегом больше ориентира — на «Главной» «Планы: пора — 3», а впереди план не назван',
    has(reachedLine, 'Планы: пора — 3') && !has(reachedLine, 'сменить свечи'),
    flat(reachedLine),
  )
  await go('/plans')
  await waitFor(READY, '«Планы» после записи с пробегом')
  const reached = await rowText('сменить свечи')
  check(
    'в списке — «пора по пробегу» с показанием журнала, план среди «пора»',
    has(reached, `пора по пробегу: 10 800 км (${shown(today).slice(0, 5)})`) &&
      (await order()) === 'поменять щётки | заменить колодки | сменить свечи | ТО-2 | заменить ремень ГРМ',
    `${flat(reached)}; ${await order()}`,
  )

  // За собой: дальше сценарий ждёт прежние планы и одну запись в журнале.
  await openPlan('сменить свечи')
  await tap('Удалить', 300)
  await tap('Удалить', 800)
  await putPace(true)
  await go('/')
  await waitFor(HOME_READY, 'журнал после темпа')
  await act(`[...document.querySelectorAll('.entry')].find((el) => el.textContent.includes('Мойка'))?.click()`)
  await sleep(500)
  await tap('Удалить', 300)
  await tap('Удалить', 800)
  const left = await run(`[...document.querySelectorAll('.entry')].map((el) => el.textContent.trim()).join(' | ')`)
  check('записи темпа убраны — в журнале снова одна заправка', has(left, 'Лукойл') && !has(left, ' | '), left)
  await go('/plans')
  await waitFor(READY, '«Планы» без темпа')

  // ─ Правка и удаление.
  await openPlan('ТО-2')
  check(
    'тап по плану — форма с его данными',
    has(await screen(), 'План') && (await value('plan-what')) === 'ТО-2' && (await pressed('Срок')) === 'К дате',
    `${await value('plan-what')}, ${await pressed('Срок')}`,
  )
  await act(`set(field('plan-what'), 'ТО-2 у дилера')`)
  await sleep(200)
  await tap('Сохранить', 800)
  check('правка плана видна в списке', (await order()).includes('ТО-2 у дилера'), await order())
  await openPlan('ТО-2 у дилера')
  await tap('Удалить', 300)
  check('удаление плана спрашивает подтверждение', has(await screen(), `Удалить план «ТО-2 у дилера»? ${UNDO_HINT}`))
  await tap('Удалить', 800)
  check('план удалён', !(await order()).includes('ТО-2') && (await plansInBase()).length === 3, await order())

  // ─ «Сделано» и отмена: форма записи «Ремонт» из плана; закрыта — план как был.
  await donePlan('поменять щётки')
  const repairForm = {
    kind: await pressed('Вид записи'),
    car: await selected('car'),
    date: await value('date'),
    what: await value('what'),
    note: await value('note'),
  }
  check(
    '«Сделано» — новая запись «Ремонт»: машина плана, сегодня, «что делали» — текст плана',
    repairForm.kind === 'Ремонт' && repairForm.car === 'Солярис 2' && repairForm.date === today && repairForm.what === 'поменять щётки' && repairForm.note === '',
    JSON.stringify(repairForm),
  )
  await tap('Отмена', 600)
  check(
    'закрыта без сохранения — план на месте, «Сделано» пусто',
    (await order()).startsWith('поменять щётки') && (await run(`document.querySelector('.plans .fold__btn') === null`)) === true,
    await order(),
  )

  // ─ «Сделано» с суммой: запись в журнале, план — в свёрнутом «Сделано» с датой.
  await donePlan('заменить ремень ГРМ')
  check('заметка плана — в примечании записи', (await value('note')) === 'совет мастера', await value('note'))
  await act(`set(field('amount'), '7000')`)
  await sleep(200)
  await tap('Сохранить', 1000)
  const done = (await plansInBase()).find((plan) => plan.what === 'заменить ремень ГРМ')
  const repair = done?.entryId ? await entryInBase(done.entryId) : null
  check(
    'план сделан: дата и ссылка на запись «Ремонт» с суммой и текстом плана',
    done?.doneDate === today && repair?.kind === 'repair' && repair?.amount === 7000 && repair?.what === 'заменить ремень ГРМ' && repair?.note === 'совет мастера',
    `${JSON.stringify(done)}; ${JSON.stringify(repair)}`,
  )
  check(
    'сделанный ушёл из списка в свёрнутый блок «Сделано · 1»',
    !(await order()).includes('ремень') &&
      (await foldSummary('Сделано')) === '· 1' &&
      (await run(`[...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === 'Сделано')?.getAttribute('aria-expanded')`)) === 'false',
    `${await order()}; ${await foldSummary('Сделано')}`,
  )
  await unfold('Сделано')
  check('в «Сделано» — план с датой', has(await plain(), `заменить ремень ГРМ`) && has(await plain(), `сделано ${shown(today)}`), flat(line(await plain(), 'сделано')))

  // Развёрнутое «Сделано» помнится после перезагрузки, свёрнутое — тоже.
  await reload(READY, '«Планы» после перезагрузки')
  await sleep(500)
  const expanded = () =>
    run(`[...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === 'Сделано')?.getAttribute('aria-expanded')`)
  const afterOpen = await expanded()
  await act(`[...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === 'Сделано')?.click()`)
  await sleep(400)
  await reload(READY, '«Планы» после второй перезагрузки')
  await sleep(500)
  check('устройство помнит, свёрнут ли «Сделано»', afterOpen === 'true' && (await expanded()) === 'false', `${afterOpen} → ${await expanded()}`)

  // ─ Регулярный план (#37, Р-29): четыре кнопки срока, повтор проверяется,
  // «Сделано» задним числом заводит следующий от дня записи.
  /** День плюс месяцы; нет такого числа — последний день месяца. */
  const plusMonths = (day, months) => {
    const [y, m, d] = day.split('-').map(Number)
    const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate()
    return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10)
  }
  const buttons = (group) =>
    run(`[...document.querySelectorAll('[aria-label="${group}"] button')].map((el) => el.textContent.trim()).join(', ')`)
  const before = (await plansInBase()).length
  await tap('Добавить план')
  check('у срока четыре кнопки: «К дате», «С… по…», «Регулярно», «Без срока»', (await buttons('Срок')) === 'К дате, С… по…, Регулярно, Без срока', await buttons('Срок'))
  await act(`set(field('plan-what'), 'заменить масло')`)
  await sleep(100)
  await tap('Регулярно', 300)
  check('«Регулярно» — первый срок подставлен сегодня, «каждые, мес.» пусто', (await value('plan-date')) === today && (await value('plan-every')) === '', `${await value('plan-date')}, ${await value('plan-every')}`)
  await tap('Сохранить', 400)
  check(
    'повтор пуст — понятная фраза, план не сохранён',
    has(await screen(), 'Укажите, каждые сколько месяцев повторять') && (await plansInBase()).length === before,
    flat(line(await screen(), 'Укажите')),
  )
  await act(`set(field('plan-every'), '6,5')`)
  await sleep(200)
  await tap('Сохранить', 400)
  check(
    'повтор дробный — понятная фраза, план не сохранён',
    has(await screen(), 'Повтор — целое число месяцев от 1 до 120') && (await plansInBase()).length === before,
    flat(line(await screen(), 'Повтор')),
  )
  const firstTerm = await dayInPage(-20)
  await act(`set(field('plan-every'), '6'); set(field('plan-date'), ${JSON.stringify(firstTerm)}); set(field('plan-note'), 'масло 5W-40')`)
  await sleep(200)
  await tap('Сохранить', 800)
  const oil = await rowText('заменить масло')
  check(
    'регулярный план в списке: машина, срок и повтор, «просрочено» — как у срока датой',
    has(oil, `Солярис 2 · срок ${shown(firstTerm)} · каждые 6 мес.`) && has(oil, 'просрочено'),
    flat(oil),
  )

  // «Сделано» — запись задним числом: следующий срок от её даты.
  await donePlan('заменить масло')
  const doneDay = await dayInPage(-2)
  await act(`set(field('date'), ${JSON.stringify(doneDay)}); set(field('amount'), '3000')`)
  await sleep(200)
  await tap('Сохранить', 1000)
  const oils = (await plansInBase()).filter((plan) => plan.what === 'заменить масло')
  const oilDone = oils.find((plan) => plan.doneDate !== undefined)
  const oilNext = oils.find((plan) => plan.doneDate === undefined)
  const nextTerm = plusMonths(doneDay, 6)
  check(
    '«Сделано» у регулярного: он сделан датой записи, рядом следующий — машина, заметка, повтор, срок от дня записи',
    oils.length === 2 &&
      oilDone?.doneDate === doneDay &&
      oilNext?.date === nextTerm &&
      oilNext?.everyMonths === 6 &&
      oilNext?.note === 'масло 5W-40' &&
      oilNext?.carId === oilDone?.carId &&
      oilNext?.odometer === undefined,
    JSON.stringify(oils),
  )
  const oilRow = await rowText('заменить масло')
  check(
    'следующий — в списке со сроком и повтором, сделанный — в «Сделано · 2»',
    has(oilRow, `срок ${shown(nextTerm)} · каждые 6 мес.`) && (await foldSummary('Сделано')) === '· 2',
    `${flat(oilRow)}; ${await foldSummary('Сделано')}`,
  )

  // Правка: другой вид срока — повтор пропадает.
  await openPlan('заменить масло')
  check('правка регулярного: «Регулярно» и повтор в форме', (await pressed('Срок')) === 'Регулярно' && (await value('plan-every')) === '6', `${await pressed('Срок')}, ${await value('plan-every')}`)
  await tap('К дате', 200)
  await tap('Сохранить', 800)
  const switched = (await plansInBase()).find((plan) => plan.what === 'заменить масло' && plan.doneDate === undefined)
  check(
    'срок переключён на «К дате» — повтора нет, дата прежняя',
    switched?.everyMonths === undefined && switched?.date === nextTerm && !has(await rowText('заменить масло'), 'каждые'),
    JSON.stringify(switched),
  )
  await openPlan('заменить масло')
  await tap('Удалить', 300)
  await tap('Удалить', 800)
  check('план удалён', !(await order()).includes('заменить масло'), await order())

  // ─ Записи «Ремонт» в журнале; убираем их — дальше сценарий ждёт одну запись.
  await go('/')
  await waitFor(HOME_READY, 'журнал после «Сделано»')
  check(
    'записи «Ремонт» из планов — в журнале',
    has(await screen(), 'заменить ремень ГРМ') && has(await screen(), 'заменить масло') && has(await screen(), '3 записи'),
    flat(line(await screen(), 'запис')),
  )
  for (const what of ['заменить ремень ГРМ', 'заменить масло']) {
    await act(`[...document.querySelectorAll('.entry')].find((el) => el.textContent.includes(${JSON.stringify(what)}))?.click()`)
    await sleep(500)
    await tap('Удалить', 300)
    await tap('Удалить', 800)
  }
  check(
    'записи «Ремонт» удалены — в журнале снова одна',
    has(await screen(), '1 запись') && !has(await screen(), 'заменить ремень ГРМ') && !has(await screen(), 'заменить масло'),
    flat(line(await screen(), 'запис')),
  )

  // ─ «Без траты» и «Вернуть в планы» (#57, Р-34).
  const entriesInBase = () =>
    run(`new Promise((done) => {
      const open = indexedDB.open('avto')
      open.onsuccess = () => {
        const all = open.result.transaction('entries').objectStore('entries').getAll()
        all.onsuccess = () => { open.result.close(); done(all.result.filter((entry) => !entry.deleted)) }
      }
    })`)
  const named = async (what) => (await plansInBase()).filter((plan) => plan.what === what)
  /** Сделанный план — из блока «Сделано» в форму. */
  const openDone = async (what) => {
    await unfold('Сделано')
    await act(`[...document.querySelectorAll('.fold .car, .plans .car:not(.plan__open)')].find((el) => el.textContent.includes(${JSON.stringify(what)}))?.click()`)
    await sleep(500)
  }
  /** Форма на телефоне: кнопки и поля от 44 px, целиком, без прокрутки вбок. */
  const fits = async (what) => {
    for (const width of [320, 360, 390, 768, 1280]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 720, deviceScaleFactor: 1, mobile: width < 768 })
      await sleep(300)
      const wrong = await run(`(() =>
        [...document.querySelectorAll('.plans button, .plans input, .plans p')].filter((el) => {
          if (el.offsetParent === null) return false
          const box = el.getBoundingClientRect()
          return (el.tagName !== 'P' && box.height < 44) || box.left < 0 || box.right > innerWidth || (el.tagName !== 'INPUT' && el.scrollWidth > el.clientWidth)
        }).map((el) => el.name || el.textContent.trim())
          .concat(document.documentElement.scrollWidth > document.documentElement.clientWidth ? ['прокрутка вбок'] : []).join(', ')
      )()`)
      check(`${what} на ширине ${width}: от 44 px, целиком, без прокрутки вбок`, wrong === '', String(wrong))
    }
    await send('Emulation.clearDeviceMetricsOverride')
    await sleep(300)
  }

  await go('/plans')
  await waitFor(READY, '«Планы» перед «Без траты»')
  await addPlan({ what: 'проверить давление', odometer: '120.000' })
  check('ориентир «120.000» — 120 000 км', (await named('проверить давление'))[0]?.odometer === 120000, JSON.stringify(await named('проверить давление')))
  const logBefore = (await entriesInBase()).length
  await donePlan('проверить давление')
  check('над записью — «Без траты» с датой «Сделано», сегодня', (await value('done-date')) === today && has(await screen(), 'Без траты'), await value('done-date'))
  check(
    'подсказка: вид записи можно сменить',
    has(await screen(), '«проверить давление» — запись в журнал: впишите сумму. Не ремонт — выберите «Прочее»'),
    flat(line(await screen(), 'запись в журнал')),
  )
  await fits('«Сделано» с «Без траты»')
  await act(`set(field('done-date'), '')`)
  await sleep(200)
  await tap('Без траты', 400)
  const noDay = has(await screen(), 'Укажите дату, когда сделали')
  await act(`set(field('done-date'), ${JSON.stringify(await dayInPage(1))})`)
  await sleep(200)
  await tap('Без траты', 400)
  check(
    'дата «Без траты» пустая или из будущего — ошибка словами, план не сделан',
    noDay && has(await screen(), 'Дата ещё не наступила') && (await named('проверить давление'))[0]?.doneDate === undefined,
    flat(line(await screen(), 'Дата ещё')),
  )
  await act(`set(field('done-date'), ${JSON.stringify(today)})`)
  await sleep(200)
  await tap('Без траты', 800)
  const free = (await named('проверить давление'))[0]
  check(
    '«Без траты» — план сделан без ссылки на запись, записей в журнале не прибавилось',
    free?.doneDate === today && free?.entryId === undefined && (await entriesInBase()).length === logBefore && !(await order()).includes('проверить давление'),
    `${JSON.stringify(free)}; записей ${logBefore} → ${(await entriesInBase()).length}`,
  )
  await unfold('Сделано')
  check('в «Сделано» — «без траты»', has(await plain(), `сделано ${shown(today)} · без траты`), flat(line(await plain(), 'без траты')))

  await openDone('проверить давление')
  await fits('форма сделанного плана')
  await tap('Вернуть в планы', 300)
  const freeQuestion = await screen()
  check(
    '«Вернуть в планы» спрашивает; записи нет — о ней ни слова',
    has(freeQuestion, 'Вернуть «проверить давление» в планы?') && !has(freeQuestion, 'Запись в журнале останется') && !has(freeQuestion, 'Следующий план'),
    flat(line(freeQuestion, 'Вернуть «')),
  )
  await tap('Вернуть в планы', 800)
  const back = await named('проверить давление')
  check(
    '«Вернуть в планы» — план снова в списке, ориентир прежний',
    back.length === 1 && back[0].doneDate === undefined && back[0].odometer === 120000 && (await order()).includes('проверить давление'),
    `${JSON.stringify(back)}; ${await order()}`,
  )

  // Регулярный: «Без траты» заводит следующий, возврат его убирает.
  await openPlan('проверить давление')
  await tap('Регулярно', 200)
  await act(`set(field('plan-every'), '6')`)
  await sleep(200)
  await tap('Сохранить', 800)
  await donePlan('проверить давление')
  await tap('Без траты', 800)
  const twins = await named('проверить давление')
  check(
    '«Без траты» у регулярного — следующий, со сроком от этого дня',
    twins.length === 2 && twins.find((plan) => plan.doneDate === undefined)?.date === plusMonths(today, 6),
    JSON.stringify(twins),
  )
  await openDone('проверить давление')
  await tap('Вернуть в планы', 300)
  check(
    'в вопросе — что следующий удалится вместе',
    has(await screen(), `Следующий план, срок ${shown(plusMonths(today, 6))} · каждые 6 мес., удалится`),
    flat(line(await screen(), 'Следующий план')),
  )
  await fits('вопрос «Вернуть в планы»')
  await tap('Вернуть в планы', 800)
  const single = await named('проверить давление')
  check(
    'регулярный вернулся — план один, лишнего следующего нет',
    single.length === 1 && single[0].id === twins.find((plan) => plan.doneDate !== undefined)?.id && single[0].doneDate === undefined && single[0].everyMonths === 6,
    JSON.stringify(single),
  )
  await openPlan('проверить давление')
  check('у несделанного плана кнопки «Вернуть в планы» нет', !has(await screen(), 'Вернуть в планы'))
  await tap('Удалить', 300)
  await tap('Удалить', 800)

  // Вид записи: страховка — «Прочее», «что» из плана сохраняется.
  await addPlan({ what: 'продлить ОСАГО' })
  await donePlan('продлить ОСАГО')
  await tap('Прочее', 300)
  await act(`set(field('amount'), '9000')`)
  await sleep(200)
  await tap('Сохранить', 1000)
  const insured = (await named('продлить ОСАГО'))[0]
  const policy = insured?.entryId ? await entryInBase(insured.entryId) : null
  check(
    '«Сделано» с видом «Прочее» — план сделан, запись вида «Прочее» с текстом плана',
    insured?.doneDate === today && policy?.kind === 'other' && policy?.what === 'продлить ОСАГО' && policy?.amount === 9000,
    `${JSON.stringify(insured)}; ${JSON.stringify(policy)}`,
  )
  await openDone('продлить ОСАГО')
  await tap('Вернуть в планы', 300)
  check('запись есть — в вопросе сказано, что она останется', has(await screen(), 'Запись в журнале останется — не нужна, удалите её там'), flat(line(await screen(), 'Запись в журнале')))
  await tap('Вернуть в планы', 800)
  check(
    'план вернулся, запись журнала осталась',
    (await named('продлить ОСАГО'))[0]?.doneDate === undefined && (await entriesInBase()).some((entry) => entry.id === insured?.entryId),
    JSON.stringify(await named('продлить ОСАГО')),
  )

  // За собой: план и запись — дальше сценарий ждёт в журнале одну запись.
  await openPlan('продлить ОСАГО')
  await tap('Удалить', 300)
  await tap('Удалить', 800)
  await act(`[...document.querySelectorAll('.fold__btn[aria-expanded="true"]')].find((el) => el.textContent.trim() === 'Сделано')?.click()`)
  await sleep(300)
  await go('/')
  await waitFor(HOME_READY, 'журнал после «Прочего»')
  await act(`[...document.querySelectorAll('.entry')].find((el) => el.textContent.includes('продлить ОСАГО'))?.click()`)
  await sleep(500)
  await tap('Удалить', 300)
  await tap('Удалить', 800)
  check('в журнале снова одна запись', has(await screen(), '1 запись') && !has(await screen(), 'ОСАГО'), flat(line(await screen(), 'запис')))
}

/**
 * Пауза машины (#101, Р-50): поставить — отказы словами, вопрос о годе и о
 * набранном, строка в списке; на «Планах» и «Главной» ориентир молчит, срок
 * работает; название и архив паузу не теряют; снять — темп без дней стоянки;
 * прошлая пауза — правка и удаление. Машина своя, «Зимняя», с показаниями сто,
 * восемьдесят и шестьдесят дней назад: пишется мимо экрана.
 */
async function pauseScenario() {
  const CAR = '01JABCDEFGHJKMNPQRSTVWX901'
  const REASON = 'в гараже у родителей до весны, потому что шины летние, а электроаккумуляторная станция снята'
  const tap = async (label, wait = 500) => {
    await act(`byText('button', ${JSON.stringify(label)})?.click()`)
    await sleep(wait)
  }
  const type = async (name, value) => {
    await act(`set(field('${name}'), ${JSON.stringify(value)})`)
    await sleep(200)
  }
  const value = (name) => run(`document.querySelector('[name="${name}"]')?.value ?? null`)
  const button = (label) => run(`[...document.querySelectorAll('button')].some((el) => el.textContent.trim() === ${JSON.stringify(label)})`)
  const asked = () => run(`document.querySelector('dialog.leave[open]') !== null`)
  const dayInPage = (offset) =>
    run(`(() => { const d = new Date(); d.setDate(d.getDate() + ${offset}); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') })()`)
  const shown = (date) => date.split('-').reverse().join('.')
  const inBase = () =>
    run(`new Promise((done) => {
      const open = indexedDB.open('avto')
      open.onsuccess = () => {
        const get = open.result.transaction('cars').objectStore('cars').get('${CAR}')
        get.onsuccess = () => { open.result.close(); done(get.result) }
      }
    })`)
  const planText = async (what) =>
    plainSpaces(await run(`[...document.querySelectorAll('.plan')].find((el) => el.textContent.includes(${JSON.stringify(what)}))?.innerText ?? ''`)).replace(/\s+/g, ' ')
  const rowText = async () =>
    plainSpaces(await run(`[...document.querySelectorAll('.car')].find((el) => el.querySelector('.car__name')?.textContent.startsWith('Зимняя'))?.innerText ?? ''`)).replace(/\s+/g, ' ')
  const homeLine = async () => {
    await go('/')
    await waitFor(HOME_READY, 'журнал с машиной на паузе')
    await sleep(500)
    return plainSpaces(await run(`document.querySelector('.plans-line')?.innerText ?? ''`))
  }
  const openPlans = async () => {
    await go('/plans')
    await waitFor(`document.querySelector('.plan') !== null`, '«Планы» с машиной на паузе')
  }
  const openCar = async () => {
    await go('/settings')
    await waitFor(`[...document.querySelectorAll('.fold__btn')].some((el) => el.textContent.trim() === 'Машины')`, 'настройки')
    await unfold('Машины')
    await waitFor(`[...document.querySelectorAll('.car')].some((el) => el.textContent.includes('Зимняя'))`, 'машина «Зимняя» в списке')
  }
  const pick = async (text) => {
    await act(`[...document.querySelectorAll('.car')].find((el) => el.textContent.includes(${JSON.stringify(text)})).click()`)
    await sleep(500)
  }
  /** Блок «Машины» целиком в окне: кнопки и поля от 44 px, прокрутки вбок нет. */
  const fits = async (what) => {
    for (const width of [320, 360, 390, 768, 1280]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 720, deviceScaleFactor: 1, mobile: width < 768 })
      await sleep(300)
      const wrong = await run(`(() => {
        const page = document.documentElement
        const fold = [...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === 'Машины').closest('section')
        return [...fold.querySelectorAll('.car, .car *, .form *, .form')].filter((el) => {
          if (el.offsetParent === null) return false
          const box = el.getBoundingClientRect()
          return (/^(BUTTON|INPUT)$/.test(el.tagName) && box.height < 44) || box.left < 0 || box.right > page.clientWidth ||
            (el.tagName !== 'INPUT' && el.scrollWidth > Math.max(el.clientWidth, Math.ceil(box.width)))
        }).map((el) => el.name || el.textContent.trim().slice(0, 40))
          .concat(page.scrollWidth > page.clientWidth ? ['прокрутка вбок'] : []).join(', ')
      })()`)
      check(`${what} на ширине ${width}: от 44 px, целиком, без прокрутки вбок`, wrong === '', String(wrong))
    }
    await send('Emulation.clearDeviceMetricsOverride')
    await sleep(300)
  }

  const [today, yesterday, tomorrow, start, term] = [await dayInPage(0), await dayInPage(-1), await dayInPage(1), await dayInPage(-50), await dayInPage(12)]
  const readings = [[await dayInPage(-100), 10000], [await dayInPage(-80), 10800], [await dayInPage(-60), 11600]]
  await run(`new Promise((done, fail) => {
    const open = indexedDB.open('avto')
    open.onsuccess = () => {
      const base = open.result
      const updatedAt = new Date().toISOString()
      const tx = base.transaction(['cars', 'entries', 'plans'], 'readwrite')
      tx.objectStore('cars').put({ id: '${CAR}', updatedAt, name: 'Зимняя', fuel: '95' })
      const readings = ${JSON.stringify(readings)}
      readings.forEach(([date, odometer], i) =>
        tx.objectStore('entries').put({ id: '01JABCDEFGHJKMNPQRSTVWX91' + i, updatedAt, carId: '${CAR}', kind: 'wash', date, amount: 100, odometer }))
      const plans = [{ what: 'масло зимней', odometer: 11500 }, { what: 'свечи зимней', odometer: 13000 }, { what: 'ОСАГО зимней', date: '${term}' }]
      // Планы прежнего сценария — прочь: в строках «Главной» нужны только свои.
      tx.objectStore('plans').getAll().onsuccess = (event) => {
        for (const old of event.target.result) tx.objectStore('plans').put({ ...old, updatedAt, deleted: true })
        plans.forEach((plan, i) => tx.objectStore('plans').put({ id: '01JABCDEFGHJKMNPQRSTVWX92' + i, updatedAt, carId: '${CAR}', ...plan }))
      }
      tx.oncomplete = () => { base.close(); done(true) }
      tx.onerror = () => { base.close(); fail(tx.error) }
    }
  })`)
  await reload('true', 'приложение с машиной «Зимняя»')

  // ─ До паузы: пробег дошёл — «пора», последний давно — «впишите свежий».
  const before = await homeLine()
  await openPlans()
  const [oilBefore, plugsBefore] = [await planText('масло зимней'), await planText('свечи зимней')]
  check(
    'до паузы: «пора по пробегу» и «впишите свежий»',
    has(before, 'Планы: пора — 1') && has(oilBefore, 'пора по пробегу') && has(plugsBefore, 'последний пробег давно — впишите свежий'),
    `${before.replace(/\n/g, ' / ')}; ${plugsBefore}`,
  )

  // ─ Поставить: подставлено, отказы словами, год и набранное — вопросом.
  await openCar()
  await pick('Зимняя')
  await tap('Поставить на паузу')
  check('форма паузы: «С» — сегодня, «По» и причина пусты', (await value('pause-from')) === today && (await value('pause-to')) === '' && (await value('pause-why')) === '')
  const refuses = async (what, fields, words) => {
    for (const [name, text] of Object.entries(fields)) await type(name, text)
    await tap('Сохранить')
    check(`${what} — не сохраняется, и сказано почему`, has(await screen(), words) && (await inBase()).pauses === undefined, line(await screen(), words.slice(0, 12)))
  }
  await refuses('«С» завтра', { 'pause-from': tomorrow }, '«С» — сегодня или раньше')
  await refuses('«С» пусто', { 'pause-from': '' }, 'Укажите, с какого дня машина стоит')
  await refuses('«По» раньше «С»', { 'pause-from': today, 'pause-to': yesterday }, '«По» раньше, чем «С»')
  await refuses('1026 год', { 'pause-from': '1026-11-01', 'pause-to': '' }, '01.11.1026 — год верный?')
  await type('pause-from', start)
  await type('pause-why', REASON)
  await run('history.back()')
  await sleep(700)
  const leaving = await asked()
  await tap('Остаться')
  await pick('Солярис 2')
  const switching = await asked()
  await tap('Остаться')
  check('пауза набрана: «Назад» и другая машина — вопрос, набранное на месте', leaving === true && switching === true && (await value('pause-from')) === start && (await value('pause-why')) === REASON)
  await fits('форма паузы')
  await tap('Сохранить', 900)
  const saved = await inBase()
  check(
    'пауза записана в машину, в списке — с какого дня и почему',
    JSON.stringify(saved.pauses) === JSON.stringify([{ from: start, why: REASON }]) && has(await rowText(), `на паузе с ${shown(start)} · ${REASON}`),
    `${JSON.stringify(saved.pauses)}; ${await rowText()}`,
  )
  await fits('список с длинной причиной')

  // ─ На паузе: ориентир молчит, срок — как раньше.
  const during = await homeLine()
  check(
    '«Главная» на паузе: «пора» и «Проверьте одометр» нет, ОСАГО в «Что впереди»',
    !has(during, 'пора') && !has(during, 'Проверьте одометр') && has(during, 'ОСАГО зимней — через 12 дней') && !has(during, 'свечи'),
    during.replace(/\n/g, ' / '),
  )
  await openPlans()
  const [oil, plugs] = [await planText('масло зимней'), await planText('свечи зимней')]
  const quiet = (text) => has(text, 'машина на паузе с') && has(text, 'сейчас 11 600 км') && !has(text, 'впишите свежий') && !has(text, 'пора') && !has(text, 'примерно')
  check('«Планы» на паузе: пробег с днём и «машина на паузе», без просьб и «пора»', quiet(oil) && quiet(plugs), `${oil}; ${plugs}`)

  // ─ Название и архив паузу не теряют.
  await openCar()
  await pick('Зимняя')
  check('у машины на паузе — «Снять паузу», а не «Поставить»', (await button('Снять паузу')) && !(await button('Поставить на паузу')))
  await fits('форма машины с паузой')
  await type('car-name', 'Зимняя 2')
  await tap('Сохранить', 900)
  await pick('Зимняя 2')
  await tap('В архив', 900)
  await pick('Зимняя 2')
  const archivedOffer = await button('Поставить на паузу')
  await tap('Вернуть из архива', 900)
  const kept = await inBase()
  check('название, «В архив» и обратно — пауза на месте', kept.name === 'Зимняя 2' && !kept.archived && archivedOffer === false && JSON.stringify(kept.pauses) === JSON.stringify(saved.pauses), JSON.stringify(kept))

  // ─ Снять: последний день — вчера, темп без дней стоянки, свежего не просят.
  await pick('Зимняя 2')
  await tap('Снять паузу', 900)
  const lifted = await inBase()
  check('«Снять паузу» — последний день стоянки вчера, в списке машина обычная', lifted.pauses?.length === 1 && lifted.pauses[0].to === yesterday && !has(await rowText(), 'на паузе'), `${JSON.stringify(lifted.pauses)}; ${await rowText()}`)
  const after = await homeLine()
  await openPlans()
  const [oilAfter, plugsAfter] = [await planText('масло зимней'), await planText('свечи зимней')]
  check(
    'после паузы: «пора по пробегу» вернулась, у свечей — дата по темпу 40 км в день, а не «впишите свежий»',
    has(after, 'Планы: пора — 1') && has(oilAfter, 'пора по пробегу') && has(plugsAfter, 'сейчас около 12 000 км') && has(plugsAfter, '40 км в день') && !has(plugsAfter, 'впишите свежий'),
    `${after.replace(/\n/g, ' / ')}; ${plugsAfter}`,
  )

  // ─ Начата сегодня и снята — её не было; пересечение названо; прошлая удаляется с вопросом.
  await openCar()
  await pick('Зимняя 2')
  await tap('Поставить на паузу')
  await type('pause-from', yesterday)
  await tap('Сохранить')
  check('дни пересекаются с прошлой — сказано с какой', has(await screen(), `Дни пересекаются с другой паузой этой машины — с ${shown(start)} по ${shown(yesterday)}`) && (await inBase()).pauses.length === 1, line(await screen(), 'пересекаются'))
  await type('pause-from', today)
  await tap('Сохранить', 900)
  const again = (await inBase()).pauses.length
  await pick('Зимняя 2')
  await tap('Снять паузу', 900)
  check('пауза, начатая сегодня, снята — убрана совсем', again === 2 && JSON.stringify((await inBase()).pauses) === JSON.stringify(lifted.pauses), JSON.stringify((await inBase()).pauses))
  await pick('Зимняя 2')
  await act(`document.querySelector('.car__pause').click()`)
  await sleep(500)
  await type('pause-why', 'ремонт')
  await tap('Сохранить', 900)
  check('прошлая пауза поправлена — дни прежние', JSON.stringify((await inBase()).pauses) === JSON.stringify([{ from: start, to: yesterday, why: 'ремонт' }]), JSON.stringify((await inBase()).pauses))
  await pick('Зимняя 2')
  await act(`document.querySelector('.car__pause').click()`)
  await sleep(500)
  await tap('Удалить', 300)
  const question = await screen()
  const untouched = (await inBase()).pauses.length
  await tap('Удалить', 900)
  check(
    'удаление прошлой паузы — с вопросом, поля в машине больше нет',
    has(question, `Удалить паузу с ${shown(start)} по ${shown(yesterday)}?`) && untouched === 1 && !('pauses' in (await inBase())) && !(await inBase()).deleted,
    JSON.stringify(await inBase()),
  )
}

/**
 * Заправка на паузе (#102, Р-51): вопрос перед записью, оба ответа, что вопроса
 * не обходит и где его нет; «Сделано» у плана; «на паузе» в выборе машины;
 * «без … дней паузы» у темпа. Машина и планы — от `pauseScenario`; паузу
 * ставим мимо экрана — и «в другом окне» тоже.
 */
async function pauseAskScenario() {
  const CAR = '01JABCDEFGHJKMNPQRSTVWX901'
  const PAUSED = 'Зимняя 2 — на паузе'
  const END = 'Сохранить и снять паузу'
  const KEEP = 'Сохранить, пауза остаётся'
  const tap = async (label, wait = 500) => {
    await act(`byText('button', ${JSON.stringify(label)})?.click()`)
    await sleep(wait)
  }
  const type = async (name, value) => {
    await act(`set(field('${name}'), ${JSON.stringify(value)})`)
    await sleep(200)
  }
  const pickCar = async (name, label) => {
    await act(`choose(field('${name}'), optionByText('${name}', ${JSON.stringify(label)}))`)
    await sleep(300)
  }
  const dayInPage = (offset) =>
    run(`(() => { const d = new Date(); d.setDate(d.getDate() + ${offset}); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') })()`)
  const shown = (date) => date.split('-').reverse().join('.')
  const rows = (store) =>
    run(`new Promise((done) => {
      const open = indexedDB.open('avto')
      open.onsuccess = () => {
        const all = open.result.transaction('${store}').objectStore('${store}').getAll()
        all.onsuccess = () => { open.result.close(); done(all.result) }
      }
    })`)
  const pauses = async () => JSON.stringify((await rows('cars')).find((car) => car.id === CAR).pauses ?? [])
  /** Паузы машины — мимо приложения: открытая форма о них не узнаёт. */
  const setPauses = (list) =>
    run(`new Promise((done, fail) => {
      const open = indexedDB.open('avto')
      open.onsuccess = () => {
        const tx = open.result.transaction('cars', 'readwrite')
        const cars = tx.objectStore('cars')
        cars.get('${CAR}').onsuccess = (event) =>
          cars.put({ ...event.target.result, updatedAt: new Date().toISOString(), pauses: ${JSON.stringify(list)} })
        tx.oncomplete = () => { open.result.close(); done(true) }
        tx.onerror = () => { open.result.close(); fail(tx.error) }
      }
    })`)
  const paid = async (amount) => (await rows('entries')).filter((each) => each.amount === amount)
  const question = async () => plainSpaces(await run(`document.querySelector('.pause-ask')?.innerText ?? ''`)).replace(/\s+/g, ' ')
  const restart = async (list) => {
    await setPauses(list)
    await go('/')
    await reload()
  }
  const newFuel = async (price, date) => {
    await tap('Добавить запись')
    await pickCar('car', PAUSED)
    await type('liters', '10')
    await type('price', price)
    if (date) await type('date', date)
  }

  const [today, yesterday, before, start, earlier] = [await dayInPage(0), await dayInPage(-1), await dayInPage(-2), await dayInPage(-50), await dayInPage(-51)]
  const standing = [{ from: start }]
  const ASK = `«Зимняя 2» на паузе с ${shown(start)}. Снять паузу?`
  const same = JSON.stringify(standing)
  await restart(standing)

  // ─ Порядок: ошибки, год, пауза; ни двойное нажатие, ни Enter вопрос не обходят.
  await newFuel('', undefined)
  await tap('Сохранить')
  check('заправка на паузе без суммы — сначала о сумме', (await question()) === '' && (await run(`document.querySelectorAll('.entry-form .error').length`)) > 0)
  await type('price', '71')
  await type('date', '2162-12-20')
  await tap('Сохранить')
  check('далёкий год внутри паузы — сначала о годе', has(await screen(), '20.12.2162 — год верный?') && (await question()) === '')
  await type('date', today)
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 2, mobile: true })
  await sleep(300)
  await run('window.scrollTo(0, document.documentElement.scrollHeight)')
  await sleep(200)
  const target = await act(`const box = byText('button', 'Сохранить').getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }`)
  for (const clickCount of [1, 2]) {
    for (const kind of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type: kind, ...target, button: 'left', clickCount })
    await sleep(120)
  }
  await sleep(900)
  const doubled = await question()
  check('двойное нажатие «Сохранить» — вопрос, ничего не записано', has(doubled, ASK) && has(doubled, END) && has(doubled, KEEP) && (await paid(710)).length === 0 && (await pauses()) === same, doubled)
  const narrow = await run(`(() => {
    const page = document.documentElement
    const floor = document.querySelector('.tabs').getBoundingClientRect().top
    const buttons = [...document.querySelectorAll('.pause-ask button')].map((el) => {
      const box = el.getBoundingClientRect()
      return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, over: el.scrollWidth - el.clientWidth }
    })
    return {
      whole: buttons.length === 2 && buttons.every((box) => box.left >= 0 && box.right <= page.clientWidth && box.top >= 0 && box.bottom <= floor && box.bottom - box.top >= 44 && box.over <= 0),
      sideways: page.scrollWidth - page.clientWidth, floor, buttons,
    }
  })()`)
  check('320 px: обе кнопки целиком, от 44 px, над нижней панелью; прокрутки вбок нет', narrow.whole && narrow.sideways <= 0, JSON.stringify(narrow))
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)
  await run(`document.querySelector('[name="price"]').focus()`)
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await sleep(500)
  await tap('Сохранить')
  check('Enter и ещё «Сохранить» вопрос не обходят', has(await question(), ASK) && (await paid(710)).length === 0)

  // ─ Пауза ни при чём — вопрос уходит; «Отмена» — ничего не записано.
  await tap('Мойка', 300)
  const byKind = await question()
  await tap('Заправка', 300)
  await tap('Сохранить')
  await type('date', earlier)
  const byDate = await question()
  await type('date', today)
  await tap('Сохранить')
  const back = await question()
  await pickCar('car', 'Солярис 2')
  const byCar = await question()
  check('сменили вид, дату или машину — вопрос ушёл', byKind === '' && byDate === '' && has(back, ASK) && byCar === '', JSON.stringify({ byKind, byDate, back, byCar }))
  await pickCar('car', PAUSED)
  await tap('Сохранить')
  await tap('Отмена')
  check('«Отмена» на вопросе — ни записи, ни снятия', (await paid(710)).length === 0 && (await pauses()) === same)

  // ─ Оба ответа.
  await newFuel('72')
  await tap('Сохранить')
  await tap(KEEP, 900)
  check('«Сохранить, пауза остаётся» — запись одна, пауза прежняя', (await paid(720)).length === 1 && (await pauses()) === same, await pauses())
  await act(`[...document.querySelectorAll('.entry')].find((el) => /(^|\\D)720\\D/.test(el.textContent)).click()`)
  await sleep(500)
  await type('note', 'правка')
  await tap('Сохранить', 900)
  check('правка старой заправки на паузе — без вопроса', (await paid(720))[0]?.note === 'правка' && (await run(`document.querySelector('.entry-form') === null`)))
  await tap('Добавить запись')
  await pickCar('car', PAUSED)
  await tap('Мойка', 200)
  await type('amount', '721')
  await tap('Сохранить', 900)
  check('мойка на паузе — без вопроса', (await paid(721)).length === 1 && (await pauses()) === same)
  await newFuel('73', yesterday)
  await type('odometer', '12000')
  await tap('Сохранить')
  await tap(END, 900)
  check(
    '«Сохранить и снять паузу» — запись одна, последний день стоянки — перед заправкой',
    (await paid(730)).length === 1 && (await pauses()) === JSON.stringify([{ from: start, to: before }]),
    `${(await paid(730)).length}; ${await pauses()}`,
  )
  await go('/plans')
  await waitFor(`document.querySelector('.plan') !== null`, '«Планы» после заправки')
  const plugs = plainSpaces(await run(`[...document.querySelectorAll('.plan')].find((el) => el.textContent.includes('свечи зимней'))?.innerText ?? ''`)).replace(/\s+/g, ' ')
  check('темп после паузы: 40 км в день и без скольких дней паузы', has(plugs, '40 км в день, без 49 дней паузы'), plugs)

  // ─ Паузу сняли в другом окне, пока на экране вопрос: запись есть, снятая не вернулась.
  await restart(standing)
  await newFuel('74')
  await tap('Сохранить')
  const lifted = [{ from: start, to: yesterday }]
  await setPauses(lifted)
  await tap(END, 900)
  check('паузу сняли в другом окне — заправка записана, пауза не вернулась', (await paid(740)).length === 1 && (await pauses()) === JSON.stringify(lifted), await pauses())

  // ─ «Сделано» у плана с видом «Заправка»: план закрывается при обоих ответах.
  for (const [what, price, answer, left] of [
    ['ОСАГО зимней', '75', KEEP, standing],
    ['масло зимней', '76', END, [{ from: start, to: yesterday }]],
  ]) {
    await restart(standing)
    await go('/plans')
    await waitFor(`document.querySelector('.plan') !== null`, '«Планы» с паузой')
    await act(`[...[...document.querySelectorAll('.plan')].find((el) => el.textContent.includes(${JSON.stringify(what)})).querySelectorAll('button')].find((el) => el.textContent.trim() === 'Сделано').click()`)
    await sleep(500)
    await tap('Заправка', 200)
    await type('liters', '10')
    await type('price', price)
    await tap('Сохранить')
    const asked = await question()
    const open = (await rows('plans')).find((plan) => plan.what === what && !plan.deleted)
    await tap(answer, 900)
    const made = await paid(Number(price) * 10)
    const done = (await rows('plans')).find((plan) => plan.id === open.id)
    check(
      `«Сделано» заправкой, «${answer}» — спрошено, запись одна, план закрыт`,
      has(asked, ASK) && open.doneDate === undefined && made.length === 1 && done.entryId === made[0].id && done.doneDate === today && (await pauses()) === JSON.stringify(left),
      `${asked}; ${JSON.stringify(done)}; ${await pauses()}`,
    )
  }

  // ─ Выбор машины у плана — та же пометка.
  await restart(standing)
  await go('/plans')
  await waitFor(`document.querySelector('.plans__add') !== null`, '«Планы» с кнопкой')
  await tap('Добавить план')
  const options = () => run(`[...document.querySelector('[name="plan-car"]').options].map((option) => option.textContent)`)
  const marked = await options()
  await tap('Отмена')
  await restart([])
  await go('/plans')
  await tap('Добавить план')
  const plainOptions = await options()
  await tap('Отмена')
  check('у плана машина «— на паузе» на прежнем месте, без паузы — без пометки', JSON.stringify(marked) === JSON.stringify(plainOptions.map((each) => (each === 'Зимняя 2' ? PAUSED : each))) && marked.includes(PAUSED), `${marked}; ${plainOptions}`)
}

/**
 * Импорт Excel через ИИ (Авто-3, задача 5; Р-10): машина выбрана, не JSON —
 * отказ, ответ ИИ — сводка без записи в базу, «Загрузить» — записи в журнале
 * со строками заправок и «Итогами», тот же ответ ещё раз — всё пропущено.
 * Записи — прошлого года: тогда они раньше сегодняшней заправки сценария
 * в любой день года. Машина к этому моменту одна — «Солярис 2», валюта «$».
 */
async function importScenario() {
  const tap = async (label, wait = 500) => {
    await act(`byText('button', ${JSON.stringify(label)})?.click()`)
    await sleep(wait)
  }
  /** Экран с обычными пробелами: разряды чисел разделены неразрывными. */
  const plain = async () => (await screen()).replace(/[  ]/g, ' ')
  const flat = (text) => (text ?? '').replace(/\s+/g, ' ').slice(0, 200)
  const rows = () =>
    run(`[...document.querySelectorAll('.entry')].map((el) => el.innerText.replace(/\\s+/g, ' ').trim()).join(' | ')`)
  /** Сколько записей журнала в базе — мимо экрана. */
  const inBase = () =>
    run(`new Promise((done) => {
      const open = indexedDB.open('avto')
      open.onsuccess = () => {
        const count = open.result.transaction('entries').objectStore('entries').count()
        count.onsuccess = () => { open.result.close(); done(count.result) }
      }
    })`)
  const paste = async (text) => {
    await act(`set(document.querySelector('.import__text'), ${JSON.stringify(text)})`)
    await sleep(200)
    await tap('Разобрать', 1200)
  }

  const year = (await run('new Date().getFullYear()')) - 1
  const answer = [
    'Вот JSON:',
    '```json',
    JSON.stringify({
      format: 'avto-import',
      version: 1,
      fuel: [
        { date: `${year}-03-01`, amount: 2000, liters: 40, price: 50, station: 'Лукойл', odometer: 5000, tankBefore: 0.25, tankAfter: '100 %' },
        { date: `${year}-03-15`, amount: 2000, liters: 40, price: 52.5, station: 'Газпром', odometer: 5600 },
      ],
      wash: [{ date: `${year}-03-20`, amount: 500 }],
      repair: [{ date: `${year}-04-02`, amount: 7000, what: 'замена колодок', service: 'Сервис', odometer: 6100 }],
      fine: [{ date: `${year}-04-10`, amount: 500, violation: 'превышение' }, { amount: 800, violation: 'парковка' }],
    }),
    '```',
    'Не разобрал: штраф без даты.',
  ].join('\n')

  await go('/settings')
  await unfold('Импорт записей')
  const block = await screen()
  check(
    'импорт: машина выбрана — «Солярис 2», есть поле для ответа и промпт',
    (await run(`document.querySelector('[name="import-car"]')?.selectedOptions[0]?.textContent.trim() ?? ''`)) === 'Солярис 2' &&
      (await run(`document.querySelector('.import__text') !== null`)) === true &&
      has(block, 'Как подготовить файл') &&
      has(block, 'остальные получат записи синхронизацией'),
    flat(line(block, 'машине')),
  )
  await unfold('Как подготовить файл')
  await unfold('Показать промпт')
  const prompt = await run(`document.querySelector('.prompt')?.textContent ?? ''`)
  check(
    'промпт: формат avto-import, листы «Заправки» и «Штрафы», «Заполняемость полоски бака»',
    has(prompt, '"format": "avto-import"') && has(prompt, 'лист «Заправки»') && has(prompt, 'лист «Штрафы»') && has(prompt, 'Заполняемость полоски бака до'),
    flat(prompt),
  )

  const before = await inBase()
  await paste('это не json')
  check('не JSON — понятный отказ, база не тронута', has(await screen(), 'Это не JSON') && (await inBase()) === before, line(await screen(), 'JSON'))
  await tap('Закрыть', 300)

  await paste(answer)
  const summary = await plain()
  check(
    'сводка: 2 заправки, 1 мойка, 1 ремонт, 1 штраф',
    has(summary, 'Добавится: 2 заправки, 1 мойка, 1 ремонт, 1 штраф.'),
    flat(line(summary, 'Добавится')),
  )
  check(
    'сводка: штраф без даты — не разобран; три несходящихся числа — заметка',
    has(summary, 'Не разобрано — в базу не попадёт: 1') && has(summary, 'Штраф 2: нет даты') && has(summary, 'больше чем на 1 %'),
    flat(line(summary, 'разобрано')),
  )
  check('до кнопки база не тронута', (await inBase()) === before, `записей ${await inBase()} из ${before}`)

  await tap('Загрузить 5', 1500)
  check('«Загрузить» — 5 записей в базе', has(await screen(), 'Загружено записей: 5') && (await inBase()) === before + 5, `записей ${await inBase()}`)

  // Тот же ответ ещё раз — ничего не добавится.
  await paste(answer)
  const again = await plain()
  check(
    'тот же ответ ещё раз: «Добавлять нечего», пропущено 5',
    has(again, 'Добавлять нечего') && has(again, 'Уже есть — пропущено, не перезаписано: 5'),
    flat(line(again, 'пропущено')),
  )
  await tap('Отмена', 300)

  // ─ Журнал: прошлый год по всем машинам.
  await go('/')
  await waitFor(HOME_READY, 'журнал после импорта')
  await act(`choose(field('filter-car'), ''); choose(field('filter-kind'), '')`)
  await sleep(300)
  await tap('Год', 400)
  await act(`document.querySelector('[aria-label="Назад"]')?.click()`)
  await sleep(500)
  const journal = (await rows()).replace(/[  ]/g, ' ')
  check(
    'в журнале — импортированные записи: заправка Газпром с «+600 км с прошлой · цена +5 %»',
    has(journal, '+600 км с прошлой · цена +5 %') && has(journal, 'Газпром') && has(journal, 'замена колодок'),
    flat(journal),
  )
  check('штраф с «Уплачено» — без «не оплачен»', has(journal, 'превышение') && !has(journal, 'не оплачен'), flat(journal))
  const rowOf = (station) => journal.split(' | ').find((each) => each.includes(station)) ?? ''
  check(
    'импортированная доля бака — полоской: у Лукойла «бак 25 % → 100 %», у Газпрома про бак ничего',
    has(rowOf('Лукойл'), 'бак 25 % → 100 %') && !has(rowOf('Газпром'), 'бак'),
    `${rowOf('Лукойл')} | ${rowOf('Газпром')}`,
  )

  // Правка импортированной заправки без бака: в полях — проценты, доля прежняя.
  const tankInBase = () =>
    run(`new Promise((done) => {
      const open = indexedDB.open('avto')
      open.onsuccess = () => {
        const all = open.result.transaction('entries').objectStore('entries').getAll()
        all.onsuccess = () => {
          open.result.close()
          const fill = all.result.find((each) => each.station === 'Лукойл' && each.date === '${year}-03-01')
          done(fill ? { before: fill.tankBefore, after: fill.tankAfter, note: fill.note ?? '' } : null)
        }
      }
    })`)
  await act(`[...document.querySelectorAll('.entry')].find((el) => el.textContent.includes('Лукойл'))?.click()`)
  await sleep(500)
  const tankFields = await act(`return field('tankBefore').value + ' / ' + field('tankAfter').value`)
  check('правка импортированной заправки: в полях бака «25» и «100»', tankFields === '25 / 100', tankFields)
  await act(`set(field('note'), 'бак не трогал')`)
  await sleep(200)
  await tap('Сохранить', 800)
  const kept = await tankInBase()
  check(
    'сохранено без правки бака — доля та же: 0,25 и 1',
    kept?.before === 0.25 && kept?.after === 1 && kept?.note === 'бак не трогал',
    JSON.stringify(kept),
  )
  const totals = await plain()
  check(
    '«Итоги» за год: цена километра и траты по всем четырём видам',
    /всё [\d ,]+ \$\/км/.test(totals) &&
      ['Заправка\t2 записи', 'Мойка\t1 запись', 'Ремонт\t1 запись', 'Штраф\t1 запись'].every((each) => has(totals, each)),
    flat(line(totals, '/км')),
  )
}

/**
 * Двойной тап (#55, Я-49 «FamilyCore»): на каждой форме — два нажатия подряд
 * в одной задаче браузера и третье сразу после перерисовки, потом счёт живых
 * записей в базе. Первые два ловят флаг `useOnce`, третье — неактивную кнопку
 * и постоянный номер новой записи. Сбой записи — кнопка снова доступна,
 * введённое на месте, повтор второй записи не заводит. Своё — точки «Гараж»
 * и «Дача», машины «Нива» и «Ока»; за собой не убирает — записи нужны дальше.
 */
async function doubleTapScenario() {
  const tap = async (label, wait = 500) => {
    await act(`byText('button', ${JSON.stringify(label)})?.click()`)
    await sleep(wait)
  }
  const value = (name) => run(`document.querySelector('[name="${name}"]')?.value ?? null`)
  /** Живые записи хранилища — мимо экрана. */
  const live = (store) =>
    run(`new Promise((done) => {
      const open = indexedDB.open('avto')
      open.onsuccess = () => {
        const all = open.result.transaction('${store}').objectStore('${store}').getAll()
        all.onsuccess = () => { open.result.close(); done(all.result.filter((each) => !each.deleted)) }
      }
    })`)
  const count = async (store) => (await live(store)).length
  /** «Сохранить» той формы, где стоит поле, — выражение на странице. */
  const submitOf = (name) => `field('${name}').closest('form').querySelector('[type="submit"]')`
  const button = (label) => `byText('button', ${JSON.stringify(label)})`
  /** Нажатия по кнопке; отдаёт, стала ли она неактивной, пока первое пишется. */
  const press = async (target) => {
    const off = await act(`
      const button = ${target}
      button.click()
      button.click()
      return Promise.resolve().then(() => {
        const off = button.disabled
        button.click()
        return off
      })
    `)
    await sleep(800)
    return off
  }
  /** Нажатия по кнопке — и сколько живых записей прибавилось. */
  const once = async (what, store, target, expected = 1) => {
    const before = await count(store)
    const off = await press(target)
    const added = (await count(store)) - before
    check(`двойной тап: ${what}`, added === expected && off === true, `прибавилось ${added}, кнопка ${off ? 'неактивна' : 'активна'}`)
  }
  /** Запись в хранилище `name` падает, остальные идут. Метка `dirty` пишется после самой записи: её сбой — сбой после записи. */
  const breakStore = (name) =>
    run(`(() => {
      window.__put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === '${name}') throw new Error('сбой прогона')
        return window.__put.apply(this, args)
      }
    })()`)
  const mendStores = () => run(`(() => { IDBObjectStore.prototype.put = window.__put })()`)
  const enabled = (target) => act(`return ${target}.disabled === false`)

  // ─ Точки: форма, открытая второй раз, — новая запись, а не правка прошлой.
  await go('/routes')
  await waitFor(`document.querySelector('.routes .fold__btn') !== null`, 'вкладка «Маршруты»')
  await unfold('Точки')
  for (const name of ['Гараж', 'Дача']) {
    await tap('Добавить точку')
    await act(`set(field('point-name'), '${name}'); set(field('point-city'), 'Тверь')`)
    await sleep(200)
    await once(`точка «${name}» — одна`, 'points', submitOf('point-name'))
  }
  const names = (await live('points')).map((point) => point.name)
  check('две точки подряд — обе в базе', names.includes('Гараж') && names.includes('Дача'), names.join(', '))

  // ─ Маршрут.
  await tap('Добавить маршрут')
  await act(`choose(field('route-from'), optionByText('route-from', 'Гараж')); choose(field('route-to'), optionByText('route-to', 'Дача')); set(field('route-name'), 'напрямик')`)
  await sleep(200)
  await once('маршрут — один', 'routes', submitOf('route-name'))

  // ─ Поездка вручную; следом — сбой после записи: повтор переписывает ту же.
  const newTrip = async (minutes) => {
    await tap('Вписать поездку')
    await act(`choose(field('trip-route'), optionByText('trip-route', 'Гараж → Дача · напрямик')); set(field('trip-start'), '07:20'); set(field('trip-minutes'), '${minutes}')`)
    await sleep(200)
  }
  await newTrip(41)
  await once('поездка вручную — одна', 'trips', submitOf('trip-minutes'))
  await newTrip(43)
  const tripsBefore = await count('trips')
  await breakStore('dirty')
  await act(`${submitOf('trip-minutes')}.click()`)
  await sleep(600)
  await mendStores()
  check(
    'сбой записи поездки: ошибка видна, минуты на месте, «Сохранить» снова доступна',
    has(await screen(), 'не записалось: Error: сбой прогона') && (await value('trip-minutes')) === '43' && (await enabled(submitOf('trip-minutes'))) === true,
    line(await screen(), 'не записалось'),
  )
  await press(submitOf('trip-minutes'))
  const tripsAdded = (await count('trips')) - tripsBefore
  check('сбой после записи и повтор — поездка одна', tripsAdded === 1, `прибавилось ${tripsAdded}`)

  // ─ Замер: «Приехал» и «Вписать минуты».
  const start = async () => {
    await act(`[...document.querySelectorAll('.pair__route')].find((el) => el.textContent.includes('напрямик')).querySelector('button').click()`)
    await sleep(600)
  }
  await start()
  await once('«Приехал» — поездка одна', 'trips', button('Приехал'))
  await start()
  await tap('Вписать минуты', 300)
  await act(`set(field('timer-minutes'), '47')`)
  await sleep(200)
  await once('«Вписать минуты» — поездка одна', 'trips', submitOf('timer-minutes'))

  // ─ Место и отметка.
  await go('/routes/parkings')
  await waitFor(`document.querySelector('.parkings .row') !== null`, 'экран мест')
  await tap('Добавить место')
  await act(`set(field('parking-where'), 'у гаража'); set(field('parking-city'), 'Тверь')`)
  await sleep(200)
  await once('место — одно', 'parkings', submitOf('parking-where'))
  await tap('Отметить')
  await act(`choose(field('visit-place'), optionByText('visit-place', 'у гаража · Тверь'))`)
  await sleep(200)
  await tap('сразу', 200)
  await once('отметка — одна', 'parkingVisits', submitOf('visit-place'))

  // ─ Машины: форма внутри общего блока. Две подряд — две; архив и удаление — тоже по одному разу.
  await go('/settings')
  await unfold('Машины')
  for (const name of ['Нива', 'Ока']) {
    await tap('Добавить машину')
    await act(`set(field('car-name'), '${name}')`)
    await sleep(200)
    await once(`машина «${name}» — одна`, 'cars', submitOf('car-name'))
  }
  const cars = (await live('cars')).map((car) => car.name)
  check('две машины подряд — обе в базе', cars.includes('Нива') && cars.includes('Ока'), cars.join(', '))
  const openCar = async (name) => {
    await act(`[...document.querySelectorAll('.car')].find((el) => el.textContent.includes('${name}')).click()`)
    await sleep(400)
  }
  const archived = async () => (await live('cars')).find((car) => car.name === 'Ока')?.archived === true
  await openCar('Ока')
  await once('«В архив» — машина в архиве', 'cars', button('В архив'), 0)
  check('машина ушла в архив', (await archived()) === true)
  await openCar('Ока')
  await once('«Вернуть из архива» — машина снова активна', 'cars', button('Вернуть из архива'), 0)
  check('машина вернулась из архива', (await archived()) === false)
  await openCar('Ока')
  await tap('Удалить', 300)
  await once('удаление машины — ушла одна', 'cars', button('Удалить'), -1)

  // ─ Регулярный план: план один; «Сделано» — одна запись и один следующий, и после сбоя тоже.
  await go('/plans')
  await waitFor(`document.querySelector('.plans .home-empty, .plans .plans__add') !== null`, 'вкладка «Планы»')
  const donePlan = async () => {
    await act(`
      const row = [...document.querySelectorAll('.plan')].find((el) => el.textContent.includes('сменить фильтр'))
      ;[...row.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Сделано').click()
    `)
    await sleep(500)
    await act(`set(field('amount'), '1500')`)
    await sleep(200)
  }
  await tap('Добавить план')
  await act(`set(field('plan-what'), 'сменить фильтр')`)
  await sleep(100)
  await tap('Регулярно', 200)
  await act(`set(field('plan-every'), '6')`)
  await sleep(200)
  await once('план — один', 'plans', submitOf('plan-what'))

  await donePlan()
  const entriesBefore = await count('entries')
  await once('«Сделано» у регулярного — следующий план один', 'plans', submitOf('amount'))
  const entriesAdded = (await count('entries')) - entriesBefore
  check('«Сделано» — запись «Ремонт» одна', entriesAdded === 1, `прибавилось ${entriesAdded}`)

  await donePlan()
  const before = { plans: await count('plans'), entries: await count('entries') }
  await breakStore('dirty')
  await act(`${submitOf('amount')}.click()`)
  await sleep(600)
  await mendStores()
  check(
    'сбой «Сделано»: ошибка видна, сумма на месте, «Сохранить» снова доступна',
    has(await screen(), 'не записалось: Error: сбой прогона') && (await value('amount')) === '1500' && (await enabled(submitOf('amount'))) === true,
    line(await screen(), 'не записалось'),
  )
  await press(submitOf('amount'))
  const added = { plans: (await count('plans')) - before.plans, entries: (await count('entries')) - before.entries }
  check('сбой «Сделано» и повтор — запись одна, следующий план один', added.plans === 1 && added.entries === 1, JSON.stringify(added))

  // «Без траты» и «Вернуть в планы» (#57): следующий заводится и убирается один.
  // Сумма стёрта: над набранной записью «Без траты» сначала спрашивает (#90) — это в `leaveScenario`.
  await donePlan()
  await act(`set(field('amount'), '')`)
  await sleep(200)
  const entriesFree =await count('entries')
  await once('«Без траты» у регулярного — следующий план один', 'plans', button('Без траты'))
  check('«Без траты» — записей журнала не прибавилось', (await count('entries')) === entriesFree)
  await unfold('Сделано')
  await act(`[...document.querySelectorAll('.plans .car')].find((el) => el.textContent.includes('без траты')).click()`)
  await sleep(500)
  await tap('Вернуть в планы', 300)
  await once('«Вернуть в планы» — следующий убран один', 'plans', button('Вернуть в планы'), -1)

  // ─ Запись журнала.
  await go('/')
  await waitFor(HOME_READY, 'журнал перед двойным тапом')
  await tap('Добавить запись')
  await tap('Мойка', 200)
  await act(`set(field('amount'), '777')`)
  await sleep(200)
  await once('запись журнала — одна', 'entries', submitOf('amount'))
}

/**
 * Далёкий год (#89, Р-46): 1026 вместо 2026 — «Сохранить» спрашивает и не
 * пишет, сколько ни нажимай; год поправлен или отмечена галочка — пишет.
 * Записи журнала — полным путём, у остальных форм — что вопрос есть, а база не
 * тронута. Точки, место, маршрут и план — от двойного тапа, поэтому после него.
 */
async function farYearScenario() {
  const FAR = '1026-12-15'
  const ASK = '15.12.1026 — год верный?'
  const AGREE = 'Да, 1026 год'
  const tap = async (label, wait = 500) => {
    await act(`byText('button', ${JSON.stringify(label)})?.click()`)
    await sleep(wait)
  }
  const type = async (name, value) => {
    await act(`set(field('${name}'), '${value}')`)
    await sleep(200)
  }
  /** Хранилище целиком, с метками удаления, — мимо экрана. */
  const rows = (store) =>
    run(`new Promise((done) => {
      const open = indexedDB.open('avto')
      open.onsuccess = () => {
        const all = open.result.transaction('${store}').objectStore('${store}').getAll()
        all.onsuccess = () => { open.result.close(); done(all.result) }
      }
    })`)
  const submitOf = (name) => `field('${name}').closest('form').querySelector('[type="submit"]')`
  const save = async (name, wait = 700) => {
    await act(`${submitOf(name)}.click()`)
    await sleep(wait)
  }
  /** Вопрос на экране: текст, отмечена ли галочка. Нет его — null. */
  const question = () =>
    run(`(() => {
      const box = document.querySelector('[name="far-year"]')
      return box && { text: box.closest('.confirm').innerText.replace(/\\s+/g, ' '), agreed: box.checked }
    })()`)
  const asks = (seen) => has(seen?.text, ASK) && has(seen?.text, AGREE)
  const agree = async () => {
    await act(`field('far-year').click()`)
    await sleep(200)
  }
  /** Два нажатия подряд и третье после перерисовки: вопрос есть, форма открыта, хранилище прежнее. */
  const refuses = async (what, store, name) => {
    const before = JSON.stringify(await rows(store))
    await act(`const button = ${submitOf(name)}; button.click(); button.click()`)
    await sleep(500)
    await act(`${submitOf(name)}?.click()`)
    await sleep(500)
    const seen = await question()
    const kept = JSON.stringify(await rows(store)) === before
    const opened = await run(`document.querySelector('[name="${name}"]')?.value ?? null`)
    check(`${what}, 1026 год: нажатия «Сохранить» — вопрос, форма открыта, база не тронута`, asks(seen) && seen.agreed === false && kept && opened === FAR, `${seen?.text}; ${kept ? 'прежняя' : 'изменилась'}`)
  }

  await go('/')
  await waitFor(HOME_READY, 'журнал перед далёким годом')
  const today = await run(`(() => { const d = new Date(); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((each) => String(each).padStart(2, '0')).join('-') })()`)
  const newWash = async (amount, date) => {
    await tap('Добавить запись')
    await tap('Мойка', 200)
    await type('amount', amount)
    await type('date', date)
  }
  const washes = async (amount) => (await rows('entries')).filter((each) => each.amount === amount)

  // ─ Сначала другие ошибки; потом вопрос; год поправлен — вопроса нет.
  await newWash('', FAR)
  await save('date')
  check('нет суммы и год 1026 — сначала о сумме', has(await screen(), 'Укажите сумму') && (await question()) === null)
  await type('amount', '611')
  await refuses('мойка', 'entries', 'date')
  await type('date', today)
  check('год поправлен — вопрос ушёл', (await question()) === null)
  await save('date')
  const fixed = await washes(611)
  check('поправленная мойка сохранилась без вопроса', fixed.length === 1 && fixed[0].date === today && (await question()) === null, JSON.stringify(fixed))

  // ─ Галочка — на эту дату: сменили на другую далёкую — спрошено снова.
  await newWash('612', '1027-12-15')
  await save('date')
  await agree()
  await type('date', FAR)
  check('пока год набирают, вопроса нет — до «Сохранить»', (await question()) === null)
  await refuses('мойка с галочкой на другой год', 'entries', 'date')
  await agree()
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 2, mobile: true })
  await sleep(400)
  const narrow = await run(`(() => {
    const row = field('far-year').closest('label')
    const parts = [row.closest('.confirm'), ...row.closest('.confirm').querySelectorAll('*')]
    const page = document.documentElement
    const inside = parts.every((el) => { const box = el.getBoundingClientRect(); return box.left >= 0 && box.right <= page.clientWidth && el.scrollWidth <= Math.max(el.clientWidth, Math.ceil(box.width)) })
    return { inside, checked: field('far-year').checked, height: row.getBoundingClientRect().height, sideways: page.scrollWidth - page.clientWidth }
    function field(name) { return document.querySelector('[name="' + name + '"]') }
  })()`)
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)
  check('вопрос с галочкой на 320 px: целиком, строка от 44 px, прокрутки вбок нет', narrow?.inside === true && narrow.checked === true && narrow.height >= 44 && narrow.sideways <= 0, JSON.stringify(narrow))
  await save('date')
  const old = await washes(612)
  check('с галочкой мойка сохранилась как есть — 1026 годом', old.length === 1 && old[0].date === FAR, JSON.stringify(old))

  // ─ Правка: дату не трогали — вопроса нет.
  await act(`[...document.querySelectorAll('.entry')].find((el) => /(^|\\D)612\\D/.test(el.textContent)).click()`)
  await sleep(500)
  await type('amount', '613')
  await save('date')
  const edited = await washes(613)
  check('правка суммы у записи 1026 года — без вопроса', edited.length === 1 && edited[0].id === old[0]?.id && edited[0].date === FAR && (await question()) === null, JSON.stringify(edited))

  // ─ Оплаченный штраф: сомнительны обе даты — обе в вопросе.
  await tap('Добавить запись')
  await tap('Штраф', 200)
  await type('amount', '614')
  await type('date', FAR)
  await act(`field('paid').click()`)
  await sleep(200)
  await type('paidDate', '2062-12-20')
  await save('date')
  const both = await question()
  check('штраф с двумя далёкими датами — в вопросе обе', has(both?.text, '15.12.1026 и 20.12.2062 — годы верные?') && has(both?.text, 'Да, 1026 и 2062 годы') && (await washes(614)).length === 0, both?.text)
  await tap('Отмена')

  // ─ План и «Без траты».
  await go('/plans')
  await waitFor(`document.querySelector('.plans .plans__add') !== null`, 'вкладка «Планы»')
  await tap('Добавить план')
  await type('plan-what', 'опечатка в годе')
  await tap('К дате', 200)
  await type('plan-date', FAR)
  await refuses('план', 'plans', 'plan-date')
  await tap('Отмена')
  await act(`[...document.querySelector('.plan').querySelectorAll('button')].find((el) => el.textContent.trim() === 'Сделано').click()`)
  await sleep(500)
  await type('done-date', FAR)
  await refuses('«Без траты»', 'plans', 'done-date')

  // ─ Поездка и отметка места.
  await go('/routes')
  await waitFor(`document.querySelector('.pair__route') !== null`, 'вкладка «Маршруты»')
  await tap('Вписать поездку')
  await type('trip-start', '07:20')
  await type('trip-minutes', '41')
  await type('trip-date', FAR)
  await refuses('поездка', 'trips', 'trip-date')
  await tap('Отмена')
  await go('/routes/parkings')
  await waitFor(`document.querySelector('.parkings .parking') !== null`, 'экран мест')
  await tap('Отметить')
  await tap('сразу', 200)
  await type('visit-date', FAR)
  await refuses('отметка места', 'parkingVisits', 'visit-date')
  await tap('Отмена')
}

/**
 * «Назад» и вкладка не поверх набранного (#90, Р-47): каждая из девяти форм —
 * набрать, «Назад», вопрос, «Остаться» — на месте; записать, «Назад» — вопроса
 * нет. Дальше — кнопки, которые закрывают форму заодно, и формы, открытые из
 * пары точек и из места. Новой форме — своя строка в списке `keeps`.
 * Точки, маршрут, место и план — от двойного тапа, поэтому после него.
 */
async function leaveScenario() {
  const tap = async (label, wait = 500) => {
    await act(`byText('button', ${JSON.stringify(label)})?.click()`)
    await sleep(wait)
  }
  const type = async (name, value) => {
    await act(`set(field('${name}'), ${JSON.stringify(value)})`)
    await sleep(200)
  }
  const value = (name) => run(`document.querySelector('[name="${name}"]')?.value ?? null`)
  const hash = () => run('location.hash')
  const asked = () => run(`document.querySelector('dialog.leave[open]') !== null`)
  const back = async () => {
    await run('history.back()')
    await sleep(700)
  }
  const stay = () => tap('Остаться')
  const leave = () => tap('Уйти без сохранения', 1000)
  const save = async (name) => {
    await act(`field('${name}').closest('form').querySelector('[type="submit"]').click()`)
    await sleep(900)
  }
  /** Живые записи хранилища — мимо экрана. */
  const live = (store) =>
    run(`new Promise((done) => {
      const open = indexedDB.open('avto')
      open.onsuccess = () => {
        const all = open.result.transaction('${store}').objectStore('${store}').getAll()
        all.onsuccess = () => { open.result.close(); done(all.result.filter((each) => !each.deleted)) }
      }
    })`)
  const button = (label) => `[...document.querySelectorAll('button')].some((el) => el.textContent.trim() === ${JSON.stringify(label)})`
  /** Экран `to` поверх `from`: «Назад» с первой записи истории увёл бы из приложения. */
  const come = async (from, to, label) => {
    await go(from)
    await go(to)
    await waitFor(button(label), `${to}: «${label}»`)
  }
  const pick = async (selector, text) => {
    await act(`[...document.querySelectorAll('${selector}')].find((el) => el.textContent.includes(${JSON.stringify(text)})).click()`)
    await sleep(500)
  }

  const keeps = async ({ what, from = '/', to, fold, label, before, name, text, store = null }) => {
    await come(from, to, fold ?? label)
    if (fold) await unfold(fold)
    if (label) await tap(label)
    await before?.()
    await type(name, text)
    await back()
    const question = await asked()
    await stay()
    const kept = await value(name)
    check(
      `${what}: набрано, «Назад» — вопрос; «Остаться» — набранное на месте`,
      question === true && (await asked()) === false && kept === text && (await hash()) === `#${to}`,
      `вопрос ${question ? 'есть' : 'не задан'}; ${kept}; ${await hash()}`,
    )
    if (store) await store()
    else await save(name)
    const closed = store !== null || (await value(name)) === null
    await back()
    check(
      `${what}: записано, «Назад» — вопроса нет, экран прежний`,
      closed && (await asked()) === false && (await hash()) === `#${from}`,
      `форма ${closed ? 'закрыта' : 'открыта'}; ${await hash()}`,
    )
  }

  await keeps({ what: 'запись журнала', from: '/plans', to: '/', label: 'Добавить запись', before: () => tap('Мойка', 200), name: 'amount', text: '321' })
  await keeps({ what: 'точка', to: '/routes', fold: 'Точки', label: 'Добавить точку', name: 'point-name', text: 'Баня' })
  await keeps({ what: 'маршрут', to: '/routes', label: 'Добавить маршрут', name: 'route-name', text: 'в объезд' })
  await keeps({ what: 'поездка', to: '/routes', label: 'Вписать поездку', before: () => type('trip-start', '07:20'), name: 'trip-minutes', text: '33' })
  await keeps({ what: 'место', to: '/routes/parkings', label: 'Добавить место', name: 'parking-where', text: 'у бани' })
  await keeps({ what: 'отметка места', to: '/routes/parkings', label: 'Отметить', before: () => tap('сразу', 200), name: 'visit-minutes', text: '7' })
  await keeps({ what: 'план', to: '/plans', label: 'Добавить план', name: 'plan-what', text: 'помыть двигатель' })
  await keeps({ what: 'машина', to: '/settings', fold: 'Машины', label: 'Добавить машину', name: 'car-name', text: 'Лада' })
  // Поле без фокуса само не запишется — валюта ведёт себя как остальные формы.
  await keeps({
    what: 'валюта',
    to: '/settings',
    fold: 'Валюта',
    name: 'currency',
    text: 'руб.',
    store: async () => {
      await act(`[...field('currency').closest('.row').querySelectorAll('button')].find((el) => el.textContent.trim() === 'Сохранить').click()`)
      await sleep(900)
    },
  })

  // ─ Валюта с фокусом в поле: окно его забирает, поле пишется, и переход идёт сам.
  const currency = async () => (await live('prefs')).find((each) => each.id === 'prefs:main')?.currency
  await come('/', '/settings', 'Валюта')
  check('валюта записана кнопкой', (await currency()) === 'руб.', await currency())
  await type('currency', '')
  await back()
  check('пустое поле валюты, «Назад» — вопроса нет, валюта прежняя', (await asked()) === false && (await hash()) === '#/' && (await currency()) === 'руб.', await hash())
  await go('/settings')
  await waitFor(button('Валюта'), 'настройки')
  await send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await run(`document.querySelector('[name="currency"]').focus()`)
  await type('currency', 'р.')
  await back()
  await sleep(600)
  check('валюта, «Назад» прямо из поля — экран ушёл, валюта записана, вопроса нет', (await asked()) === false && (await hash()) === '#/' && (await currency()) === 'р.', `${await hash()}; ${await currency()}`)
  await send('Emulation.setFocusEmulationEnabled', { enabled: false })

  // ─ Нетронутая форма и вкладка внизу.
  await come('/plans', '/', 'Добавить запись')
  await tap('Добавить запись')
  const opened = await value('amount')
  await back()
  check('нетронутая запись, «Назад» — вопроса нет', opened === '' && (await asked()) === false && (await hash()) === '#/plans', await hash())
  await come('/routes', '/', 'Добавить запись')
  await tap('Добавить запись')
  await type('amount', '322')
  await pick('.tab', 'Планы')
  check('вкладка поверх набранного — вопрос, экран на месте', (await asked()) === true && (await hash()) === '#/' && (await value('amount')) === '322', await hash())
  await leave()
  check('«Уйти без сохранения» — экран вкладки', (await asked()) === false && (await hash()) === '#/plans', await hash())
  await back()
  await waitFor(HOME_READY, 'журнал после ухода без сохранения')
  check(
    'назад — журнал без формы, набранного в базе нет',
    (await hash()) === '#/' && (await value('amount')) === null && !(await live('entries')).some((each) => each.amount === 322),
    await hash(),
  )

  // ─ Поездка из пары и отметка из места: экран тот же, форма закрывается.
  const fromAddress = async (what, { to, row, text, label, before, name }) => {
    await come('/', to, label)
    await pick(row, text)
    const inner = await hash()
    await tap(label)
    await back()
    check(`${what}, нетронутая: «Назад» — формы и вопроса нет`, inner !== `#${to}` && (await asked()) === false && (await value(name)) === null && (await hash()) === `#${to}`, `${inner} → ${await hash()}`)
    await pick(row, text)
    await tap(label)
    await before?.()
    await type(name, '44')
    await back()
    const question = await asked()
    await leave()
    check(`${what}: «Назад», «Уйти без сохранения» — формы нет`, question === true && (await asked()) === false && (await value(name)) === null && (await hash()) === `#${to}`, `вопрос ${question ? 'есть' : 'не задан'}; ${await hash()}`)
  }
  await fromAddress('поездка из пары', { to: '/routes', row: '.pair__head', text: 'Гараж → Дача', label: 'Вписать поездку', name: 'trip-minutes' })
  await fromAddress('отметка из места', { to: '/routes/parkings', row: '.parking__open', text: 'у гаража', label: 'Отметить', name: 'visit-minutes' })
  await pick('.parking__open', 'у бани')
  await tap('Править')
  await type('parking-where', 'у старой бани')
  await tap('Удалить', 300)
  // Окно мелькнуло бы и закрылось само — считаются открытия, а не то, что осталось.
  await act(`
    const show = HTMLDialogElement.prototype.showModal
    window.__shown = 0
    HTMLDialogElement.prototype.showModal = function () { window.__shown += 1; return show.call(this) }
    document.querySelector('.confirm .btn--danger').click()
  `)
  await sleep(1000)
  check(
    'место с правкой удалено — вопроса нет, открыт список мест',
    (await run('window.__shown')) === 0 && (await asked()) === false && (await hash()) === '#/routes/parkings' && !(await live('parkings')).some((each) => each.where.includes('бани')),
    await hash(),
  )

  // ─ Машины: соседние кнопки закрывают форму заодно.
  const lada = async () => (await live('cars')).find((each) => each.name.startsWith('Лада'))
  /** Нажать — вопрос; «Остаться» — набранное на месте. */
  const guards = async (what, press, name, text) => {
    await press()
    const question = await asked()
    await stay()
    check(`${what} — вопрос; «Остаться» — набранное на месте`, question === true && (await asked()) === false && (await value(name)) === text, `вопрос ${question ? 'есть' : 'не задан'}; ${await value(name)}`)
  }
  await come('/', '/settings', 'Машины')
  await unfold('Машины')
  await pick('.car', 'Лада')
  await pick('.car', 'Нива')
  check('форма машины нетронута, другая машина — без вопроса', (await asked()) === false && (await value('car-name')) === 'Нива', await value('car-name'))
  await pick('.car', 'Лада')
  await type('car-name', 'Лада 2')
  await guards('машина с правкой: другая машина', () => pick('.car', 'Нива'), 'car-name', 'Лада 2')
  await guards('машина с правкой: «Добавить машину»', () => tap('Добавить машину'), 'car-name', 'Лада 2')
  await guards('машина с правкой: «В архив»', () => tap('В архив'), 'car-name', 'Лада 2')
  check('до ответа машина не в архиве', !(await lada()).archived)
  await tap('В архив')
  await leave()
  const gone = await lada()
  check('«В архив», «Уйти без сохранения» — машина в архиве, название прежнее', gone.archived === true && gone.name === 'Лада' && (await value('car-name')) === null, JSON.stringify(gone))
  await pick('.car', 'Лада')
  await type('car-name', 'Лада 2')
  await guards('машина с правкой: «Вернуть из архива»', () => tap('Вернуть из архива'), 'car-name', 'Лада 2')
  await tap('Вернуть из архива')
  await leave()
  check('«Вернуть из архива», «Уйти без сохранения» — машина активна', !(await lada()).archived && (await value('car-name')) === null)

  // ─ Импорт: смена машины стирает вставленный ответ.
  await unfold('Импорт записей')
  const pasted = () => run(`document.querySelector('.import__text')?.value ?? null`)
  const target = () => run(`document.querySelector('[name="import-car"]').selectedOptions[0].textContent.trim()`)
  const retarget = async () => {
    await act(`choose(field('import-car'), optionByText('import-car', 'Лада'))`)
    await sleep(500)
  }
  const was = await target()
  await act(`set(document.querySelector('.import__text'), 'ответ ИИ')`)
  await sleep(200)
  await pick('.car', 'Нива')
  await pick('.car', 'Лада')
  check('набран только импорт — форма машины сменяется без вопроса', (await asked()) === false && (await value('car-name')) === 'Лада')
  await tap('Отмена')
  await retarget()
  const question = await asked()
  await stay()
  check('импорт с ответом ИИ: другая машина — вопрос; «Остаться» — и текст, и машина прежние', was !== 'Лада' && question === true && (await pasted()) === 'ответ ИИ' && (await target()) === was, `${was} → ${await target()}; ${await pasted()}`)
  await retarget()
  await leave()
  check('импорт: «Уйти без сохранения» — машина другая, поле пустое', (await pasted()) === '' && (await target()) === 'Лада', `${await target()}; ${await pasted()}`)
  await retarget()
  check('импорт без вставленного — машина меняется без вопроса', (await asked()) === false)

  // ─ Планы: «Без траты» над набранной записью, «Вернуть в планы» у правленого.
  const plans = async () => (await live('plans')).filter((each) => each.what === 'сменить фильтр')
  const free = async () => (await plans()).filter((each) => each.doneDate !== undefined && each.entryId === undefined)
  await come('/', '/plans', 'Добавить план')
  await act(`
    const row = [...document.querySelectorAll('.plan')].find((el) => el.textContent.includes('сменить фильтр'))
    ;[...row.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Сделано').click()
  `)
  await sleep(500)
  await type('amount', '1500')
  const day = await value('done-date')
  await type('done-date', '')
  await tap('Без траты')
  check('«Без траты» без дня над набранной записью — сначала о дне, а не вопрос', (await asked()) === false && (await value('amount')) === '1500')
  await type('done-date', day)
  const [plansBefore, entriesBefore, freeBefore] = [(await plans()).length, (await live('entries')).length, (await free()).length]
  await guards('«Без траты» над набранной записью', () => tap('Без траты'), 'amount', '1500')
  check('до ответа план не сделан', (await free()).length === freeBefore)
  await tap('Без траты')
  await leave()
  check('«Без траты», «Уйти без сохранения» — план сделан, записи нет', (await free()).length === freeBefore + 1 && (await live('entries')).length === entriesBefore && (await value('amount')) === null, `сделано ${(await free()).length}`)
  await unfold('Сделано')
  await pick('.plans .car', 'без траты')
  await type('plan-note', 'правка')
  await tap('Вернуть в планы', 300)
  check('«Вернуть в планы» у правленого — сначала свой вопрос', (await asked()) === false)
  await guards('«Вернуть в планы» у правленого плана', () => tap('Вернуть в планы'), 'plan-note', 'правка')
  await tap('Вернуть в планы')
  await leave()
  const returned = await plans()
  check('«Вернуть в планы», «Уйти без сохранения» — план вернулся без правки', (await free()).length === freeBefore && returned.length === plansBefore && !returned.some((each) => each.note === 'правка') && (await value('plan-note')) === null, `планов ${returned.length} из ${plansBefore}`)
}

/**
 * Импорт держит машину, с которой открыт (#96, Р-48): вставлен ответ ИИ — смена
 * главной и «В архив» машины импорта не трогают ни текст, ни машину; другая в
 * списке — вопрос. Свои машины — «Волга», «Чайка» и «Победа»: удаляет их за собой.
 */
async function importCarScenario() {
  const TEXT = 'ответ ИИ для «Волги»'
  const tap = async (label, wait = 600) => {
    await act(`byText('button', ${JSON.stringify(label)}).click()`)
    await sleep(wait)
  }
  const pick = async (name) => {
    await act(`[...document.querySelectorAll('.car')].find((el) => el.textContent.includes(${JSON.stringify(name)})).click()`)
    await sleep(500)
  }
  const choose = async (name, label) => {
    await act(`choose(field('${name}'), optionByText('${name}', ${JSON.stringify(label)}))`)
    await sleep(600)
  }
  const option = (name) => run(`document.querySelector('[name="${name}"]')?.selectedOptions[0]?.textContent.trim() ?? null`)
  const pasted = () => run(`document.querySelector('.import__text')?.value ?? null`)
  const asked = () => run(`document.querySelector('dialog.leave[open]') !== null`)
  const seen = async () => `главная ${await option('main-car')}; импорт ${await option('import-car')}; ${await pasted()}`
  /** Текст и машина импорта — те, с которыми блок открыли; вопроса не было. */
  const kept = async (what, car) =>
    check(what, (await asked()) === false && (await pasted()) === TEXT && (await option('import-car')) === car, await seen())
  const settings = async () => {
    await go('/')
    await waitFor(HOME_READY, 'журнал перед импортом')
    await go('/settings')
    await waitFor(`document.querySelector('.fold__btn') !== null`, 'настройки для импорта')
    await unfold('Машины')
  }

  await settings()
  // Блок помнится раскрытым с прошлого сценария: свернуть и зайти заново — первый показ нужен уже после выбора главной.
  await act(`[...document.querySelectorAll('.fold__btn[aria-expanded="true"]')].find((el) => el.textContent.trim() === 'Импорт записей')?.click()`)
  await sleep(400)
  await settings()
  for (const name of ['Волга', 'Чайка', 'Победа']) {
    await tap('Добавить машину')
    await act(`set(field('car-name'), ${JSON.stringify(name)})`)
    await sleep(200)
    await act(`field('car-name').closest('form').querySelector('[type="submit"]').click()`)
    await sleep(900)
  }
  await choose('main-car', 'Волга')
  await unfold('Импорт записей')
  await waitFor(`document.querySelector('[name="import-car"]') !== null`, 'машина импорта')
  check('импорт открыт — машина главная', (await option('import-car')) === 'Волга', await seen())

  await act(`set(document.querySelector('.import__text'), ${JSON.stringify(TEXT)})`)
  await sleep(200)
  await choose('main-car', 'Чайка')
  check('главная сменилась', (await option('main-car')) === 'Чайка', await seen())
  await kept('вставлен ответ, сменили главную — текст и машина импорта прежние', 'Волга')

  await pick('Волга')
  await tap('В архив', 900)
  await kept('машину импорта убрали в архив — текст и машина прежние', 'Волга · в архиве')

  await choose('import-car', 'Победа')
  const question = await asked()
  await tap('Остаться')
  check('другая машина в списке импорта — вопрос', question === true, `вопрос ${question ? 'есть' : 'не задан'}`)
  await kept('«Остаться» — текст и машина импорта прежние', 'Волга · в архиве')
  await choose('import-car', 'Победа')
  await tap('Уйти без сохранения', 900)
  check('«Уйти без сохранения» — выбранная машина, поле пустое', (await option('import-car')) === 'Победа' && (await pasted()) === '', await seen())
  await choose('main-car', 'Нива')
  check('выбранная в импорте тоже не идёт за главной', (await option('import-car')) === 'Победа', await seen())

  await pick('Победа')
  await tap('Удалить', 400)
  await act(`document.querySelector('.confirm .btn--danger').click()`)
  await sleep(900)
  check('машину импорта удалили — подставлена по умолчанию, главная', (await option('import-car')) === 'Нива', await seen())

  await choose('main-car', 'Чайка')
  await settings()
  await waitFor(`document.querySelector('[name="import-car"]') !== null`, 'машина импорта после ухода с экрана')
  check('ушли с экрана и вернулись — снова главная', (await option('import-car')) === 'Чайка', await seen())

  for (const name of ['Волга', 'Чайка']) {
    await pick(name)
    await tap('Удалить', 400)
    await act(`document.querySelector('.confirm .btn--danger').click()`)
    await sleep(900)
  }
}

/**
 * Правка поверх свежей записи (#97, Р-49): вторая вкладка того же браузера —
 * второе окно человека, и правка в ней доходит до первой так же. Там сумма,
 * здесь заметка — в базе обе; одно поле — остаётся здешнее, и форма об этом
 * говорит; удалили там — «Сохранить» здесь ничего не заводит и спрашивает.
 * Последнее — у всех восьми форм одной функцией `goneThere`: новой форме —
 * своя строка. Точки, маршруты, поездки и план — от прежних сценариев части;
 * машину «Правка», её запись и место «у правки» заводит сам.
 */
async function editedScenario() {
  // Форм восемь, и каждая открывается в двух окнах: ждать появления, а не время, — иначе часть не уложится в срок.
  const press = async (find, what) => {
    await waitFor(`(${find}) instanceof Element`, what)
    await act(`(${find}).click()`)
    await sleep(150)
  }
  const tap = (label) => press(`[...document.querySelectorAll('button')].find((el) => el.textContent.trim() === ${JSON.stringify(label)})`, `кнопка «${label}»`)
  const pick = (selector, text) => press(`[...document.querySelectorAll('${selector}')].find((el) => el.textContent.includes(${JSON.stringify(text)}))`, `${selector}: «${text}»`)
  const type = async (name, value) => {
    await waitFor(`document.querySelector('[name="${name}"]') !== null`, `поле ${name}`)
    await act(`set(field('${name}'), ${JSON.stringify(value)})`)
    await sleep(100)
  }
  const value = (name) => run(`document.querySelector('[name="${name}"]')?.value ?? null`)
  const asked = () => run(`document.querySelector('dialog.leave[open]') !== null`)
  const button = (label) => run(`[...document.querySelectorAll('button')].some((el) => el.textContent.trim() === ${JSON.stringify(label)})`)
  /** Ответ формы; нет его — пусто. */
  const note = () => run(`document.querySelector('form [role="alert"]')?.innerText ?? ''`)
  /** «Сохранить» — и форма закрылась или ответила. */
  const save = async (name) => {
    await act(`field('${name}').closest('form').querySelector('[type="submit"]').click()`)
    await sleep(150)
    await waitFor(`document.querySelector('[name="${name}"]') === null || document.querySelector('form [role="alert"]') !== null`, `${name}: записано`)
    await sleep(150)
  }
  /** «Удалить» в открытой форме — и формы больше нет. */
  const remove = async () => {
    await tap('Удалить')
    await press(`document.querySelector('.confirm .btn--danger')`, 'вопрос перед удалением')
    await waitFor(`document.querySelector('.confirm') === null`, 'удалено')
    await sleep(150)
  }
  /** Все записи хранилища вместе с метками удаления — мимо экрана. */
  const all = (store) =>
    run(`new Promise((done) => {
      const open = indexedDB.open('avto')
      open.onsuccess = () => {
        const got = open.result.transaction('${store}').objectStore('${store}').getAll()
        got.onsuccess = () => { open.result.close(); done(got.result) }
      }
    })`)
  const live = async (store) => (await all(store)).filter((each) => !each.deleted)

  const { there, close } = await secondTab()

  /** Экран с нуля: форма, открытая раньше, закрыта. */
  const come = async (path, ready) => {
    for (const hash of [path === '/' ? '/plans' : '/', path]) {
      await run(`location.hash = ${JSON.stringify(hash)}`)
      await sleep(200)
    }
    await waitFor(`document.querySelector(${JSON.stringify(ready)}) !== null`, `${path}: ${ready}`)
  }
  /** Раскрыть блок; на экране он всегда, а раскрыт ли — помнит устройство. */
  const reveal = async (title) => {
    await waitFor(`[...document.querySelectorAll('.fold__btn')].some((el) => el.textContent.trim() === ${JSON.stringify(title)})`, `блок «${title}»`)
    await sleep(150)
    await act(`
      const button = [...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === ${JSON.stringify(title)})
      if (button.getAttribute('aria-expanded') === 'false') button.click()
    `)
    await sleep(100)
  }
  const pair = async () => {
    await come('/routes', '.pair__head')
    await pick('.pair__head', 'Гараж → Дача')
  }
  const place = async () => {
    await come('/routes/parkings', '.parking__open')
    await pick('.parking__open', 'у правки')
  }
  const car = async () => {
    await come('/settings', '.fold__btn')
    await reveal('Машины')
    await pick('.car', 'Правка')
  }
  const entry = async () => {
    await come('/', '.entry')
    await pick('.entry', 'АЗС правки')
  }
  const plan = async () => {
    await come('/plans', '.plan__open')
    await pick('.plan__open', 'помыть двигатель')
  }

  // ─ Своё: машина, заправка на ней, место с отметкой.
  await come('/settings', '.fold__btn')
  await reveal('Машины')
  await tap('Добавить машину')
  await type('car-name', 'Правка')
  await save('car-name')
  await come('/', '.journal')
  await tap('Добавить запись')
  await act(`choose(field('car'), optionByText('car', 'Правка'))`)
  await sleep(200)
  await type('station', 'АЗС правки')
  await type('liters', '40')
  await type('price', '50')
  await save('station')
  await come('/routes/parkings', '.parkings .row')
  await tap('Добавить место')
  await type('parking-where', 'у правки')
  await type('parking-city', 'Тверь')
  await save('parking-where')
  await place()
  await tap('Отметить')
  await tap('сразу')
  await save('visit-minutes')

  // ─ Там — сумма, здесь — примечание: целы обе.
  const mine = async () => (await live('entries')).find((each) => each.station === 'АЗС правки')
  await entry()
  await there(async () => {
    await entry()
    await type('price', '')
    await type('amount', '2200')
    await save('amount')
  })
  const seenAmount = await value('amount')
  await type('note', 'дописал здесь')
  await save('note')
  const both = await mine()
  check(
    'в двух окнах: там сумма, здесь примечание — в базе обе, форма закрылась без вопросов',
    seenAmount === '2000' && both.amount === 2200 && both.price === 55 && both.liters === 40 && both.note === 'дописал здесь' && (await value('note')) === null,
    JSON.stringify(both),
  )

  // ─ Одно поле там и тут: осталось здешнее, форма говорит; вернули прежнее — записалось.
  await entry()
  await there(async () => {
    await entry()
    await type('note', 'правка там')
    await save('note')
  })
  await type('note', 'правка здесь')
  await save('note')
  const answer = await note()
  check(
    'одно поле в двух окнах: записано здешнее, форма называет поле',
    (await mine()).note === 'правка здесь' && has(answer, 'Записано.') && has(answer, 'примечание') && has(answer, 'Осталось ваше'),
    answer,
  )
  await type('note', 'дописал здесь')
  await save('note')
  check('после ответа вернули прежнее — записалось, форма закрылась', (await mine()).note === 'дописал здесь' && (await value('note')) === null, JSON.stringify(await mine()))

  // ─ Машина: то же в форме, которой черновик держат «Настройки»; записанное не держит уход.
  const mineCar = async () => (await live('cars')).find((each) => each.name.startsWith('Правка'))
  await car()
  await there(async () => {
    await car()
    await type('car-plate', 'А001АА')
    await type('car-tank', '45')
    await save('car-plate')
  })
  await type('car-plate', 'В002ВВ')
  await save('car-plate')
  const carAnswer = await note()
  const changed = await mineCar()
  check(
    'машина: госномер здешний, бак — из другого окна, форма говорит',
    changed.plate === 'В002ВВ' && changed.tank === 45 && has(carAnswer, 'госномер') && !has(carAnswer, 'бак'),
    `${JSON.stringify(changed)}; ${carAnswer}`,
  )
  await pick('.tab', 'Планы')
  check('ответ на экране, а всё записано — вкладка открывается без вопроса', (await asked()) === false && (await run('location.hash')) === '#/plans', await run('location.hash'))

  // ─ План открыли и сохранили без правки: время прежнее.
  const minePlan = async () => (await live('plans')).find((each) => each.what === 'помыть двигатель')
  const planBefore = await minePlan()
  await plan()
  await save('plan-what')
  const planAfter = await minePlan()
  check('план сохранён без правки — запись не тронута', planAfter.updatedAt === planBefore.updatedAt && (await value('plan-what')) === null, `${planBefore.updatedAt} → ${planAfter.updatedAt}`)

  /** Открыто здесь, удалено там: «Сохранить» — вопрос и ни одной новой записи; «вернуть» — та же запись с правкой. */
  const goneThere = async ({ what, store, form, name, text, key }) => {
    const before = { all: (await all(store)).length, ids: (await live(store)).map((each) => each.id) }
    await form()
    const title = await run(`document.querySelector('.entry-form__title')?.textContent ?? ''`)
    await there(async () => {
      await form()
      await remove()
    })
    await sleep(300)
    const left = (await live(store)).map((each) => each.id)
    const [id] = before.ids.filter((each) => !left.includes(each))
    await type(name, text)
    await save(name)
    const said = await note()
    check(
      `${what}: удалили там, «Сохранить» здесь — вопрос, записей не прибавилось, набранное на месте`,
      left.length === before.ids.length - 1 &&
        (await live(store)).length === left.length &&
        (await all(store)).length === before.all &&
        has(said, 'эту запись удалили') &&
        (await value(name)) === text &&
        (await run(`document.querySelector('.entry-form__title')?.textContent ?? ''`)) === title,
      `живых ${before.ids.length} → ${left.length} → ${(await live(store)).length}; ${said}`,
    )
    await tap('Вернуть с моей правкой')
    await waitFor(`document.querySelector('[name="${name}"]') === null`, `${what}: форма закрылась`)
    const back = (await live(store)).find((each) => each.id === id)
    check(
      `${what}: «Вернуть» — та же запись, с правкой`,
      back !== undefined && String(back[key]) === text && (await live(store)).length === before.ids.length && (await value(name)) === null,
      JSON.stringify(back),
    )
  }

  await goneThere({ what: 'запись журнала', store: 'entries', form: entry, name: 'note', text: 'вернул', key: 'note' })
  await goneThere({
    what: 'точка',
    store: 'points',
    form: async () => {
      await come('/routes', '.routes .fold__btn')
      await reveal('Точки')
      await pick('.car', 'Баня')
    },
    name: 'point-city',
    text: 'Клин',
    key: 'city',
  })
  await goneThere({
    what: 'маршрут',
    store: 'routes',
    form: async () => {
      await pair()
      await press(
        `[...([...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === 'в объезд')?.closest('section').querySelectorAll('button') ?? [])].find((el) => el.textContent.trim() === 'Править')`,
        '«Править» у маршрута «в объезд»',
      )
    },
    name: 'route-note',
    text: 'вернул',
    key: 'note',
  })
  await goneThere({
    what: 'поездка',
    store: 'trips',
    form: async () => {
      await pair()
      await reveal('Поездки')
      await pick('.trip', '43 мин')
    },
    name: 'trip-minutes',
    text: '44',
    key: 'minutes',
  })
  await goneThere({
    what: 'отметка места',
    store: 'parkingVisits',
    form: async () => {
      await place()
      await pick('.visit', '')
    },
    name: 'visit-minutes',
    text: '9',
    key: 'searchMinutes',
  })
  await goneThere({
    what: 'место',
    store: 'parkings',
    form: async () => {
      await place()
      await tap('Править')
    },
    name: 'parking-note',
    text: 'вернул',
    key: 'note',
  })
  await goneThere({ what: 'план', store: 'plans', form: plan, name: 'plan-note', text: 'вернул', key: 'note' })
  await goneThere({ what: 'машина', store: 'cars', form: car, name: 'car-plate', text: 'С003СС', key: 'plate' })

  // ─ Удалили и машину: возвращать запись не к чему. Прежняя ушла вместе с машиной — заводится новая.
  await come('/', '.journal')
  await tap('Добавить запись')
  await act(`choose(field('car'), optionByText('car', 'Правка'))`)
  await sleep(200)
  await type('station', 'АЗС правки')
  await type('liters', '40')
  await type('price', '50')
  await save('station')
  await entry()
  await there(async () => {
    await car()
    await remove()
  })
  await sleep(300)
  await type('note', 'поздно')
  const entriesBefore = (await all('entries')).length
  await save('note')
  check(
    'удалили запись вместе с машиной — форма говорит об этом, вернуть не предлагает',
    has(await note(), 'эту запись удалили') && !(await button('Вернуть с моей правкой')) && (await button('Понятно')) && (await mine()) === undefined && (await all('entries')).length === entriesBefore,
    await note(),
  )
  await tap('Понятно')
  check('«Понятно» — форма закрыта без вопроса', (await value('note')) === null && (await asked()) === false)

  await close()
}

/**
 * Машины и журнал (Авто-3, задача 2): завести машину, заправка двумя числами
 * с третьим посчитанным, правка, удаление с подтверждением, отбор по виду и
 * периоду, главная машина, архив и удаление машины. Валюта к этому моменту —
 * «$», приехавшая синхронизацией.
 */
async function journalScenario() {
  const tap = async (label, wait = 500) => {
    await act(`byText('button', ${JSON.stringify(label)})?.click()`)
    await sleep(wait)
  }
  const value = (name) => run(`document.querySelector('[name="${name}"]')?.value ?? null`)
  const selected = (name) =>
    run(`document.querySelector('[name="${name}"]')?.selectedOptions[0]?.textContent.trim() ?? null`)
  const pressed = (group) =>
    run(`document.querySelector('[aria-label="${group}"] [aria-pressed="true"]')?.textContent.trim() ?? null`)
  const flat = (text) => (text ?? '').replace(/\s+/g, ' ').slice(0, 200)
  /** Итог у заголовка — с обычными пробелами вместо неразрывных между разрядами. */
  const summary = async (title) => (await foldSummary(title)).replace(/[  ]/g, ' ')
  /** Названия машин в «Итогах» — по строке на машину, через « | ». */
  const totalsCars = () =>
    run(`[...document.querySelectorAll('.totals__car .car__name')].map((el) => el.textContent.trim()).join(' | ')`)
  /** Записи журнала на экране — по строке на запись, через « | ». */
  const rows = () =>
    run(`[...document.querySelectorAll('.entry')].map((el) => el.innerText.replace(/\\s+/g, ' ').trim()).join(' | ')`)

  // ─ «Завести машину» ведёт в «Настройки», блок «Машины» раскрыт.
  await go('/')
  await act(`byText('a', 'Завести машину')?.click()`)
  await sleep(800)
  const hash = await run('location.hash')
  check('«Завести машину» ведёт в «Настройки» к «Машинам», блок раскрыт', hash === '#/settings?block=cars' && has(await screen(), 'Добавить машину'), hash)

  // ─ Машина: название и топливо подсказкой.
  await tap('Добавить машину')
  await act(`set(field('car-name'), 'Солярис')`)
  await sleep(100)
  const hints = await run(`[...document.querySelectorAll('[aria-label="Подсказки топлива машины"] button')].map((el) => el.textContent.trim()).join(' ')`)
  check('подсказки топлива машины — 95 92 ДТ газ', hints === '95 92 ДТ газ', hints)
  await tap('95', 200)
  await tap('Сохранить', 800)
  let cars = await screen()
  check('машина заведена и видна в списке с топливом', has(cars, 'Солярис') && has(cars, '95') && (await foldSummary('Машины')) === '· 1', flat(line(cars, 'Солярис')))
  check('при одной машине выбора главной нет', (await act(`return field('main-car') === null`)) === true)

  // Вторая — своё топливо строкой, а не подсказкой.
  await tap('Добавить машину')
  await act(`set(field('car-name'), 'Мамина'); set(field('car-fuel'), '98')`)
  await sleep(200)
  await tap('Сохранить', 800)
  cars = await screen()
  check('своё топливо «98» вписывается строкой', has(cars, 'Мамина') && has(cars, '98'), flat(line(cars, 'Мамина')))
  check('при двух машинах можно отметить главную', (await act(`return field('main-car') !== null`)) === true)
  await act(`choose(field('main-car'), optionByText('main-car', 'Мамина'))`)
  await sleep(500)

  // ─ «Главная»: машины есть, записей нет.
  await go('/')
  const empty = await screen()
  check('с машиной на главной «Записей пока нет» и «Добавить запись»', has(empty, 'Записей пока нет') && has(empty, 'Добавить запись'), flat(empty))

  // ─ Новая запись: главная машина, сегодня, заправка, топливо машины.
  await tap('Добавить запись')
  const todayInPage = await run(`(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') })()`)
  const form = { car: await selected('car'), date: await value('date'), kind: await pressed('Вид записи'), fuel: await value('fuel') }
  check(
    'в новой записи — главная машина, сегодня, заправка, топливо машины',
    form.car === 'Мамина' && form.date === todayInPage && form.kind === 'Заправка' && form.fuel === '98',
    JSON.stringify(form),
  )

  // Смена машины меняет подставленное топливо.
  await act(`choose(field('car'), optionByText('car', 'Солярис'))`)
  await sleep(300)
  check('смена машины подставляет её топливо', (await value('fuel')) === '95', await value('fuel'))

  // Сохранить без чисел нельзя — видно, чего не хватает.
  await tap('Сохранить')
  const short = await screen()
  check('заправку без чисел не сохранить: «два числа из трёх»', has(short, 'Нужны два числа из трёх') && has(short, 'Новая запись'), flat(line(short, 'два числа')))

  // Литры и цена с запятой — сумма считается.
  await act(`set(field('liters'), '40'); set(field('price'), '55,5'); set(field('station'), 'Лукойл')`)
  await sleep(300)
  check('видно, что сумма посчитается: 2 220 $', has(await screen(), 'Сумма посчитается: 2 220 $'), line(await screen(), 'посчита'))
  await tap('Сохранить', 800)
  let journal = await rows()
  const dateShown = todayInPage.split('-').reverse().join('.')
  check(
    'заправка в журнале: дата, машина, вид, сумма в валюте настроек, литры, цена и АЗС',
    has(journal, `${dateShown} · Заправка`) && has(journal, '2 220 $') && has(journal, 'Солярис · 40 л по 55,50 $/л · Лукойл'),
    journal,
  )
  check('первая заправка — ни км с прошлой, ни роста цены', !has(journal, 'с прошлой') && !has(journal, 'цена '), journal)

  // ─ «Итоги» (Р-23): развёрнуты, сумма у заголовка; пробега нет — «мало данных».
  let totals = await screen()
  check('«Итоги» над журналом, у заголовка — сумма за период', (await summary('Итоги')) === '· 2 220 $', await summary('Итоги'))
  check(
    'без одометра цена километра — «мало данных» с основанием «по 0 записям из 1»',
    has(totals, 'мало данных') && has(totals, 'по 0 записям из 1'),
    flat(line(totals, 'записям')),
  )
  check(
    'АЗС подешевле: за последние 6 месяцев, Лукойл 55,50 $/л — сравнить не с чем',
    has(totals, 'за последние 6 месяцев') && has(line(totals, 'Лукойл'), 'сравнить не с чем') && has(line(totals, 'Лукойл'), '55,50 $/л'),
    flat(line(totals, 'Лукойл')),
  )

  // ─ Правка: тап по записи — та же форма; три несходящихся числа — предупреждение.
  await act(`document.querySelector('.entry')?.click()`)
  await sleep(500)
  check('тап по записи открывает форму с её числами', (await value('amount')) === '2220' && (await value('price')) === '55,5', await value('amount'))
  await act(`set(field('amount'), '2000'); set(field('odometer'), '10000')`)
  await sleep(300)
  check('три числа не сходятся — предупреждение', has(await screen(), 'расходится больше чем на 1 %'), line(await screen(), 'расходится'))
  await tap('Сохранить', 800)
  journal = await rows()
  check('правка видна в журнале, сумма — как введена', has(journal, '2 000 $') && !has(journal, '2 220 $'), journal)
  check('заправка без доли бака — в строке ничего про бак', !has(journal, 'бак ') && (await run(`document.querySelector('.tank') === null`)) === true, journal)

  // ─ Бак (Р-25): кнопкой и числом; «после» меньше «до» — не сохранить.
  const tankTap = (group, label) =>
    act(`[...document.querySelectorAll('[aria-label="${group} — быстро"] button')].find((el) => el.textContent.trim() === '${label}')?.click()`)
  await act(`document.querySelector('.entry')?.click()`)
  await sleep(500)
  check('у заправки — поля «Бак до» и «Бак после», пустые', (await value('tankBefore')) === '' && (await value('tankAfter')) === '', `${await value('tankBefore')} / ${await value('tankAfter')}`)
  await tankTap('Бак до', '¾')
  await act(`set(field('tankAfter'), '10')`)
  await sleep(300)
  check('кнопка «¾» ставит 75', (await value('tankBefore')) === '75', await value('tankBefore'))
  await tap('Сохранить', 600)
  check(
    '«после» меньше «до» — понятная фраза, запись не сохраняется',
    has(await screen(), 'после заправки в баке не может стать меньше') && has(await screen(), 'Запись') && (await value('tankAfter')) === '10',
    line(await screen(), 'Бак после'),
  )
  await tankTap('Бак до', '¼')
  await tankTap('Бак после', 'полный')
  await sleep(300)
  check('«¼» и «полный» — 25 и 100', (await value('tankBefore')) === '25' && (await value('tankAfter')) === '100', `${await value('tankBefore')} / ${await value('tankAfter')}`)
  await tap('Сохранить', 800)
  journal = await rows()
  check('в строке заправки — полоска и «бак 25 % → 100 %»', has(journal, 'бак 25 % → 100 %') && (await run(`document.querySelectorAll('.tank__bar').length`)) === 1, journal)

  // Узкий экран телефона: полоска видна, подпись целиком в строке.
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 2, mobile: true })
  await sleep(400)
  const narrow = await run(`(() => {
    const bar = document.querySelector('.tank__bar').getBoundingClientRect()
    const text = document.querySelector('.tank .muted').getBoundingClientRect()
    const row = document.querySelector('.entry').getBoundingClientRect()
    return { bar: Math.round(bar.width), fits: text.right <= row.right + 0.5 && text.height < 30 }
  })()`)
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)
  check('на узком экране полоска видна и подпись не вылезает', narrow?.bar >= 40 && narrow?.fits === true, JSON.stringify(narrow))

  // Правка без бака: проценты на месте; стёртое поле — доля уходит.
  await act(`document.querySelector('.entry')?.click()`)
  await sleep(500)
  check('правка: в полях бака — проценты записи', (await value('tankBefore')) === '25' && (await value('tankAfter')) === '100', `${await value('tankBefore')} / ${await value('tankAfter')}`)
  await act(`set(field('tankBefore'), '')`)
  await sleep(200)
  await tap('Сохранить', 800)
  journal = await rows()
  check('стёрт «Бак до» — в строке «бак после 100 %»', has(journal, 'бак после 100 %') && !has(journal, '→'), journal)

  // ─ Мойка: без суммы не сохранить; с суммой — в журнале.
  await tap('Добавить запись')
  check('новая запись — машина главная, а не последней записи', (await selected('car')) === 'Мамина', await selected('car'))
  await tap('Мойка', 300)
  const washForm = await screen()
  check(
    'у мойки поля — сумма и пробег, без литров и бака',
    (await act(
      `return field('liters') === null && field('tankBefore') === null && field('tankAfter') === null && field('amount') !== null && field('odometer') !== null`,
    )) === true,
    flat(washForm),
  )
  await tap('Сохранить')
  check('мойку без суммы не сохранить', has(await screen(), 'Укажите сумму'))
  await act(`set(field('amount'), '500')`)
  await sleep(200)
  await tap('Сохранить', 800)
  journal = await rows()
  check('мойка в журнале, всего две записи', has(journal, 'Мойка') && has(await screen(), '2 записи'), journal)

  // ─ Отбор по виду и по периоду.
  await act(`choose(field('filter-kind'), 'wash')`)
  await sleep(400)
  journal = await rows()
  check(
    'отбор по виду: только мойка, «показано 1 из 2»',
    has(await screen(), 'показано 1 из 2') && has(journal, 'Мойка') && !has(journal, 'Заправка'),
    journal,
  )
  totals = await screen()
  check(
    'вид на «Итоги» не действует: сказано в подписи, сумма — обе записи, траты по обоим видам',
    has(totals, 'отбор вида на итоги не действует') &&
      (await summary('Итоги')) === '· 2 500 $' &&
      has(totals, 'Заправка\t1 запись\t2 000 $') &&
      has(totals, 'Мойка\t1 запись\t500 $'),
    `${await summary('Итоги')}; ${flat(line(totals, 'Итого'))}`,
  )
  check(
    '«Все машины» — цена километра строкой на каждую машину с записями',
    (await totalsCars()) === 'Солярис | Мамина',
    await totalsCars(),
  )
  await act(`choose(field('filter-kind'), '')`)
  await tap('Месяц', 400)
  const monthTitle = await run(`document.querySelector('.period__title')?.textContent ?? ''`)
  check('месяц — сначала текущий', has(await screen(), '2 записи') && /\d{4}$/.test(monthTitle), monthTitle)
  await act(`document.querySelector('[aria-label="Назад"]')?.click()`)
  await sleep(400)
  journal = await screen()
  check(
    'прошлый месяц пуст: «За этот период записей нет» и сколько за всё время',
    has(journal, 'За этот период записей нет') && has(journal, 'За всё время — 2 записи'),
    flat(line(journal, 'период')),
  )
  check(
    '«Итоги» пустого месяца: «За период записей нет», у заголовка 0 $',
    has(journal, 'За период записей нет') && (await summary('Итоги')) === '· 0 $',
    `${await summary('Итоги')}; ${flat(line(journal, 'За период'))}`,
  )
  await tap('Всё', 400)

  // ─ Удаление записи — с подтверждением.
  await act(`[...document.querySelectorAll('.entry')].find((el) => el.textContent.includes('Мойка'))?.click()`)
  await sleep(500)
  await tap('Удалить', 300)
  check('удаление записи спрашивает подтверждение', has(await screen(), `Удалить запись? ${UNDO_HINT}`))
  await tap('Удалить', 800)
  journal = await rows()
  check('запись удалена, осталась одна', has(await screen(), '1 запись') && !has(journal, 'Мойка'), journal)

  // ─ Машины: переименование, архив, удаление.
  await go('/settings')
  await unfold('Машины')
  await act(`[...document.querySelectorAll('.car')].find((el) => el.textContent.includes('Солярис'))?.click()`)
  await sleep(400)
  await act(`set(field('car-name'), 'Солярис 2')`)
  await sleep(200)
  await tap('Сохранить', 800)

  // Удаление машины с записью: подтверждение называет записи и предлагает архив.
  await act(`[...document.querySelectorAll('.car')].find((el) => el.textContent.includes('Солярис 2'))?.click()`)
  await sleep(400)
  await tap('Удалить', 400)
  const ask = await screen()
  check(
    'удаление машины с записями: сколько удалится, где вернуть, архив вместо',
    has(ask, 'удалится 1 запись журнала') && has(ask, UNDO_HINT) && has(ask, 'В архив') && has(ask, 'Удалить с записями'),
    flat(line(ask, 'удалит')),
  )
  await tap('В архив', 800)
  check('машина в архиве', has(await screen(), 'Солярис 2 · в архиве'), flat(line(await screen(), 'Солярис')))

  // Главная (Мамина) без записей — удаляется с простым подтверждением.
  await act(`[...document.querySelectorAll('.car')].find((el) => el.textContent.includes('Мамина'))?.click()`)
  await sleep(400)
  await tap('Удалить', 400)
  check('удаление машины без записей спрашивает подтверждение', has(await screen(), 'Удалить «Мамина»?'), flat(line(await screen(), 'Мамина')))
  await tap('Удалить', 800)
  check('машины без записей нет', !has(await screen(), 'Мамина'))

  // На главной: запись архивной машины на месте, с новым названием; машин для записи нет.
  await go('/')
  journal = await rows()
  check(
    'запись архивной машины в журнале, название — новое',
    has(journal, 'Солярис 2 · 40 л') && has(await screen(), 'Все машины в архиве'),
    journal,
  )

  // Вернуть из архива — машина снова в выборе новой записи.
  await go('/settings')
  await act(`[...document.querySelectorAll('.car')].find((el) => el.textContent.includes('Солярис 2'))?.click()`)
  await sleep(400)
  await tap('Вернуть из архива', 800)
  check('машина вернулась из архива', has(await screen(), 'Солярис 2') && !has(await screen(), 'в архиве'))
  await go('/')
  await tap('Добавить запись')
  check('главная удалена — подставлена машина последней записи', (await selected('car')) === 'Солярис 2', await selected('car'))

  // ─ Вторая заправка с одометром и ценой: в строке — км с прошлой и рост цены,
  // в «Итогах» — цена километра и АЗС по возрастанию цены (Р-23).
  await act(`set(field('liters'), '50'); set(field('price'), '56,61'); set(field('station'), 'Газпром'); set(field('odometer'), '10600')`)
  await sleep(300)
  await tap('Сохранить', 800)
  journal = await rows()
  check('в строке заправки: «+600 км с прошлой · цена +2 %»', has(journal, '+600 км с прошлой · цена +2 %'), journal)
  totals = await screen()
  // Первая заправка — начало отсчёта, в деньги не входит (Р-35): 50 л × 56,61 = 2 830,50 на 600 км.
  const shortDay = dateShown.slice(0, 5)
  check(
    'цена километра «топливо» и «всё» с основанием: 4,72 $/км, пробег 600 км с датами, по 2 записям из 2',
    has(totals, 'топливо 4,72 $/км · всё 4,72 $/км') &&
      has(totals, `пробег 600 км с ${shortDay} по ${shortDay}, по 2 записям из 2`) &&
      !has(totals, 'считается от прошлого показания'),
    `${flat(line(totals, '/км'))}; ${flat(line(totals, 'пробег 600'))}`,
  )
  const stationsOrder = await run(
    `[...document.querySelectorAll('.stats tr')].map((el) => el.cells[0]?.textContent.trim()).filter((name) => name === 'Лукойл' || name === 'Газпром').join(' < ')`,
  )
  check('АЗС подешевле — по возрастанию средней цены: Лукойл 50 $/л дешевле Газпрома', stationsOrder === 'Лукойл < Газпром', stationsOrder)

  // Название АЗС одним длинным словом: переносится, цена и число заправок — в окне.
  const LONG_STATION = 'Газпромнефтьавтозаправка'
  const rename = async (name) => {
    await act(`[...document.querySelectorAll('.entry')].find((el) => el.textContent.includes('Газпром'))?.click()`)
    await sleep(500)
    await act(`set(field('station'), '${name}')`)
    await sleep(200)
    await tap('Сохранить', 800)
  }
  await rename(LONG_STATION)
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 2, mobile: true })
  await sleep(400)
  const longName = await run(`(() => {
    const page = document.documentElement
    const row = [...document.querySelectorAll('.stats tr')].find((el) => el.cells[0]?.textContent.trim() === '${LONG_STATION}')
    if (!row) return null
    const inside = [...row.cells].every((el) => { const box = el.getBoundingClientRect(); return box.left >= 0 && box.right <= page.clientWidth && el.scrollWidth <= el.clientWidth })
    return { inside, sideways: page.scrollWidth - page.clientWidth }
  })()`)
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)
  check('АЗС подешевле на ширине 320: длинное название переносится, прокрутки вбок нет', longName?.inside === true && longName.sideways <= 0, JSON.stringify(longName))

  // Обычное название (#89) — целым словом: на 320 px число заправок строкой ниже, от 24rem — таблица.
  await rename('Газпромнефть')
  const stationRow = async (width) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 640, deviceScaleFactor: 2, mobile: true })
    await sleep(400)
    const seen = await run(`(() => {
      const row = [...document.querySelectorAll('.stats tr')].find((el) => el.cells[0]?.textContent.trim() === 'Газпромнефть')
      if (!row) return null
      const boxes = [...row.cells].map((el) => {
        const text = document.createRange()
        text.selectNodeContents(el)
        return [...text.getClientRects()]
      })
      const [name, count, price] = boxes
      return {
        lines: new Set(name.map((box) => box.top)).size,
        countBelow: count[0].top >= name[0].bottom && Math.abs(count[0].left - name[0].left) < 1,
        priceBeside: price[0].top < name[0].bottom && price[0].left >= name[0].right,
        sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      }
    })()`)
    await send('Emulation.clearDeviceMetricsOverride')
    await sleep(300)
    return seen
  }
  for (const width of [320, 360]) {
    const seen = await stationRow(width)
    check(
      `АЗС подешевле на ширине ${width}: «Газпромнефть» в одну строку, число заправок под ним, цена справа`,
      seen?.lines === 1 && seen.countBelow && seen.priceBeside && seen.sideways <= 0,
      JSON.stringify(seen),
    )
  }
  const asTable = await stationRow(390)
  check('АЗС подешевле от 24rem — таблица: число заправок в той же строке', asTable?.lines === 1 && !asTable.countBelow && asTable.priceBeside, JSON.stringify(asTable))
  await rename('Газпром')

  // Лишний ноль в пробеге (Р-32): пометка под записью и в «Итогах», километры
  // не взяты; верное число — пометок нет. На узком экране пометка — в строке.
  const suspectMark = 'пробег не сходится с соседними записями'
  const typeOdometer = async (km) => {
    await act(`[...document.querySelectorAll('.entry')].find((el) => el.textContent.includes('Газпром'))?.click()`)
    await sleep(500)
    await act(`set(field('odometer'), '${km}')`)
    await sleep(200)
  }
  // Форма предупреждает под полем, но сохраняет (Р-33); на узком экране строка целиком.
  await typeOdometer('106000')
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 2, mobile: true })
  await sleep(400)
  const warned = await run(`(() => {
    const el = document.querySelector('.entry-form .warning')
    if (!el) return null
    const box = el.getBoundingClientRect()
    const under = Boolean(el.previousElementSibling?.querySelector('[name="odometer"]'))
    const inside = box.left >= 0 && box.right <= innerWidth && el.scrollWidth <= el.clientWidth
    return { text: el.innerText.replace(/\\s+/g, ' '), under, inside, sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth }
  })()`)
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)
  check(
    'лишний ноль в пробеге — под полем предупреждение с соседней записью: дата и 10 000 км',
    has(warned?.text ?? '', `Не сходится с соседней записью: ${dateShown.slice(0, 5)} — 10 000 км`) && warned.under === true,
    JSON.stringify(warned),
  )
  check('на узком экране предупреждение целиком, прокрутки вбок нет', warned?.inside === true && warned.sideways <= 0, JSON.stringify(warned))
  await tap('Сохранить', 800)
  journal = await rows()
  totals = await screen()
  check('лишний ноль в пробеге — пометка под записью, без «+N км с прошлой»', has(journal, suspectMark) && !has(journal, 'км с прошлой'), journal)
  check(
    '«Итоги»: пробег одной записи не взят, вместо копеечной цены — «мало данных»',
    has(totals, 'пробег 1 записи не сходится с соседними — не взят') && has(totals, 'по 1 записи из 2') && has(totals, 'мало данных'),
    flat(line(totals, 'не взят')),
  )
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 2, mobile: true })
  await sleep(400)
  const marks = await run(`(() => {
    const all = [...document.querySelectorAll('.entry .warning, .totals__car .warning')]
    const inside = all.every((el) => { const box = el.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth && el.scrollWidth <= el.clientWidth })
    return { count: all.length, inside, sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth }
  })()`)
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)
  check('на узком экране пометки целиком, прокрутки вбок нет', marks?.count === 2 && marks.inside === true && marks.sideways <= 0, JSON.stringify(marks))
  await typeOdometer('10.600')
  check('верное число с точкой после тысяч — предупреждения нет', (await run(`document.querySelector('.entry-form .warning') === null`)) === true)
  await tap('Сохранить', 800)
  journal = await rows()
  check('«10.600» — это тысячи: пометки нет, километры снова видны', !has(journal, suspectMark) && has(journal, '+600 км с прошлой'), journal)

  // Удаление пересчитывает сразу: строки и «Итоги» снова про одну заправку.
  await act(`[...document.querySelectorAll('.entry')].find((el) => el.textContent.includes('Газпром'))?.click()`)
  await sleep(500)
  await tap('Удалить', 300)
  await tap('Удалить', 800)
  totals = await screen()
  check(
    'после удаления — одна запись, «Итоги» снова «мало данных»',
    has(totals, '1 запись') && !has(totals, 'Газпром') && has(totals, 'мало данных'),
    flat(line(totals, 'записям')),
  )

  // ─ «Недавно удалённое» (Я-54 «FamilyCore»): заправка возвращается — расчёты прежние.
  await go('/settings')
  await unfold('Недавно удалённое')
  await waitFor(`document.querySelector('.deleted__row') !== null`, 'список удалённого')
  // Строка ищется, а не берётся первой: выше стоят удаления «с другого устройства», их время — свежее.
  const goneRow = `[...document.querySelectorAll('.deleted__row')].find((el) => el.textContent.includes('Заправка'))`
  const gone = await run(`${goneRow}?.innerText ?? ''`)
  check('удалённая заправка — в списке: вид, сумма и день', has(gone, `Заправка, 2 830,50 $, ${dateShown}`), flat(gone))
  await act(`${goneRow}.querySelector('button').click()`)
  await waitFor(`document.querySelector('#root').innerText.includes('Вернулось: Заправка')`, 'заправка вернулась')
  await go('/')
  await waitFor(HOME_READY, 'журнал после возврата')
  await sleep(300)
  journal = await rows()
  check('вернули из «Настроек» — заправка в журнале, километры и рост цены прежние', has(journal, 'Газпром') && has(journal, '+600 км с прошлой · цена +2 %'), journal)
  // Дальше прогон ждёт одну запись.
  await act(`[...document.querySelectorAll('.entry')].find((el) => el.textContent.includes('Газпром'))?.click()`)
  await sleep(500)
  await tap('Удалить', 300)
  await tap('Удалить', 800)
}

/**
 * «Спросить ИИ» (Р-41, Я-50 «FamilyCore»): значок в шапке «Главной» → вопрос →
 * в тексте таблица месяцев и запись журнала. В журнале к этому шагу одна
 * заправка — сегодня, 2 000 $.
 */
async function askScenario() {
  /** Готов ли текст: пока он собирается, «Скопировать» неактивна. */
  const READY = `[...document.querySelectorAll('button')].some((el) => el.textContent.trim() === 'Скопировать' && !el.disabled)`
  const prompt = async () => plainSpaces(await run(`document.querySelector('.prompt')?.textContent ?? ''`))

  await go('/')
  await waitFor(HOME_READY, 'журнал перед «Спросить ИИ»')

  // Самый узкий экран: название и три значка — в одну строку.
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 2, mobile: true })
  await sleep(400)
  const head = await run(`(() => {
    const title = document.querySelector('.screen-head h1').getBoundingClientRect()
    const icons = [...document.querySelectorAll('.screen-head__tools .gear')]
    const boxes = icons.map((el) => el.getBoundingClientRect())
    const page = document.documentElement
    return {
      names: icons.map((el) => el.getAttribute('aria-label')).join(', '),
      row: boxes.every((box) => box.top < title.bottom && box.bottom > title.top && box.left >= title.right - 0.5 && box.right <= page.clientWidth),
      sizes: boxes.every((box) => box.width >= 44 && box.height >= 44),
      sideways: page.scrollWidth - page.clientWidth,
    }
  })()`)
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)
  check('в шапке «Главной» по порядку: справка, «Спросить ИИ», настройки', head?.names === 'Справка, Спросить ИИ, Настройки', head?.names)
  check('на ширине 320 название и три значка — в одну строку, прокрутки вбок нет', head?.row === true && head.sizes === true && head.sideways <= 0, JSON.stringify(head))

  await act(`document.querySelector('.screen-head__tools [aria-label="Спросить ИИ"]')?.click()`)
  await waitFor(READY, 'текст для ИИ собран')
  const opened = await screen()
  check('значок открывает «Спросить ИИ»', (await run('location.hash')) === '#/ai' && has(opened, 'Спросить ИИ'), await run('location.hash'))
  const labels = await run(`[...document.querySelectorAll('[aria-label="Вопрос"] [role="radio"]')].map((el) => el.textContent.trim()).join(', ')`)
  check('вопросы — три готовых и свой', labels === 'На чём экономить, Что скоро по машине, Что изменилось, Свой вопрос', labels)
  check('на экране сказано: заметки уходят как есть', has(opened, 'Заметки уходят как есть — проверьте в «Показать текст»'), line(opened, 'Заметки'))
  check('на экране сказано, когда уходит заметка плана', has(opened, 'Заметка плана не входит, пока план не сделан: «Сделано» с записью переносит её в примечание'), line(opened, 'Заметка плана'))
  // Период ставится под вопрос (Р-43), пока его не выбрали рукой.
  const spans = []
  for (const label of ['На чём экономить', 'Что изменилось', 'Что скоро по машине']) {
    await act(`byText('button', ${JSON.stringify(label)})?.click()`)
    await sleep(300)
    spans.push(await run(`document.querySelector('[aria-label="Период"] [aria-checked="true"]')?.textContent.trim() ?? ''`))
  }
  check('период — под вопрос: экономить — «Квартал», изменилось — «Месяц», скоро — «7 дней»', spans.join(', ') === 'Квартал, Месяц, 7 дней', spans.join(', '))
  const lit = await run(`document.querySelector('.tab[aria-current="page"]')?.textContent.trim() ?? ''`)
  check('в нижней панели ни одна вкладка не подсвечена, как у «Настроек»', lit === '', lit)

  await act(`byText('button', 'Что скоро по машине')?.click()`)
  await sleep(300)
  await unfold('Показать текст')
  const text = await prompt()
  const [year, month, day] = await run(`(() => { const d = new Date(); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((each) => String(each).padStart(2, '0')) })()`)
  check('в тексте — выбранный вопрос и оговорка', text.startsWith('Что скоро понадобится сделать по машине?') && has(text, 'Чего приложение не знает: цена километра'), text.slice(0, 80))
  check(
    'в тексте — таблица месяцев: идущий месяц с тратами',
    has(text, '| месяц | траты всего | топливо |') && has(text, `— идёт, по ${day}.${month} | 2 000 $ | 2 000 $ |`),
    line(text, 'идёт, по'),
  )
  check('в тексте — запись журнала', has(text, `- ${day}.${month}.${year} · Солярис 2 · Заправка · 2 000 $ · пробег 10 000 км`), line(text, 'Солярис 2 · Заправка'))
  check('удалённой мойки в тексте нет', !has(text, 'Мойка ·'), line(text, 'Мойка ·'))

  await act(`byText('button', 'Квартал')?.click()`)
  await sleep(300)
  await waitFor(READY, 'текст за квартал собран')
  check('период сменился — в шапке данных последние 90 дней', has(await prompt(), 'последние 90 дней'), line(await prompt(), 'Период:'))

  await run('history.back()')
  await waitFor(HOME_READY, 'главный экран после «Назад» из «Спросить ИИ»')
  check('«Назад» из «Спросить ИИ» — на главный', (await run('location.hash')) === '#/', await run('location.hash'))
}

/**
 * Одно действие в общей базе `nearby` (Я-58 «FamilyCore»). Открывается, как
 * у ядра: без номера версии, базы ещё нет — заводится с хранилищем `apps`.
 */
const nearbyBase = (work) =>
  run(`new Promise((done, fail) => {
    const open = indexedDB.open('nearby')
    open.onupgradeneeded = () => open.result.createObjectStore('apps', { keyPath: 'key' })
    open.onerror = () => fail(open.error)
    open.onsuccess = () => {
      const base = open.result
      const tx = base.transaction('apps', 'readwrite')
      const apps = tx.objectStore('apps')
      const asked = ${work}
      tx.oncomplete = () => { base.close(); done(asked.result) }
      tx.onerror = () => { base.close(); fail(tx.error) }
    }
  })`)

/** Строки «Рядом» на экране через « | »; блока нет — пусто. */
const nearbyRows = async () =>
  plainSpaces(await run(`[...document.querySelectorAll('.nearby__row')].map((el) => el.innerText.replace(/\\s+/g, ' ').trim()).join(' | ')`))

/**
 * «Рядом» (Р-43, Я-58 «FamilyCore»): сосед положил свой повод в общую базу —
 * на «Главной» строка, которая ведёт на его экран. Своя база, не демо; сосед
 * остаётся в базе — его убирает общий сценарий после демо.
 */
async function nearbyScenario() {
  const home = async () => {
    await go('/')
    await waitFor(HOME_READY, 'главный экран для «Рядом»')
    await sleep(500)
  }
  const SWITCH = `byText('.fold__btn', 'Рядом')?.closest('section').querySelector('.check input')`
  const settingsReady = `document.querySelector('.fold__btn') !== null`

  await home()
  check('соседей нет — нет и блока «Рядом»', (await run(`document.querySelector('[aria-label="Рядом"]') === null`)) === true, await nearbyRows())

  await nearbyBase(`(() => {
    const d = new Date()
    const today = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((each) => String(each).padStart(2, '0')).join('-')
    return apps.put({ key: 'zloty', value: { name: 'Злотые', path: '/Zloty/', computedOn: today, attention: [{ label: 'Регулярные не внесены', count: 1, day: today, link: '/entries' }] } })
  })()`)
  await reload()
  await waitFor(`document.querySelector('.nearby__row') !== null`, 'строка «Рядом»')
  const shown = await nearbyRows()
  const href = await run(`document.querySelector('.nearby__row')?.getAttribute('href') ?? ''`)
  check('«Рядом»: «Злотые: регулярные не внесены · 1», одной строкой', shown.startsWith('Злотые: регулярные не внесены · 1') && !shown.includes(' | '), shown)
  check('строка «Рядом» ведёт на экран соседа', href === '/Zloty/#/entries', href)

  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 2, mobile: true })
  await sleep(400)
  const box = await run(`(() => {
    const page = document.documentElement
    const rect = (selector) => document.querySelector(selector).getBoundingClientRect()
    const block = rect('[aria-label="Рядом"]')
    return {
      height: rect('.nearby__row').height,
      sideways: page.scrollWidth - page.clientWidth,
      between: block.top >= rect('.journal__add').bottom && block.bottom <= rect('.filters').top,
    }
  })()`)
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)
  check('«Рядом» — под «Добавить запись», над отбором', box?.between === true, JSON.stringify(box))
  check('на ширине 320 строка «Рядом» не ниже 44 px, прокрутки вбок нет', box?.height >= 44 && box.sideways <= 0, JSON.stringify(box))

  // ─ Форма записи начинается там же, где без соседей: блока над ней нет.
  await act(`byText('button', 'Добавить запись')?.click()`)
  await sleep(700)
  check('открыта форма записи — «Рядом» нет', has(await screen(), 'Новая запись') && (await nearbyRows()) === '', await nearbyRows())
  await act(`byText('button', 'Отмена')?.click()`)
  await waitFor(`document.querySelector('.nearby__row') !== null`, '«Рядом» после закрытия формы')
  check('форму закрыли — «Рядом» снова есть', (await nearbyRows()) === shown, await nearbyRows())

  // ─ Выключатель в «Настройках»: прячет блок, переживает перезагрузку, включается обратно.
  await go('/settings')
  await unfold('Рядом')
  const setting = await screen()
  check(
    '«Настройки» → «Рядом»: галочка стоит, сказано, что видят соседи',
    (await act(`return ${SWITCH}?.checked`)) === true && has(setting, 'один повод — «штрафы не оплачены», а нет таких — «планы машин: пора»') && has(setting, 'только на этом устройстве'),
    line(setting, 'Соседи видят'),
  )
  await act(`${SWITCH}?.click()`)
  await sleep(500)
  await home()
  check('выключили — на «Главной» «Рядом» нет', (await nearbyRows()) === '', await nearbyRows())
  await reload()
  await sleep(700)
  check('после перезагрузки «Рядом» по-прежнему нет', (await nearbyRows()) === '', await nearbyRows())
  await go('/settings')
  await reload(settingsReady, 'настройки для «Рядом»')
  await unfold('Рядом')
  await waitFor(`document.querySelector('.check input') !== null`, 'выключатель «Рядом»')
  check('после перезагрузки галочка снята', (await act(`return ${SWITCH}?.checked`)) === false)
  await act(`${SWITCH}?.click()`)
  await sleep(500)
  // Раскрытое помнит устройство: остальным проверкам — как было.
  await act(`byText('.fold__btn', 'Рядом')?.click()`)
  await sleep(300)
  await home()
  check('включили обратно — «Рядом» есть', (await nearbyRows()) === shown, await nearbyRows())
}

/**
 * Демо (Авто-3, задача 4; Я-44, Я-45 «FamilyCore»): вход из «Настроек» —
 * полоса «Демо», две машины и год журнала, «Итоги» с основанием, строки
 * заправок, АЗС, штрафы; выход — свои записи на месте. Вход и выход
 * спрашивают окном браузера — прогон отвечает «да».
 */
async function demoScenario() {
  const tap = async (label, wait = 500) => {
    await act(`byText('button', ${JSON.stringify(label)})?.click()`)
    await sleep(wait)
  }
  /** Экран с обычными пробелами: разряды чисел разделены неразрывными. */
  const plain = async () => (await screen()).replace(/[  ]/g, ' ')
  const flat = (text) => (text ?? '').replace(/\s+/g, ' ').slice(0, 200)
  const rows = () =>
    run(`[...document.querySelectorAll('.entry')].map((el) => el.innerText.replace(/\\s+/g, ' ').trim()).join(' | ')`)
  const accept = () => run('window.confirm = () => true')
  const databases = () => run(DATABASES)

  // ─ Вход из «Настроек».
  await go('/settings')
  await unfold('Демо-данные')
  await accept()
  await markOld()
  await tap('Открыть демо', 0)
  await loaded(`document.querySelector('.demo-bar') !== null`, 'демо после входа')
  await go('/')
  await waitFor(HOME_READY, 'журнал демо')
  await sleep(500)

  const home = await plain()
  check('в демо сверху полоса «Демо»', has(home, 'Демо: данные выдуманные'), flat(home))
  // Сосед в общей базе лежит (`nearbyScenario`), но рядом с выдуманным не показывается.
  const shared = async () => JSON.stringify(await nearbyBase('apps.getAll()'))
  const sharedBefore = await shared()
  check('в демо «Рядом» нет, хотя сосед зовёт', (await nearbyRows()) === '', await nearbyRows())
  await act(`document.querySelector('[aria-label="Справка"]')?.click()`)
  await sleep(700)
  const demoHelp = await screen()
  check(
    'в демо справка открывается «?», полоса «Демо» над ней (Р-30)',
    (await run('location.hash')) === '#/help' && has(demoHelp, 'Демо: данные выдуманные') && has(demoHelp, 'Если что-то не так'),
    flat(demoHelp),
  )
  await go('/')
  await waitFor(HOME_READY, 'журнал демо после справки')
  await sleep(300)
  check('на «Главной» демо — строка «Планы: пора — 2»', has(home, 'Планы: пора — 2'), flat(line(home, 'Планы:')))
  check('в демо вкладка «Маршруты» есть', (await tabsText()) === ALL_TABS, await tabsText())
  check('демо — в своей базе avto-demo', (await databases()) === 'avto, avto-demo, family, nearby', await databases())
  const carNames = await act(`return [...field('filter-car').options].map((option) => option.textContent.trim()).join(', ')`)
  check('в журнале демо две машины', carNames === 'Все машины, Солярис, Нива', carNames)
  const todayShown = await run(
    `(() => { const d = new Date(); return String(d.getDate()).padStart(2, '0') + '.' + String(d.getMonth() + 1).padStart(2, '0') + '.' + d.getFullYear() })()`,
  )
  const top = await run(`document.querySelector('.entry .entry__top span')?.textContent.trim() ?? ''`)
  check('последняя запись демо — сегодня', top.startsWith(todayShown), top)

  // ─ Каждодневная за текущий месяц: цена километра с основанием, расход, траты.
  await act(`choose(field('filter-car'), optionByText('filter-car', 'Солярис'))`)
  await sleep(300)
  await tap('Месяц', 400)
  let totals = await plain()
  check(
    'каждодневная, месяц: «топливо» и «всё» в ₽/км, «пробег … км с … по …, по N записям из M»',
    /топливо [\d ,]+ ₽\/км · всё [\d ,]+ ₽\/км/.test(totals) &&
      /пробег [\d ]+ км с [\d.]+ по [\d.]+, по \d+ запис\S* из \d+/.test(totals),
    flat(line(totals, '/км')),
  )
  check(
    'каждодневная, месяц: отрезок начат до месяца — сказано под ценой километра',
    has(totals, 'считается от прошлого показания одометра — деньги за тот же путь'),
    flat(line(totals, 'пробег')),
  )
  check('каждодневная, месяц: средний расход по заправкам', /Средний расход [\d,]+ л\/100 км по \d+ заправк/.test(totals), flat(line(totals, 'расход')))
  check('каждодневная, месяц: траты по видам', has(totals, 'Траты по видам') && has(totals, 'Итого'), flat(line(totals, 'Итого')))

  // ─ Редкая за всё время: расхода нет, цена километра есть.
  await act(`choose(field('filter-car'), optionByText('filter-car', 'Нива'))`)
  await sleep(300)
  await tap('Всё', 400)
  totals = await plain()
  check(
    'редкая: средней строки расхода нет, цена километра считается',
    !has(totals, 'Средний расход') && /всё [\d ,]+ ₽\/км/.test(totals),
    flat(line(totals, '/км')),
  )

  // ─ Год по всем машинам: траты по всем видам, у кого-то запись без пробега.
  // В первые полтора месяца года демо почти всё в прошлом году — смотрим его.
  await act(`choose(field('filter-car'), '')`)
  await sleep(300)
  await tap('Год', 400)
  const early = await run(`(() => { const d = new Date(); return (d - new Date(d.getFullYear(), 0, 1)) / 86400000 < 45 })()`)
  if (early) await act(`document.querySelector('[aria-label="Назад"]')?.click()`)
  await sleep(400)
  totals = await plain()
  check(
    'год: в тратах заправки, мойки, ремонты и штрафы',
    ['Заправка\t', 'Мойка\t', 'Ремонт\t', 'Штраф\t'].every((kind) => has(totals, kind)),
    flat(line(totals, 'Итого')),
  )
  const bases = [...totals.matchAll(/по (\d+) запис\S* из (\d+)/g)].map((match) => [Number(match[1]), Number(match[2])])
  check('год: у машины основание «по N из M» с N меньше M', bases.some(([n, m]) => n < m), JSON.stringify(bases))

  // ─ Итог года (Р-37). У всех машин графика нет, у одной — столбцы; тап по столбцу
  // открывает месяц с той же ценой. В первые месяцы года смотрим прошлый: в нём
  // демо длиннее. Та же граница — в `demo.test.ts`, там проверен каждый день входа.
  /** Сам блок, а не слова на экране: «Год по месяцам» назван и в «Что нового» на «Главной». */
  const yearBlock = () => run(`[...document.querySelectorAll('.fold__btn')].some((el) => el.textContent.trim() === 'Год по месяцам')`)
  check('год, все машины: вместо графика — «Выберите машину»', has(totals, 'Выберите машину — покажу километр по месяцам'), flat(line(totals, 'Выберите')))
  await act(`choose(field('filter-car'), optionByText('filter-car', 'Солярис'))`)
  await sleep(300)
  await act(`if (document.querySelector('.period__title').textContent.trim() !== String(new Date().getFullYear())) document.querySelector('[aria-label="Вперёд"]').click()`)
  await sleep(300)
  const short = await run(`(() => { const d = new Date(); return Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(d.getFullYear(), 0, 1)) / 86400000) + 1 < 150 })()`)
  if (short) await act(`document.querySelector('[aria-label="Назад"]')?.click()`)
  await waitFor(`document.querySelectorAll('.chart a.chart__col .chart__bar').length >= 3`, 'столбцы года')
  totals = await plain()
  check('год: «Год по месяцам» со столбцами цены километра', (await yearBlock()) && !has(totals, 'Выберите машину'), flat(line(totals, 'Год по')))
  check(
    'год: литр подорожал — цены, проценты, месяцы и во что обошлось',
    /95: \d+,\d\d → \d+,\d\d ₽\/л, \+[\d,]+ % с \S+ по \S+/.test(totals) && /подорожание обошлось в [\d ,]+ ₽/.test(totals),
    flat(line(totals, '₽/л,')),
  )
  check('год: сколько сберегла бы самая дешёвая АЗС', /было бы на [\d ,]+ ₽ меньше, по \d+ заправк\S+ из \d+/.test(totals), flat(line(totals, 'было бы')))
  const column = await run(`(() => {
    const link = [...document.querySelectorAll('.chart a.chart__col')].at(-1)
    const title = link?.querySelector('title')?.textContent ?? ''
    link?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    return title
  })()`)
  await sleep(400)
  const [, openedMonth, monthPrice] = /^(.+?): всё (.+?₽\/км),/.exec((column ?? '').replace(/[  ]/g, ' ')) ?? []
  totals = await plain()
  const shownMonth = await run(`document.querySelector('.period__title')?.textContent.trim() ?? ''`)
  check(
    'тап по столбцу — открылся этот месяц, цена километра та же',
    Boolean(monthPrice) && shownMonth === openedMonth && has(totals, `· всё ${monthPrice}`),
    `${column}; ${shownMonth}; ${flat(line(totals, '· всё'))}`,
  )
  check('за месяц «Года по месяцам» нет', !(await yearBlock()) && (await run(`document.querySelector('.chart') === null`)) === true)
  await act(`choose(field('filter-car'), '')`)
  await sleep(300)

  // ─ Строки заправок и АЗС подешевле — за всё время.
  await tap('Всё', 400)
  check('за «Всё» «Года по месяцам» нет', !(await yearBlock()))
  const journal = (await rows()).replace(/[  ]/g, ' ')
  check(
    'в строках заправок — «+N км с прошлой», цена растёт, бывает без изменений',
    /\+[\d ]+ км с прошлой/.test(journal) && /цена \+[\d,]+ %/.test(journal) && has(journal, 'цена без изменений'),
    flat(journal),
  )
  const stations = await run(
    `[...document.querySelectorAll('.stats tr')].filter((row) => ['Лукойл', 'Газпром', 'Татнефть'].includes(row.cells[0]?.textContent.trim())).map((row) => row.cells[0].textContent.trim() + ' ' + row.cells[2]?.textContent.trim())`,
  )
  const prices = new Set((stations ?? []).map((each) => each.split(' ').slice(1).join(' ')))
  check('АЗС подешевле — три АЗС с разной средней ценой', stations?.length === 3 && prices.size === 3, (stations ?? []).join('; '))

  // ─ Штрафы: один не оплачен, у другого — дата оплаты.
  await act(`choose(field('filter-kind'), 'fine')`)
  await sleep(400)
  const fines = (await rows()).split(' | ')
  check(
    'штрафов два: один «не оплачен», другой — нет',
    fines.length === 2 && fines.filter((each) => has(each, 'не оплачен')).length === 1,
    fines.join(' | '),
  )
  await act(`[...document.querySelectorAll('.entry')].find((el) => !el.textContent.includes('не оплачен'))?.click()`)
  await sleep(500)
  const paid = await act(`return field('paid')?.checked === true && /^\\d{4}-\\d{2}-\\d{2}$/.test(field('paidDate')?.value ?? '')`)
  check('оплаченный штраф отмечен и с датой оплаты', paid === true, String(paid))
  await tap('Отмена', 400)

  // ─ Маршруты демо: пары, на «Дом → Работа» два маршрута с медианами и разбивками.
  await go('/routes')
  await waitFor(`document.querySelector('.routes .fold__btn') !== null`, 'маршруты демо')
  const demoPairs = await run(`[...document.querySelectorAll('.pair__head .car__name')].map((el) => el.textContent.trim()).join(' | ')`)
  check('в демо — три пары точек', demoPairs === 'Дом → Работа | Дом → ТЦ Мега | Работа → Дом', demoPairs)
  check('в демо у маршрутов — медиана с основанием', /\d+ мин — медиана \d+ поезд/.test(await screen()), flat(line(await screen(), 'медиана')))
  await act(`[...document.querySelectorAll('.pair__head')].find((el) => el.textContent.includes('Дом → Работа'))?.click()`)
  await sleep(600)
  const demoRanked = await run(
    `[...document.querySelectorAll('.routes > section.block > .fold__head .fold__btn')].map((el) => el.textContent.trim()).join(' | ')`,
  )
  const demoPair = await screen()
  check(
    'в демо «Дом → Работа»: два маршрута, по часу выезда, будни и выходные',
    demoRanked.split(' | ').length === 2 && has(demoPair, 'По часу выезда') && has(demoPair, 'Будни и выходные') && has(demoPair, 'вручную — '),
    demoRanked,
  )
  await unfold('Поездки')
  check('в демо поездки с заметкой выделены', (await run(`document.querySelectorAll('.trip--noted').length`)) > 0)

  // ─ Парковки демо: места по городу, у работы утром сразу, вечером мест нет.
  await go('/routes/parkings')
  await waitFor(`document.querySelector('.parkings .fold__btn') !== null`, 'парковки демо')
  const demoCities = await run(`[...document.querySelectorAll('.parkings .fold__btn')].map((el) => el.textContent.trim()).join(' | ')`)
  check('в демо места в двух городах', demoCities === 'Москва | Тверь', demoCities)
  await act(`[...document.querySelectorAll('.parking')].find((el) => el.textContent.includes('вдоль забора у работы'))?.querySelector('.parking__open')?.click()`)
  await sleep(600)
  const demoPlace = await screen()
  check(
    'в демо у работы: утром сразу, вечером почти нет мест; медиана минут; отметки с заметкой',
    has(demoPlace, '8 ч\t100 %\t0 %\t0 %') &&
      /18 ч\t\d+ %\t\d+ %\t(5\d|6\d|7\d|8\d|9\d|100) %/.test(demoPlace) &&
      /Поиск: \d+ мин — медиана \d+ отмет/.test(demoPlace) &&
      has(demoPlace, 'без минут —') &&
      (await run(`document.querySelectorAll('.visit--noted').length`)) > 0,
    flat(line(demoPlace, '18 ч')),
  )

  // ─ Перекрёсток демо (#42): участок дороги в Москве, утром — плотно или стоим, днём — свободно.
  await go('/routes/parkings')
  await waitFor(`document.querySelector('.parkings .parking') !== null`, 'места демо')
  const demoCross = plainSpaces(
    await run(`[...document.querySelectorAll('.parking')].find((el) => el.textContent.includes('перекрёсток'))?.innerText ?? ''`),
  )
  check('в демо среди мест Москвы — перекрёсток, вид «участок дороги»', has(demoCross, 'участок дороги') && /свободно \d+ %, плотно \d+ %, стоим \d+ %/.test(demoCross), flat(demoCross))
  await act(`[...document.querySelectorAll('.parking')].find((el) => el.textContent.includes('перекрёсток'))?.querySelector('.parking__open')?.click()`)
  await sleep(600)
  const demoRoad = await screen()
  const roadFolds = await run(`[...document.querySelectorAll('.parkings .fold__btn')].map((el) => el.textContent.trim()).join(' | ')`)
  const morningJam = /(?:^|\n)8 ч\t(\d+) %\t(\d+) %\t(\d+) %/.exec(demoRoad)
  check(
    'в демо у перекрёстка: «Когда проще проехать», утром чаще плотно и стоим, медиана минут проезда',
    roadFolds === 'Когда проще проехать | Отметки' &&
      has(demoRoad, 'свободно\tплотно\tстоим') &&
      morningJam !== null &&
      Number(morningJam[2]) + Number(morningJam[3]) >= 60 &&
      /Проезд: \d+ мин — медиана \d+ отмет/.test(demoRoad) &&
      has(demoRoad, 'без минут —') &&
      has(demoRoad, 'мин проезда'),
    `${roadFolds}; ${flat(line(demoRoad, '8 ч'))}`,
  )

  // ─ Планы демо: просроченный, «с… по…», регулярный, без срока с ориентиром и один сделанный.
  await go('/plans')
  await waitFor(`document.querySelector('.plans .plan') !== null`, 'планы демо')
  const demoPlans = (await screen()).replace(/[  ]/g, ' ')
  const demoStates = await run(`[...document.querySelectorAll('.plan__state')].map((el) => el.textContent.trim()).join(', ')`)
  check(
    'в демо на «Планах» — просроченный, «пора» «с… по…», регулярный, без срока с ориентиром, расчётной датой и основанием',
    demoStates === 'просрочено, пора' &&
      (await run(`document.querySelectorAll('.plan').length`)) === 4 &&
      / с \d\d\.\d\d\.\d{4} по \d\d\.\d\d\.\d{4}/.test(demoPlans) &&
      /срок \d\d\.\d\d\.\d{4} · через 30 дней · каждые 12 мес\./.test(demoPlans) &&
      has(demoPlans, 'без срока') &&
      /к [\d ]+ км · сейчас около [\d ]+ км · примерно /.test(demoPlans) &&
      /по \d+ показани[а-я]+ с [\d.]+, \d+ км в день/.test(demoPlans),
    `${demoStates}; ${flat(demoPlans)}`,
  )
  check('в демо — один сделанный план в блоке «Сделано»', (await foldSummary('Сделано')) === '· 1', await foldSummary('Сделано'))

  // ─ Импорта в демо нет (Я-44 «FamilyCore»): ни поля, ни выбора машины.
  await go('/settings')
  const demoSections = await run(`[...document.querySelectorAll('section.block:not(.fold--sub) > .fold__head .fold__btn')].map((el) => el.textContent.trim()).join(', ')`)
  check(
    'в демо разделы «Настроек» прежние: «Рядом» нет',
    demoSections === 'Напоминания, Копия данных, Машины, Валюта, Импорт записей, Недавно удалённое, Демо-данные, О приложении',
    demoSections,
  )
  await unfold('Импорт записей')
  check(
    'в демо импорта нет: «В демо импорта нет», поля для ответа нет',
    has(await screen(), 'В демо импорта нет') && (await run(`document.querySelector('.import__text') === null`)) === true,
    line(await screen(), 'импорт'),
  )

  // ─ Звонок в демо не зовётся (Я-51 «FamilyCore»), хотя срок у планов демо есть.
  await unfold('Напоминания')
  check(
    'в демо «Напоминания» — без звонка: сервер не спрошен ни разу',
    has(await screen(), 'Уведомление в день срока плана') && !has(await screen(), 'разбудит сервер') && (await bellRequests()) === '',
    `${await foldSummary('Напоминания')}; ${await bellRequests()}`,
  )

  // ─ Копия в демо (#56) — с выдуманными данными: сохраняется и загружается без ошибок.
  await unfold('Копия данных')
  await catchFiles()
  await tap('Сохранить копию', 0)
  await waitFor(`window.__files.length > 0`, 'файл копии в демо')
  await sleep(500)
  const demoSaved = await screen()
  const demoCopy = await run('window.__files[0]')
  await restoreFrom('avto-demo.json', demoCopy?.text ?? '')
  const demoRestored = await screen()
  check(
    'в демо копия сохраняется и загружается: в файле машины демо, ошибки нет',
    has(demoSaved, 'Файл сохранён') &&
      JSON.parse(demoCopy?.text ?? '{}').data?.cars?.some((car) => car.name === 'Нива') &&
      has(demoRestored, 'Ничего не изменилось'),
    `${demoCopy?.name}; ${line(demoRestored, 'Ничего не')}`,
  )

  check('демо в общую базу nearby не пишет', sharedBefore.includes('Злотые') && (await shared()) === sharedBefore, await shared())

  // ─ Выход: свои записи на месте, полосы нет, демо-база стёрта.
  await unfold('Демо-данные')
  await accept()
  await markOld()
  await tap('Выйти из демо', 0)
  await loaded(`document.querySelector('.demo-bar') === null && document.querySelector('.fold__btn') !== null`, 'выход из демо')
  await go('/')
  await waitFor(HOME_READY, 'журнал после выхода из демо')
  await sleep(500)
  const back = await screen()
  check(
    'после выхода — свои данные: заправка Лукойл, одна запись, полосы «Демо» нет',
    has(back, 'Лукойл') && has(back, '1 запись') && !has(back, 'Демо: данные выдуманные'),
    flat(back),
  )
  check('после выхода демо-база стёрта', (await databases()) === 'avto, family, nearby', await databases())
}

/** Синхронизация с подставным репозиторием: первый проход и правка «с другого устройства». */
async function syncScenario() {
  const syncNow = async (wait = 2500) => {
    await act(`byText('button', 'Синхронизировать')?.click()`)
    await sleep(wait)
    return screen()
  }

  // Проход идёт через пять секунд после последней записи: пусть прошлые
  // записи сценария отработают, пока синхронизация выключена.
  await sleep(6000)

  await go('/settings')
  await unfold('Синхронизация')
  const off = await screen()
  check(
    'синхронизация по умолчанию выключена — данные только в браузере',
    has(off, 'данные живут только в этом браузере'),
    line(off, 'выключен'),
  )

  await act(`document.querySelector('.check input')?.click()`)
  await sleep(500)
  await act(`
    // Записывает уход с поля, а не каждый знак (Я-67 «FamilyCore»).
    const repo = document.querySelector('input[placeholder="владелец/репозиторий"]');
    set(repo, ${JSON.stringify(REPO)});
    blur(repo);
    const token = document.querySelector('input[type=password]');
    set(token, ${JSON.stringify(GOOD_TOKEN)});
    blur(token);
  `)
  await sleep(500)
  await act(`byText('button', 'Проверить доступ')?.click()`)
  await sleep(1500)
  const access = await screen()
  check('«Проверить доступ»: репозиторий найден, приватный', has(access, `Репозиторий ${REPO} найден, приватный.`), line(access, 'Репозиторий'))

  // ─ Первый проход: пустой репозиторий заводится сам, дальше — один коммит.
  const first = await syncNow(3000)
  debug(`экран после первого прохода:\n${first}`)
  const files = Object.keys(repoFiles()).sort()
  check('синхронизация прошла: всё отправлено', has(first, 'Всё отправлено'), line(first, 'отправлен'))
  check(
    'в репозитории meta.json с "app": "avto" и схемой 2 — Я-24 «FamilyCore», Р-28',
    repoJson('meta.json')?.app === 'avto' && repoJson('meta.json')?.schemaVersion === 2,
    JSON.stringify(repoJson('meta.json')),
  )
  check(
    'README «Авто» положен приложением, в нём раскладка по годам',
    (repoFiles()['README.md'] ?? '').startsWith('# Данные приложения «Авто»') &&
      (repoFiles()['README.md'] ?? '').includes('`entries/ГГГГ.json`'),
    (repoFiles()['README.md'] ?? 'README нет').slice(0, 60),
  )
  const expected = ['meta.json', 'README.md', 'cars.json', 'points.json', 'routes.json', 'parkings.json', 'prefs.json', 'plans.json']
  check('справочники и настройки — файлами по 02-Архитектуре', expected.every((path) => files.includes(path)), files.join(', '))
  const slice = repoJson('summary.json')
  check(
    'срез итогов summary.json уехал тем же проходом: форма 1, четыре отрезка (Р-27)',
    slice?.format === 1 && Array.isArray(slice?.periods) && slice.periods.length === 4 && Array.isArray(slice?.attention),
    slice ? `format ${slice.format}, отрезков ${slice.periods?.length}` : 'среза нет',
  )
  const pushed = repoJson('prefs.json')
  check(
    'валюта уехала в prefs.json одной записью prefs:main',
    Array.isArray(pushed) && pushed.length === 1 && pushed[0]?.id === 'prefs:main' && pushed[0]?.currency === '€',
    JSON.stringify(pushed),
  )

  // ─ Другое устройство сменило валюту на «$» и завело план — после синхронизации они здесь.
  const later = new Date(Date.now() + 60_000).toISOString()
  const planElsewhere = { id: '01JABCDEFGHJKMNPQRSTVWXYZ0', updatedAt: later, carId: '01JABCDEFGHJKMNPQRSTVWXYZ1', what: 'план с телефона' }
  commitFromOtherDevice({
    'prefs.json': [{ id: 'prefs:main', updatedAt: later, currency: '$' }],
    'plans.json': [planElsewhere],
  })
  const pulled = await syncNow()
  await sleep(500)
  const synced = await foldSummary('Валюта')
  check('валюта с другого устройства доехала после синхронизации', synced === '· $', `${synced}; ${line(pulled, 'получено')}`)
  const plansHere = await run(`new Promise((done) => {
    const open = indexedDB.open('avto')
    open.onsuccess = () => {
      const all = open.result.transaction('plans').objectStore('plans').getAll()
      all.onsuccess = () => { open.result.close(); done(all.result.map((plan) => plan.what).join(', ')) }
    }
  })`)
  check('план с другого устройства доехал после синхронизации (plans.json)', plansHere === 'план с телефона', plansHere)

  // Его машины здесь нет: план — с меткой удаления, мимо экрана, чтобы не мешал
  // сценарию «Планов». Синхронизация сейчас выключится, метка никуда не уедет.
  await run(`new Promise((done, fail) => {
    const open = indexedDB.open('avto')
    open.onsuccess = () => {
      const base = open.result
      const tx = base.transaction('plans', 'readwrite')
      tx.objectStore('plans').put({ ...${JSON.stringify(planElsewhere)}, deleted: true })
      tx.oncomplete = () => { base.close(); done(true) }
      tx.onerror = () => fail(tx.error)
    }
  })`)

  // Выключить: дальше прогон без сети, и проход не должен пытаться отправлять.
  await act(`document.querySelector('.check input')?.click()`)
  await sleep(500)
  await send('Fetch.disable')
}

// ─── Начало части ──────────────────────────────────────────────────────────

/**
 * То, что оставляют «Настройки», синхронизация и журнал: машина «Солярис 2»
 * с одной заправкой сегодня, валюта «$», токен вписан, а синхронизация
 * выключена. Удалённое — тоже: дальше сценарии проверяют, что оно не всплывает.
 * Пишется мимо экрана: через экран это проверяет часть `base`.
 */
async function seedJournal() {
  await send('Runtime.enable')
  await send('Page.enable')
  await open(APP)
  await run(`(async () => {
    const d = new Date()
    const date = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((each) => String(each).padStart(2, '0')).join('-')
    const updatedAt = d.toISOString()
    const car = '01JABCDEFGHJKMNPQRSTVWX001'
    const mom = '01JABCDEFGHJKMNPQRSTVWX002'
    // Базы заводит само приложение, и не все к первому экрану: открытая раньше него вышла бы пустой.
    const made = async (name) => {
      for (let i = 0; i < 200; i++) {
        if ((await indexedDB.databases()).some((each) => each.name === name)) return
        await new Promise((done) => setTimeout(done, 100))
      }
      throw new Error('начало части: приложение не завело базу ' + name)
    }
    const put = async (name, stores) => {
      await made(name)
      await new Promise((done, fail) => {
        const open = indexedDB.open(name)
        open.onerror = () => fail(open.error)
        open.onsuccess = () => {
          const base = open.result
          const tx = base.transaction(Object.keys(stores), 'readwrite')
          for (const [store, rows] of Object.entries(stores)) for (const row of rows) tx.objectStore(store).put(row)
          tx.oncomplete = () => { base.close(); done() }
          tx.onerror = () => { base.close(); fail(tx.error) }
        }
      })
    }
    await put('avto', {
      cars: [
        { id: car, updatedAt, name: 'Солярис 2', fuel: '95' },
        { id: mom, updatedAt, name: 'Мамина', fuel: '98', deleted: true },
      ],
      entries: [
        { id: '01JABCDEFGHJKMNPQRSTVWX011', updatedAt, carId: car, kind: 'fuel', date, amount: 2000, liters: 40, price: 55.5, station: 'Лукойл', fuel: '95', odometer: 10000, tankAfter: 1 },
        { id: '01JABCDEFGHJKMNPQRSTVWX012', updatedAt, carId: mom, kind: 'wash', date, amount: 500, deleted: true },
        { id: '01JABCDEFGHJKMNPQRSTVWX013', updatedAt, carId: car, kind: 'fuel', date, amount: 2830.5, liters: 50, price: 56.61, station: 'Газпром', fuel: '95', odometer: 10600, deleted: true },
      ],
      plans: [{ id: '01JABCDEFGHJKMNPQRSTVWXYZ0', updatedAt, carId: '01JABCDEFGHJKMNPQRSTVWXYZ1', what: 'план с телефона', deleted: true }],
      prefs: [{ id: 'prefs:main', updatedAt, currency: '$' }],
      settings: [
        { key: 'demoOffered', value: true },
        { key: 'mainCar', value: mom },
        { key: 'syncEnabled', value: false },
      ],
    })
    await put('family', {
      token: [{ key: 'token', value: ${JSON.stringify(GOOD_TOKEN)} }, { key: 'expires', value: ${JSON.stringify(TOKEN_EXPIRES)} }],
      repos: [{ key: 'avto', value: ${JSON.stringify(REPO)} }],
    })
  })()`)
  await reload()
}

// ─── Прогон ────────────────────────────────────────────────────────────────

/**
 * Части прогона: идут разом, у каждой свой браузер и пустая база, внутри —
 * шаги подряд. Каждый `…Scenario` — ровно в одной части, забытый роняет прогон.
 *
 * Новый сценарий — в конец той части, чьи данные ему нужны; своих данных
 * не ждёт — в самую короткую (время частей — в конце вывода). Сценарии
 * одной части видят записи друг друга, разных — нет.
 */
const PARTS = {
  // Пустая база → валюта → синхронизация → машины и журнал: каждый ждёт данные прежнего.
  base: [scenario, syncScenario, journalScenario, askScenario],
  // Местам нужны точки из «Маршрутов».
  routes: [seedJournal, routesScenario, parkingsScenario],
  plans: [seedJournal, plansScenario, pauseScenario, pauseAskScenario],
  launch: [seedJournal, launchScenario, importScenario],
  // Копии нужны записи во всех хранилищах — их заводит двойной тап.
  taps: [seedJournal, doubleTapScenario, farYearScenario, leaveScenario, importCarScenario, editedScenario, backupScenario],
}

// Собираем сами, а не полагаемся на dist от прошлого раза: прогон, который
// молча проверяет вчерашнюю сборку, показывает зелёное на сломанном коде.
const steps = await splitRun(import.meta.url, PARTS, () => build({ root: ROOT, logLevel: 'warn' }))

let server
let browser
let profile

process.on('exit', () => browser?.kill())

try {
  server = await startServer()
  profile = mkdtempSync(join(tmpdir(), 'avto-smoke-'))
  browser = spawn(
    findBrowser(),
    [
      '--headless=new',
      '--remote-debugging-port=0',
      // Пустой временный профиль: своей базы у прогона нет и быть не должно.
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--disable-gpu',
      'about:blank',
    ],
    { stdio: 'ignore' },
  )

  await connect(await pageSocket())
  await runSteps(steps, checks)
} catch (failure) {
  problems.push(failure instanceof Error ? failure.message : String(failure))
} finally {
  socket?.close()
  browser?.kill()
  await server?.close()
}

// Браузер отпускает профиль не мгновенно, и на Windows удаление сразу
// после kill падает с EPERM. Не удалось — не беда: это папка во временных.
await sleep(500)
if (profile) {
  try {
    rmSync(profile, { recursive: true, force: true })
  } catch {
    // Останется до следующей уборки временных файлов.
  }
}

const failed = checks.filter((each) => !each.passed)

for (const each of checks) {
  console.log(`${each.passed ? '  ok' : 'НЕТ '} ${each.what}${each.seen ? ` — ${each.seen}` : ''}`)
}

if (problems.length > 0) {
  console.log('\nБраузер сообщил об ошибках:')
  for (const problem of problems) console.log(`  ${problem}`)
}

const bad = failed.length > 0 || problems.length > 0
console.log(
  bad
    ? `\nЧасть не прошла: проверок ${checks.length}, не сошлось ${failed.length}, ошибок ${problems.length}`
    : `\nЧасть прошла: ${checks.length} проверок, ошибок нет`,
)

await reportPart(checks, problems)
process.exit(bad ? 1 : 0)
