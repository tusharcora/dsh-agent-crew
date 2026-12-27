/**
 * Arguments of `annotate_chart`: read-only chart annotations the agent draws for one symbol. Every value is
 * validated here, at the model-JSON boundary; labels lose control and bidirectional formatting characters and become
 * one line of at most 80 code points.
 *
 * @module @deepseek-ai/dsh-experimental-tool-trading/annotations
 */
import { parseSymbol, type TradingSymbol } from '@deepseek-ai/dsh-experimental-trading'
import type { ChartAnnotation, ChartPoint } from './types.ts'

/** Most annotations one call may draw. */
export const MAX_ANNOTATIONS_PER_CALL = 10
/** Longest label kept, in Unicode code points. */
export const MAX_LABEL_CHARS = 80

/** A parsed `annotate_chart` call. */
export interface AnnotateRequest {
  /** The symbol whose chart is annotated. */
  readonly symbol: TradingSymbol
  /** Draw annotations, or clear the agent's annotations for the symbol. */
  readonly action: 'draw' | 'clear'
  /** Annotations to draw; empty for `clear`. */
  readonly annotations: ChartAnnotation[]
}

type Fields = Readonly<Record<string, unknown>>

/**
 * Control characters (C0, DEL, C1 including U+0085) and bidirectional formatting characters (embeddings, overrides,
 * isolates, and marks): a label may not break lines or reorder the text around it, so it cannot pass as order text.
 */
const UNSAFE = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)

function label(fields: Fields, problems: string[], at: string): string {
  const text = typeof fields.label === 'string' ? fields.label.replace(UNSAFE, ' ').replace(/\s+/gu, ' ').trim() : ''
  if (text === '') problems.push(`${at}: label must not be empty`)
  // Code points, not grapheme clusters: one cluster can carry any number of combining marks.
  return Array.from(text).slice(0, MAX_LABEL_CHARS).join('').trimEnd()
}

function price(fields: Fields, name: string, problems: string[], at: string): number {
  const value = fields[name]
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  problems.push(`${at}: ${name} must be a positive number`)
  return 0
}

function time(fields: Fields, name: string, problems: string[], at: string): number {
  const value = fields[name]
  const t = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/u.test(value) ? Date.parse(value) : Number.NaN
  if (Number.isFinite(t)) return t
  problems.push(`${at}: ${name} must be an ISO 8601 time`)
  return 0
}

function annotation(value: unknown, problems: string[], at: string): ChartAnnotation | undefined {
  if (!isFields(value)) {
    problems.push(`${at}: must be an object`)
    return undefined
  }
  switch (value.type) {
    case 'level':
      return { kind: 'level', label: label(value, problems, at), price: price(value, 'price', problems, at) }
    case 'zone': {
      const result = { kind: 'zone', label: label(value, problems, at), low: price(value, 'low', problems, at),
        high: price(value, 'high', problems, at) } as const
      if (result.low > 0 && result.high > 0 && result.low >= result.high) problems.push(`${at}: low must be below high`)
      return result
    }
    case 'trend': {
      const from: ChartPoint = { t: time(value, 'start_time', problems, at), price: price(value, 'start_price', problems, at) }
      const to: ChartPoint = { t: time(value, 'end_time', problems, at), price: price(value, 'end_price', problems, at) }
      if (from.t > 0 && to.t > 0 && from.t >= to.t) problems.push(`${at}: start_time must be before end_time`)
      return { kind: 'trend', label: label(value, problems, at), from, to }
    }
    case 'note':
      return { kind: 'note', label: label(value, problems, at),
        at: { t: time(value, 'time', problems, at), price: price(value, 'price', problems, at) } }
    default:
      // `type` is model JSON, not a closed union: anything else is reported, not asserted.
      problems.push(`${at}: type must be level, zone, trend, or note`)
      return undefined
  }
}

/**
 * Parse `annotate_chart` arguments.
 * @param args - the tool call's arguments.
 * @returns the symbol, the action, and the annotations to draw (none for `clear`).
 * @throws Error naming every problem, joined by `; `.
 */
export function parseAnnotateArgs(args: unknown): AnnotateRequest {
  const fields: Fields = isFields(args) ? args : {}
  const problems: string[] = []
  let symbol: TradingSymbol = { assetClass: 'equity', ticker: '' }
  try {
    symbol = parseSymbol(typeof fields.symbol === 'string' ? fields.symbol : '')
  } catch (error) {
    problems.push(`symbol: ${(error as Error).message}`)
  }
  const action = fields.action
  if (action !== 'draw' && action !== 'clear') problems.push('action must be draw or clear')
  const list = Array.isArray(fields.annotations) ? fields.annotations : []
  if (action === 'draw' && (list.length === 0 || list.length > MAX_ANNOTATIONS_PER_CALL)) {
    problems.push(`draw needs 1 to ${String(MAX_ANNOTATIONS_PER_CALL)} annotations`)
  }
  if (action === 'clear' && list.length > 0) problems.push('clear takes no annotations')
  const annotations = action === 'draw' && list.length <= MAX_ANNOTATIONS_PER_CALL
    ? list.flatMap((value, index) => annotation(value, problems, `annotations[${String(index)}]`) ?? [])
    : []
  if (problems.length > 0) throw new Error(problems.join('; '))
  return { symbol, action: action === 'clear' ? 'clear' : 'draw', annotations }
}
