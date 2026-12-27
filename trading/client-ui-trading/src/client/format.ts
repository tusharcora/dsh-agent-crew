/** Number and time formatting for the trading UI (values, not copy). */

/** Fraction digits for a price: two at a dollar or more, enough for two significant digits below (at most eight). */
function decimals(value: number): number {
  const size = Math.abs(value)
  return size >= 1 ? 2 : Math.min(8, 2 + Math.max(0, -Math.floor(Math.log10(size))))
}

const minus = (text: string): string => text.replace('-', '−')

/**
 * Format a price.
 * @param value - price.
 * @returns grouped price with two decimals, more for sub-dollar prices.
 */
export function price(value: number): string {
  const digits = value === 0 ? 2 : decimals(value)
  return new Intl.NumberFormat('en-US', { minimumFractionDigits: digits === 2 ? 2 : 0, maximumFractionDigits: digits }).format(value)
}

/**
 * Format a dollar amount.
 * @param value - dollars.
 * @returns `$1,234.56`, with `−` for a negative amount.
 */
export function money(value: number): string {
  return minus(new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value))
}

/**
 * Format a dollar change with its sign.
 * @param value - dollars.
 * @returns `+$1.00` or `−$1.00`.
 */
export function signedMoney(value: number): string {
  return value >= 0 ? `+${money(value)}` : money(value)
}

/**
 * Format a percent change with its sign and two decimals.
 * @param value - percent.
 * @returns `+0.21%` or `−1.50%`.
 */
export function percent(value: number): string {
  const text = `${Math.abs(value).toFixed(2)}%`
  return value >= 0 ? `+${text}` : `−${text}`
}

/**
 * Format a fraction as a percent with two decimals.
 * @param fraction - share of a whole (0.0094 for 0.94%).
 * @returns `0.94%`.
 */
export function share(fraction: number): string {
  return minus(new Intl.NumberFormat('en-US', { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(fraction))
}

/**
 * A recorded number when it is a finite positive number; recorded proposals are read from the session log without validation.
 * @param value - a recorded field.
 * @returns the number, or undefined for anything else.
 */
export function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

/**
 * Format a share or coin quantity.
 * @param value - shares or coins.
 * @returns the quantity without trailing zeros.
 */
export function quantity(value: number): string {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 8, useGrouping: false }).format(value)
}

/**
 * An order's size: dollars for a notional order (even when the broker also reports a quantity), else shares or coins.
 * @param qty - quantity, when known.
 * @param notional - dollar amount, when notional.
 * @returns `$500.00`, `2`, or `—` when neither is known.
 */
export function amount(qty?: number, notional?: number): string {
  if (notional !== undefined) return money(notional)
  return qty === undefined ? '—' : quantity(qty)
}

/**
 * Format a time as the local clock.
 * @param t - UTC epoch milliseconds.
 * @returns local `HH:MM`.
 */
export function clock(t: number): string {
  return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(t)
}

/**
 * Format a time as a UTC minute.
 * @param t - UTC epoch milliseconds.
 * @returns `YYYY-MM-DD HH:MM UTC`.
 */
export function isoMinute(t: number): string {
  return `${new Date(t).toISOString().slice(0, 16).replace('T', ' ')} UTC`
}
