/**
 * Wire-argument validation for the protective controls: the browser's values are untrusted, so every number, union
 * member, and option is checked here before the executor sees it. Each refusal is a `trading/invalid` Remote error.
 *
 * @module @deepseek-ai/dsh-experimental-trading-gateway/controls
 */
import type { Trail } from '@deepseek-ai/dsh-experimental-trading'
import type { MoveChange } from '@deepseek-ai/dsh-experimental-tool-trading/types'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { MoveOptions, StopInput } from './types.ts'

const invalid = (reason: string): RemoteError => new RemoteError('trading/invalid', reason, { reason })

/**
 * The fields of a wire object; anything else (null, an array, a primitive) has none.
 * @param value - wire value.
 * @returns its own fields.
 */
function fieldsOf(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? { ...value } : {}
}

/**
 * A finite number greater than zero.
 * @param value - wire value.
 * @param name - field name for the refusal.
 * @returns the number.
 */
function positive(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw invalid(`${name} must be a finite number greater than zero`)
  return value
}

/**
 * A trailing distance: a positive value of kind `percent` or `price`.
 * @param value - wire value.
 * @returns the trail.
 */
function trailOf(value: unknown): Trail {
  const fields = fieldsOf(value)
  const amount = positive(fields.value, 'trail')
  if (fields.kind === 'percent' || fields.kind === 'price') return { kind: fields.kind, value: amount }
  throw invalid('trail kind must be percent or price')
}

/**
 * Validate an Add stop request: a positive quantity and exactly one of a positive trigger or a trail.
 * @param value - wire value.
 * @returns the request.
 * @throws RemoteError `trading/invalid`.
 */
export function parseStop(value: unknown): StopInput {
  const fields = fieldsOf(value)
  const qty = positive(fields.qty, 'qty')
  const hasTrigger = 'trigger' in fields
  if (hasTrigger === 'trail' in fields) throw invalid('give exactly one of trigger or trail')
  return hasTrigger ? { qty, trigger: positive(fields.trigger, 'trigger') } : { qty, trail: trailOf(fields.trail) }
}

/**
 * Validate a move: exactly one of a positive stop price, a positive limit price, or a trail.
 * @param value - wire value.
 * @returns the change.
 * @throws RemoteError `trading/invalid`.
 */
export function parseMove(value: unknown): MoveChange {
  const fields = fieldsOf(value)
  if (Object.keys(fields).length === 1) {
    if (typeof fields.stopPrice === 'number') return { stopPrice: positive(fields.stopPrice, 'stopPrice') }
    if (typeof fields.limitPrice === 'number') return { limitPrice: positive(fields.limitPrice, 'limitPrice') }
    if ('trail' in fields) return { trail: trailOf(fields.trail) }
  }
  throw invalid('give exactly one of stopPrice, limitPrice, or trail')
}

/**
 * Validate move options; an absent option is false.
 * @param value - wire value; undefined means none.
 * @returns the options with both flags.
 * @throws RemoteError `trading/invalid`.
 */
export function parseMoveOptions(value: unknown): Required<MoveOptions> {
  const fields = fieldsOf(value)
  const flag = (name: keyof MoveOptions): boolean => {
    const set = fields[name]
    if (set === undefined || typeof set === 'boolean') return set === true
    throw invalid('lower and briefGap must be true or false')
  }
  return { lower: flag('lower'), briefGap: flag('briefGap') }
}
