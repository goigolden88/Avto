/**
 * Планы вперёд — поле `ahead` среза итогов для «Линии» «Тотального Учёта»
 * (Р-44; договор — Я-63 «FamilyCore»): несделанные планы машин не в архиве, у
 * которых срок впереди.
 *
 * Введённый срок — днём; дата по пробегу — расчёт, и отдаётся только месяцем:
 * день прыгал бы с каждой заправкой. Машина на паузе (Р-50) — только срок. «Пора» и «просрочено» — не впереди и сюда
 * не идут. Сколько планов, в каком порядке и как далеко — решает ядро.
 *
 * Переносятся «что сделать» и имя машины. Заметки, ориентира по пробегу,
 * госномера, сервиса и сумм здесь нет никогда.
 *
 * Чистая функция, без React и без базы.
 */

import type { Car, Entry, Plan } from '../app/model.ts'
import { activeCars, NO_NAME } from '../modules/log/cars.ts'
import { mileagesOf } from '../modules/log/pace.ts'
import { aheadWhen, plansLater } from '../modules/plans/plans.ts'
import { AHEAD_NAME, aboutHealth, aheadName, type Ahead } from '../shared/core/ahead.ts'
import { monthOf, type DateStr } from '../shared/core/dates.ts'

/** Из чего считаются планы вперёд: только синхронизируемое (Я-16 «FamilyCore»). */
export type AheadData = { cars: readonly Car[]; entries: readonly Entry[]; plans: readonly Plan[] }

/** Экран, где план виден. */
const LINK = '/plans'

const SEPARATOR = ' · '

/** Столько знаков остаётся «что сделать», каким бы длинным ни было имя машины. */
const WHAT_MIN = 12

/** Знаки, а не единицы UTF-16: эмодзи — один знак, как в ядре. */
const lengthOf = (text: string) => Array.from(text).length

/** Не длиннее `limit` знаков вместе с «…»: по слову, а очень длинное слово — посреди. */
function shorten(text: string, limit: number): string {
  const letters = Array.from(text)
  if (letters.length <= limit) return text
  const cut = letters.slice(0, limit - 1).join('')
  const space = letters[limit - 1] === ' ' ? cut.length : cut.lastIndexOf(' ')
  const kept = space > limit / 2 ? cut.slice(0, space) : cut
  return `${kept.replace(/[\s,;:.…–—-]+$/u, '')}…`
}

/**
 * Название плана с машиной: «Замена масла · Солярис». Не влезает в `AHEAD_NAME` —
 * короче становится «что сделать»: без машины два масла не различить. Имя машины
 * режется, только когда само почти во всю длину.
 */
function withCar(what: string, car: Car): string {
  const name = aheadName(car.name) || NO_NAME
  const room = AHEAD_NAME - lengthOf(SEPARATOR)
  const shortCar = shorten(name, room - Math.min(lengthOf(what), WHAT_MIN))
  return `${shorten(what, room - lengthOf(shortCar))}${SEPARATOR}${shortCar}`
}

/** Планы вперёд на день `day`. Планов нет — пустой список. */
export function plansForLine({ cars, entries, plans }: AheadData, day: DateStr): Ahead[] {
  const active = activeCars(cars)
  const mileages = mileagesOf(entries, cars, day)
  return plansLater(plans, cars, day, mileages).flatMap((plan): Ahead[] => {
    // Машины нет: удалена или ещё не приехала — чей это план, не сказать.
    const car = active.find((each) => each.id === plan.carId)
    const when = aheadWhen(plan, day, mileages)
    // Пишет человек, поэтому слова о здоровье дальше не идут (Я-63 «FamilyCore»).
    if (!car || !when || aboutHealth(plan.what)) return []
    const what = aheadName(plan.what)
    if (what === '') return []
    return [
      {
        key: `plan.${plan.id}`,
        name: active.length > 1 ? withCar(what, car) : what,
        when: when.about ? monthOf(when.date) : when.date,
        link: LINK,
      },
    ]
  })
}
