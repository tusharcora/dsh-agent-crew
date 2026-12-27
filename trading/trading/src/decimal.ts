/**
 * Plain decimal text for broker request bodies and canonical ids: never exponent notation.
 *
 * @module @deepseek-ai/dsh-experimental-trading/decimal
 */

/**
 * Format a number as a plain decimal string.
 * @param value - finite number.
 * @returns the decimal text without exponent notation.
 * @throws RangeError for a non-finite value.
 */
export function decimalString(value: number): string {
  if (!Number.isFinite(value)) throw new RangeError(`cannot write ${String(value)} as a decimal`)
  const written = String(value)
  const exponentAt = written.indexOf('e')
  if (exponentAt === -1) return written
  const sign = written.startsWith('-') ? '-' : ''
  const mantissa = written.slice(sign.length, exponentAt)
  const pointAt = mantissa.indexOf('.')
  const digits = mantissa.replace('.', '')
  const point = (pointAt === -1 ? mantissa.length : pointAt) + Number(written.slice(exponentAt + 1))
  if (point <= 0) return `${sign}0.${'0'.repeat(-point)}${digits}`
  return `${sign}${digits}${'0'.repeat(point - digits.length)}`
}
