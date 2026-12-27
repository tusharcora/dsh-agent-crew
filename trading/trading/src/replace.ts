/**
 * The canonical text of a replace request, hashed into the replacement's client order id so a retried replace reuses it.
 *
 * @module @deepseek-ai/dsh-experimental-trading/replace
 */
import { decimalString } from './decimal.ts'
import type { ReplaceChange } from './types.ts'

/**
 * Serialize a change with a fixed field order (quantity, stop, limit, trail kind, trail value), absent fields as `null`,
 * and numbers as decimal strings.
 * @param change - the requested change.
 * @returns a JSON array text; equal changes give equal text whatever order the caller wrote the fields in.
 * @throws RangeError for a non-finite number.
 */
export function canonicalChange(change: ReplaceChange): string {
  const text = (value: number | undefined): string | null => (value === undefined ? null : decimalString(value))
  return JSON.stringify([
    text(change.qty), text(change.stopPrice), text(change.limitPrice), change.trail?.kind ?? null, text(change.trail?.value),
  ])
}
