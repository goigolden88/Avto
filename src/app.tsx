import { useEffect } from 'react'
import { HashRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { config } from './app/config.ts'
import { db, sync } from './app/core.ts'
import { ROUTES_PATH, routesTabShown, type RoutesUse } from './modules/routes/tab.ts'
import { reminders } from './notify.ts'
import { CoreProvider } from './shared/ui/core.tsx'
import { Layout, type Tab } from './shared/ui/Layout.tsx'
import { Ask } from './screens/Ask.tsx'
import { Help } from './screens/Help.tsx'
import { Home } from './screens/Home.tsx'
import { Parkings } from './screens/Parkings.tsx'
import { Plans } from './screens/Plans.tsx'
import { RoutesTab } from './screens/RoutesTab.tsx'
import { Settings } from './screens/Settings.tsx'
import { useRoutesUse } from './screens/useRoutes.ts'

/**
 * Роутинг через хеш: на GitHub Pages обычные пути дают 404 при обновлении
 * страницы — сервер ищет файл, которого нет. Всё после # до сервера не доходит.
 *
 * Синхронизация запускается здесь, один раз на приложение: проход идёт по
 * таймеру и по событиям и не зависит от того, какой экран открыт. Не
 * настроена — проход ничего не делает и в сеть не ходит.
 *
 * Общий интерфейс ядра — нижняя панель, «Настройки синхронизации»,
 * сворачивание, «Что нового» — берёт базу и синхронизацию из `CoreProvider`
 * (Я-03 «FamilyCore»); вкладки — пропсом.
 */
const TABS: readonly Tab[] = [
  // Журнал живёт на «Главной». Места — не вкладкой, а своим экраном
  // внутри «Маршрутов»: ими пользуются редко (Р-24). Планы — третьей
  // вкладкой (Р-28).
  { to: '/', name: 'Главная', end: true },
  { to: ROUTES_PATH, name: 'Маршруты', end: false },
  { to: '/plans', name: 'Планы', end: false },
]

/** Без «Маршрутов» — пока ими не пользуются (Р-38). */
const TABS_WITHOUT_ROUTES = TABS.filter((tab) => tab.to !== ROUTES_PATH)

/** Один на всё время: иначе каждая перерисовка приложения будила бы всех, кто берёт ядро. */
const CORE = { config, db, sync }

/**
 * Каркас с вкладками по записям и адресу (Р-38). Отдельно от `App`: адрес
 * известен только внутри `HashRouter`. Пока база не прочитана, панель
 * пустая: «две, потом три» — это кнопка, прыгнувшая из-под пальца.
 */
function Shell({ use }: { use: RoutesUse }) {
  const { pathname } = useLocation()
  if (use === 'unknown') return <Layout tabs={[]} />
  return <Layout tabs={routesTabShown(use, pathname) ? TABS : TABS_WITHOUT_ROUTES} />
}

export function App() {
  useEffect(() => sync?.startAutoSync(), [])
  // Звонки о сроках планов (Р-39): план звонков следует за записями. В демо звонка нет.
  useEffect(() => reminders.bell?.start(), [])
  const use = useRoutesUse()

  return (
    <CoreProvider value={CORE}>
      <HashRouter>
        <Routes>
          <Route path="/" element={<Shell use={use} />}>
            <Route index element={<Home />} />
            <Route path="routes" element={<RoutesTab />} />
            {/* Места — экран по ссылке с «Маршрутов», не вкладка (Р-24, Р-31):
                вкладка «Маршруты» на нём остаётся подсвеченной. Адрес —
                прежний, с парковок. */}
            <Route path="routes/parkings" element={<Parkings />} />
            <Route path="plans" element={<Plans />} />
            {/* «Настройки» — не вкладка: шестерёнка в шапке главного экрана.
                Вкладка «Маршруты» спрятана — вход в них отсюда (Р-38). */}
            <Route path="settings" element={<Settings routesHidden={use === 'empty'} />} />
            {/* Справка — «?» рядом с шестерёнкой, тоже не вкладка (Р-30). */}
            <Route path="help" element={<Help />} />
            {/* «Спросить ИИ» — значок между ними, тоже не вкладка (Р-41). */}
            <Route path="ai" element={<Ask />} />
            {/* Незнакомый адрес — на главный: приложение открывается,
                а не показывает пустоту. */}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </HashRouter>
    </CoreProvider>
  )
}
