/**
 * Readers of persisted trading tool metadata and arguments. Tool results are read back from the session log without validation,
 * so each reader returns a checked copy: a record missing a field the view needs reads as absent, and a malformed optional part
 * (a summary, an indicator, a price) is left out.
 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolResultNode } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { type BrokerOrderId, isTimeframe, type MarketFeed, type ProposalId } from '@deepseek-ai/dsh-experimental-trading'
import type {
  AccountReport, AnnotationReport, BarsMeta, OrderReport, PositionReport, SwingPoint,
} from '@deepseek-ai/dsh-experimental-tool-trading/types'
import { positive } from '../format.ts'

type Fields = Readonly<Record<string, unknown>>
const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const isString = (value: unknown): value is string => typeof value === 'string'
const nullable = (value: unknown): number | null => isNumber(value) ? value : null

function summaryOf(value: unknown): BarsMeta['summary'] {
  if (!isFields(value) || !isNumber(value.last) || !isNumber(value.high) || !isNumber(value.low) || !isNumber(value.changePct)) return null
  const points = (list: unknown): SwingPoint[] => Array.isArray(list)
    ? list.flatMap(item => isFields(item) && isNumber(item.t) && isNumber(item.price) ? [{ t: item.t, price: item.price }] : [])
    : []
  return {
    last: value.last, high: value.high, low: value.low, changePct: value.changePct,
    swingHighs: points(value.swingHighs), swingLows: points(value.swingLows),
  }
}

function indicatorsOf(value: unknown): BarsMeta['indicators'] {
  if (!isFields(value)) return {}
  const single = (key: 'sma20' | 'ema20' | 'rsi14') =>
    isNumber(value[key]) || value[key] === null ? { [key]: nullable(value[key]) } : {}
  const { macd, bollinger } = value
  return {
    ...single('sma20'), ...single('ema20'), ...single('rsi14'),
    ...isFields(macd) ? { macd: { macd: nullable(macd.macd), signal: nullable(macd.signal), histogram: nullable(macd.histogram) } } : {},
    ...isFields(bollinger)
      ? { bollinger: { upper: nullable(bollinger.upper), middle: nullable(bollinger.middle), lower: nullable(bollinger.lower) } }
      : {},
  }
}

const FEEDS: readonly MarketFeed[] = ['iex', 'sip']

/**
 * Read get_bars metadata.
 * @param meta - persisted get_bars metadata.
 * @returns the bars view copy, or undefined without a symbol, a supported timeframe, and well-formed bar rows.
 */
export function barsMetaOf(meta: unknown): BarsMeta | undefined {
  if (!isFields(meta) || !isString(meta.symbol) || !isString(meta.timeframe) || !isTimeframe(meta.timeframe)) return undefined
  const rows = meta.bars
  if (!Array.isArray(rows)) return undefined
  const bars: number[][] = []
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 6 || !row.every(isNumber)) return undefined
    bars.push(row)
  }
  const feed = FEEDS.find(item => item === meta.feed)
  return {
    symbol: meta.symbol, timeframe: meta.timeframe, summary: summaryOf(meta.summary), indicators: indicatorsOf(meta.indicators), bars,
    ...feed === undefined ? {} : { feed },
  }
}

const VENUE_STATUSES = ['unconfigured', 'ready', 'halted', 'blocked'] as const

/**
 * Read get_account metadata.
 * @param meta - persisted get_account metadata.
 * @returns the account report, or undefined when a figure, the mode, or the status cannot be read.
 */
export function accountOf(meta: unknown): AccountReport | undefined {
  if (!isFields(meta) || (meta.mode !== 'paper' && meta.mode !== 'live')) return undefined
  const status = VENUE_STATUSES.find(item => item === meta.status)
  const { equity, cash, buyingPower, dayPl, dayPlPct } = meta
  if (status === undefined || !isNumber(equity) || !isNumber(cash) || !isNumber(buyingPower) || !isNumber(dayPl) || !isNumber(dayPlPct)) {
    return undefined
  }
  return { mode: meta.mode, status, equity, cash, buyingPower, dayPl, dayPlPct, tradingBlocked: meta.tradingBlocked === true }
}

