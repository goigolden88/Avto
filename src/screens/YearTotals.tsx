import type { MouseEvent } from 'react'
import type { Entry } from '../app/model.ts'
import { MISSING_CAR } from '../modules/log/cars.ts'
import { entriesCount } from '../modules/log/filter.ts'
import { formatMoney, formatNumber } from '../modules/log/numbers.ts'
import {
  byFills,
  dearestText,
  fewMonthsText,
  literExtraText,
  litersSkippedText,
  literText,
  MIN_MONTHS,
  monthTitle,
  ongoingText,
  pricedMonths,
  savingText,
  yearStats,
  yearSumText,
  type MonthCost,
} from '../modules/log/year.ts'
import { formatDateLoose, isMonthStr, MONTHS_SHORT, type MonthStr } from '../shared/core/dates.ts'
import { BarChart } from '../shared/ui/BarChart.tsx'
import { Fold } from '../shared/ui/Fold.tsx'
import { useToday } from '../shared/ui/useToday.ts'

/** Адрес столбца: тап по нему перехватывается, месяц берётся отсюда. */
const MONTH_HREF = '#/?month='

/** Шаг делений графика — от копейки: километр бывает и дешевле единицы валюты. */
const TICK_UNIT = 0.01

/**
 * «Год по месяцам» (Р-37) — подраздел «Итогов» при отборе «Год»: километр по
 * месяцам, литр, самая дешёвая АЗС, самое дорогое и прошлый год рядом. Всё —
 * по машине из отбора; график — только у одной машины. Чего посчитать не из
 * чего, того нет.
 */
export function YearTotals({
  entries,
  carId,
  year,
  names,
  currency,
  onMonth,
}: {
  entries: readonly Entry[]
  carId: string | null
  year: number
  names: ReadonlyMap<string, string>
  currency: string
  /** Тап по столбцу: открыть этот месяц в отборе. */
  onMonth: (month: MonthStr) => void
}) {
  const day = useToday()
  const { months, liters, saving, dearest, own, previous } = yearStats(entries, carId, year, day)
  const ongoing = ongoingText(year, day)
  const skipped = litersSkippedText(liters)

  return (
    <Fold id="journal:totals:year" title="Год по месяцам" sub>
      {ongoing && (
        <p className="muted totals__note">
          Год идёт: посчитано {ongoing}.
        </p>
      )}

      <h3 className="totals__head">Цена километра по месяцам, {currency}/км</h3>
      {months === null ? (
        <p className="totals__note">Выберите машину — покажу километр по месяцам.</p>
      ) : pricedMonths(months) < MIN_MONTHS ? (
        <p className="totals__note">{fewMonthsText(pricedMonths(months))}</p>
      ) : (
        <MonthsChart months={months} currency={currency} day={day} onMonth={onMonth} />
      )}

      {(liters.changes.length > 0 || skipped) && (
        <>
          <h3 className="totals__head">Литр</h3>
          <ul className="plain totals__cars">
            {liters.changes.map((each) => (
              <li key={each.fuel} className="totals__car">
                <span>{literText(each, currency)}</span>
                <span className="muted">{[literExtraText(each, currency), byFills(each.count)].filter(Boolean).join(', ')}</span>
              </li>
            ))}
          </ul>
          {skipped && <p className="muted totals__note">{skipped}</p>}
        </>
      )}

      {saving && (
        <>
          <h3 className="totals__head">АЗС</h3>
          <p className="totals__note">{savingText(saving, currency)}</p>
          <p className="muted totals__note">
            Против средней цены самой дешёвой АЗС того же месяца и топлива; дорога до неё не посчитана.
          </p>
        </>
      )}

      {dearest.length > 0 && (
        <>
          <h3 className="totals__head">Самое дорогое, кроме заправок</h3>
          <ul className="plain totals__cars">
            {dearest.map((entry) => (
              <li key={entry.id} className="totals__car">
                <span className="entry__top">
                  <span>{dearestText(entry)}</span>
                  <span className="entry__amount">{formatMoney(entry.amount, currency)}</span>
                </span>
                <span className="muted">
                  {formatDateLoose(entry.date)}
                  {carId === null && ` · ${names.get(entry.carId) ?? MISSING_CAR}`}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      {previous && (
        <>
          <h3 className="totals__head">Рядом с прошлым годом</h3>
          <ul className="plain totals__cars">
            <li className="totals__car">
              <span>{yearSumText(own, currency, day)}</span>
              <span className="muted">{entriesCount(own.records)}</span>
            </li>
            <li className="totals__car">
              <span>{yearSumText(previous, currency, day)}</span>
              <span className="muted">
                {entriesCount(previous.records)}
                {ongoing && ' · прошлый год — весь'}
              </span>
            </li>
          </ul>
        </>
      )}
    </Fold>
  )
}

/** Столбцы графика — ссылки ядра; отбор живёт в состоянии, поэтому переход заменяется выбором месяца. */
function MonthsChart({
  months,
  currency,
  day,
  onMonth,
}: {
  months: readonly MonthCost[]
  currency: string
  day: string
  onMonth: (month: MonthStr) => void
}) {
  function choose(event: MouseEvent) {
    const href = event.target instanceof Element ? event.target.closest('a')?.getAttribute('href') : null
    if (!href?.startsWith(MONTH_HREF)) return
    event.preventDefault()
    const month = href.slice(MONTH_HREF.length)
    if (isMonthStr(month)) onMonth(month)
  }

  return (
    <div onClick={choose}>
      <BarChart
        label="Цена километра по месяцам"
        unit={TICK_UNIT}
        tickText={(value) => formatNumber(value)}
        peakText={(value) => formatMoney(value, currency)}
        items={months.map((each, index) => ({
          value: each.price,
          label: MONTHS_SHORT[index] ?? '',
          title: monthTitle(each, currency, day),
          muted: each.price === null,
          // Месяц без цены не ссылка: открывать под столбцом нечего.
          ...(each.price === null ? {} : { href: `${MONTH_HREF}${each.month}` }),
        }))}
      />
      <p className="muted totals__note">Нажмите на столбец — откроется этот месяц. Серая подпись — месяц без данных.</p>
    </div>
  )
}
