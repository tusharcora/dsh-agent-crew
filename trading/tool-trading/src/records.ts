/**
 * The desk's session records. They are stored as `plugin:tool-trading/*` plugin records, which any dsh build can
 * reopen and skip, and read back under their `trading/*` names.
 *
 * @module @deepseek-ai/dsh-experimental-tool-trading/records
 */
import { appendPluginRecord, pluginRecordOf, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import type { PluginRecordType, SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { TradingEventMap, TradingEventType } from './types.ts'

/** One desk record read back from a session log. */
export type TradingEvent<K extends TradingEventType = TradingEventType> = {
  [T in K]: { readonly type: T, readonly seq: SessionSeq, readonly time: number, readonly data: TradingEventMap[T] }
}[K]

const RECORDS = {
  'trading/proposal': 'plugin:tool-trading/proposal',
  'trading/order': 'plugin:tool-trading/order',
  'trading/fill': 'plugin:tool-trading/fill',
  'trading/annotation': 'plugin:tool-trading/annotation',
} as const satisfies Record<TradingEventType, PluginRecordType>

const NAMES: ReadonlyMap<string, TradingEventType> = new Map(
  Object.entries(RECORDS).map(([name, record]) => [record, name as TradingEventType]),
)

/**
 * Append one desk record.
 * @param session - the session whose log receives it.
 * @param type - the record's `trading/*` name.
 * @param data - its payload.
 * @returns the record's position in the log.
 */
export function appendTradingEvent<K extends TradingEventType>(session: Session, type: K, data: TradingEventMap[K]): SessionSeq {
  // RECORDS maps each name to the record whose PluginRecordMap payload is TradingEventMap[K].
  return appendPluginRecord(session, RECORDS[type], data as never)
}

/**
 * Read one committed event as a desk record.
 * @param event - any committed session event.
 * @returns the record, or undefined for any other event.
 */
export function tradingEventOf(event: SessionEvent): TradingEvent | undefined {
  const record = pluginRecordOf(event)
  const type = record === undefined ? undefined : NAMES.get(record.type)
  if (record === undefined || type === undefined) return undefined
  return { type, seq: record.seq, time: record.time, data: record.data } as TradingEvent
}