/** The position fields the get_positions view shows. */
export type PositionLine = Pick<PositionReport, 'symbol' | 'qty' | 'avgEntryPrice' | 'currentPrice' | 'unrealizedPl'>

/**
 * Read get_positions metadata.
 * @param meta - persisted get_positions metadata.
 * @returns the rows, or undefined when the metadata is not a list or a row lacks a symbol or a figure the view shows.
 */
export function positionsOf(meta: unknown): PositionLine[] | undefined {
  if (!Array.isArray(meta)) return undefined
  const rows: PositionLine[] = []
  for (const row of meta) {
    if (!isFields(row) || !isString(row.symbol)) return undefined
    const { qty, avgEntryPrice, currentPrice, unrealizedPl } = row
    if (!isNumber(qty) || !isNumber(avgEntryPrice) || !isNumber(currentPrice) || !isNumber(unrealizedPl)) return undefined
    rows.push({ symbol: row.symbol, qty, avgEntryPrice, currentPrice, unrealizedPl })
  }
  return rows
}

/**
 * Read place_order or cancel_order metadata.
 * @param meta - persisted place_order or cancel_order metadata.
 * @returns the order report, or undefined without its ids, symbol, side, type, time in force, status, and filled quantity;
 *   sizes and prices that are not positive numbers are left out.
 */
export function orderReportOf(meta: unknown): OrderReport | undefined {
  if (!isFields(meta) || (meta.side !== 'buy' && meta.side !== 'sell') || !isNumber(meta.filledQty)) return undefined
  const { proposalId, orderId, symbol, type, timeInForce, status } = meta
  if (!isString(proposalId) || !isString(orderId) || !isString(symbol) || !isString(type) || !isString(timeInForce) || !isString(status)) {
    return undefined
  }
  const optional = (key: 'qty' | 'notional' | 'limitPrice' | 'stopPrice' | 'filledAvgPrice') => {
    const value = positive(meta[key])
    return value === undefined ? {} : { [key]: value }
  }
  return {
    proposalId: brandString<ProposalId>(proposalId), orderId: brandString<BrokerOrderId>(orderId),
    symbol, side: meta.side, type, timeInForce, status, filledQty: meta.filledQty, capped: meta.capped === true,
    ...optional('qty'), ...optional('notional'), ...optional('limitPrice'), ...optional('stopPrice'), ...optional('filledAvgPrice'),
  }
}

/**
 * Read annotate_chart metadata.
 * @param meta - persisted annotate_chart metadata.
 * @returns the annotation report, or undefined when a field cannot be read.
 */
export function annotationOf(meta: unknown): AnnotationReport | undefined {
  if (!isFields(meta) || !isString(meta.ticker) || !isNumber(meta.count)) return undefined
  return meta.action === 'draw' || meta.action === 'clear' ? { ticker: meta.ticker, action: meta.action, count: meta.count } : undefined
}

/**
 * Read a call's arguments for display.
 * @param raw - the call's argument JSON.
 * @returns the arguments object, or an empty object for missing or malformed JSON.
 */
export function argsOf(raw: string | undefined): Fields {
  if (raw === undefined) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return isFields(parsed) ? parsed : {}
  } catch (_malformed) {
    return {} // Model JSON that does not parse shows the view without arguments.
  }
}

/**
 * The reasons of a denied or failed call. A pre-execute denial joins its reasons with newlines; a failure's message stays one
 * reason even when it contains `; `.
 * @param block - the failed result.
 * @returns each non-empty line of its text, without the `Error: ` prefix.
 */
export function deniedReasons(block: Pick<ToolResultNode, 'content'>): string[] {
  const text = block.content.map(item => (item.type === 'text' ? item.text : '')).join('\n').replace(/^Error:\s*/u, '')
  return text.split('\n').map(reason => reason.trim()).filter(reason => reason !== '')
}
