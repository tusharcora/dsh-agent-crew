/**
 * Wire types of the `trading` Remote namespace: chart bars and their live events, the desk snapshot, watchlist rows, and the
 * protective controls' arguments.
 *
 * @module @deepseek-ai/dsh-experimental-trading-gateway/types
 */
import type {
  Asset, AssetClass, Bar, DeskOrder, MarketFeed, MarketUsage, PositionSnapshot, Trail, TradingMode, VenueStatus,
} from '@deepseek-ai/dsh-experimental-trading'
import type { JournalEntry, UserActionEntry } from '@deepseek-ai/dsh-experimental-tool-trading/types'
import type { VenueErrorCode } from '@deepseek-ai/dsh-experimental-trading-venue'
import type {} from '@deepseek-ai/dsh-typert-protocol'

export type { DeskOrder } from '@deepseek-ai/dsh-experimental-trading'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The trading venue refused or failed the operation. */
    'trading/venue': { readonly code: VenueErrorCode }
    /** An argument is not a symbol, timeframe, time, order id, stop, move, or move option the desk accepts. */
    'trading/invalid': { readonly reason: string }
  }
}

/** One page of bar history, oldest first. */
export interface BarPage {
  /** Bars, oldest first. */
  readonly bars: Bar[]
  /** True when the venue had fewer bars than a page: the start of history is reached. */
  readonly complete: boolean
}

/**
 * One event of a chart's bar stream. `history` arrives once history loads and again after each backfill; `bar` replaces
 * or appends the candle with the same start; after a stream gap, `stale` arrives, then a backfilled `history`, then
 * `fresh` with the next live print. A `stale` or `fresh` mark may precede the first `history` (a refused stream or a
 * failed load) or follow it.
 */
export type BarStreamEvent =
  | { readonly kind: 'history'; readonly bars: Bar[]; readonly marketOpen: boolean }
  | { readonly kind: 'bar'; readonly bar: Bar }
  | { readonly kind: 'stale'; readonly reason: string }
  | { readonly kind: 'fresh' }

/** Account values the account bar shows. */
export interface DeskAccount {
  readonly equity: number
  readonly cash: number
  readonly buyingPower: number
  /** Equity at the previous close. */
  readonly lastEquity: number
  /** Equity minus the previous close's equity. */
  readonly dayPl: number
  /** `dayPl` as a percentage of the previous close's equity. */
  readonly dayPlPct: number
  readonly tradingBlocked: boolean
}

/** A journal entry as the desk shows it: the client order id stays in the journal and the broker request. */
export type DeskTrade = Omit<JournalEntry, 'clientOrderId'>

/**
 * Everything the panel shows about the account, re-read on order updates, venue status changes, and a timer. Before the
 * first read completes, `account` and `error` are both absent: the desk is loading.
 */
export interface DeskSnapshot {
  readonly mode: TradingMode
  readonly status: VenueStatus
  /** Readable cause of `status`; empty while ready. */
  readonly statusReason: string
  readonly feed: MarketFeed
  /** Market-data subscriptions in use against the stock-symbol limit. */
  readonly usage: MarketUsage
  /** Absent when the account could not be read (see `error`). */
  readonly account?: DeskAccount
  readonly positions: PositionSnapshot[]
  /** Open orders and their bracket legs, without client order ids. */
  readonly orders: DeskOrder[]
  /** Today's journal entries, oldest first, without client order ids; each carries the proposing session and call. */
  readonly trades: DeskTrade[]
  /**
   * Today's user actions from the panel and Settings (Halt, Resume, Close, Cancel all & flatten, cancel, protective changes and
   * their late-cancel notices), oldest first.
   */
  readonly actions: UserActionEntry[]
  /** Protective settings; absent while the executor is not composed or its live offset is invalid. */
  readonly protection?: DeskProtection
  /** Broker facts (tick, fractional support, minimum size) of every symbol held since the feed started, by ticker. */
  readonly assets: Readonly<Record<string, Asset>>
  /**
   * Orders that left the open orders since the feed started (filled, canceled, replaced, expired, …) in their final state,
   * newest first, at most `closedOrdersKept`; without client order ids.
   */
  readonly closed: DeskOrder[]
  /** Why the account, positions, or orders could not be read. */
  readonly error?: string
  /** When this snapshot was read, UTC epoch milliseconds. */
  readonly at: number
}

/** One watchlist row. */
export interface WatchRow {
  /** The watchlist entry, canonicalized when it parses. */
  readonly symbol: string
  readonly assetClass?: AssetClass
  /** Latest print, or the latest daily close before any print arrives. */
  readonly last?: number
  /** Change from the previous daily close, percent. */
  readonly changePct?: number
  readonly marketOpen?: boolean
  /** True after a stream gap or a broker refusal until the next print. */
  readonly stale: boolean
  /** Readable cause of `stale` when the broker refused the stream. */
  readonly reason?: string
  /** Why the row has no data: an unknown symbol, the stock-symbol limit, or a venue failure. */
  readonly error?: string
}

/** An Add stop request from the panel: a fixed trigger or a trailing distance, for a quantity. */
export type StopInput =
  | { readonly qty: number; readonly trigger: number }
  | { readonly qty: number; readonly trail: Trail }

/** How a move may change risk: `lower` lets a stop move down (Edit only); `briefGap` accepts a crypto cancel-then-place. */
export interface MoveOptions {
  readonly lower?: boolean
  readonly briefGap?: boolean
}

/** The protective settings and capability the panel needs. */
export interface DeskProtection {
  /** Where Add stop's line starts below the price, as a fraction. */
  readonly stopStartDistance: number
  /** Crypto stop-limit offset, as a fraction. */
  readonly cryptoStopLimitOffset: number
  /** Whether crypto stops can be replaced (and so dragged). */
  readonly cryptoReplace: boolean
}
