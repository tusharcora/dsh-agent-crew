/**
 * Executor configuration: live risk limits, drift tolerance, stale-quote window, and crypto stop-limit offset (edited in
 * Settings → Trading and read at every check), and the fixed `get_bars` window, protective settings, and timers. Limits
 * change only through configuration, never from chat.
 *
 * @module @deepseek-ai/dsh-experimental-tool-trading/config
 */
import type { Volatile } from '@deepseek-ai/cordis'
import { CRYPTO_STOP_OFFSET_RANGE, parseSymbol, type RiskLimits } from '@deepseek-ai/dsh-experimental-trading'
import z from '@deepseek-ai/schemastery'

/** Executor configuration as the plugin receives it. */
export interface Config {
  /** Largest estimated order value in dollars. */
  maxOrderNotional: Volatile<number>
  /** Largest position value as a fraction of equity (`0.2` = 20%), counting open orders and pending proposals. */
  maxPositionPct: Volatile<number>
  /** Day loss as a fraction of the previous close's equity at which exposure-increasing orders stop. */
  dailyLossPct: Volatile<number>
  /** Desk orders per trading day, counting pending proposals. */
  maxOrdersPerDay: Volatile<number>
  /** Whether sells may open or extend a short position; fixed, because `trading-alpaca` enforces `no_shorting` at the broker. */
  allowShort: boolean
  /** Whether buys may exceed cash; fixed, because `trading-alpaca` enforces a 1x margin multiplier at the broker. */
  allowMargin: boolean
  /** Tickers allowed; empty allows every ticker. */
  allowlist: Volatile<string[]>
  /** Tickers never allowed. */
  denylist: Volatile<string[]>
  /** Quote age above which market orders are refused while the market is open, milliseconds. */
  staleQuoteMs: Volatile<number>
  /** Allowed price drift between approval and submission, and the market-order price cap, as a fraction. */
  driftTolerance: Volatile<number>
  /** Bars `get_bars` returns when the call names no limit; part of the tool description. */
  barsDefault: number
  /** Most bars `get_bars` returns; part of the tool description. */
  barsCap: number
  /** Interval between re-reads of open and in-flight orders, milliseconds. */
  reconcileMs: number
  /** Waits before retrying a crypto exit the broker rejected for insufficient balance right after a fill; one retry each. */
  exitRetryMs: number[]
  /** Distance below the current price where Add stop's ghost line starts, as a fraction (`0.03` = 3%). */
  stopStartDistance: number
  /** Crypto stop-limit offset: limit = trigger × (1 − offset), as a fraction within 0.1%–5%; edited in Settings → Trading. */
  cryptoStopLimitOffset: Volatile<number>
  /** How long a protective change waits for the order stream to acknowledge it before one lookup decides, milliseconds. */
  protectiveAckMs: number
  /** Waits between re-reads of open orders after a protective cancel (take-profit conversion, crypto cancel-then-place). */
  cancelSettleMs: number[]
  /** How long a protective cancel Alpaca had not confirmed after `cancelSettleMs` stays watched for a late cancel, milliseconds. */
  cancelWatchMs: number
}

/** The plain values a configuration row carries. */
export type ConfigInput = { [K in keyof Config]?: Config[K] extends Volatile<infer T> ? T : Config[K] }

/** Largest drift tolerance: it is also the market-order price cap, so it bounds how far a capped order may fill from the card. */
export const MAX_DRIFT = 0.05

/** Validated configuration schema with the spec's defaults; the schema bounds what the settings form accepts. */
export const Config: z<ConfigInput, Config> = z.object({
  maxOrderNotional: z.number().min(0).default(1_000).volatile(),
  maxPositionPct: z.number().min(0).max(1).default(0.2).volatile(),
  dailyLossPct: z.number().min(0).max(1).default(0.03).volatile(),
  maxOrdersPerDay: z.natural().default(20).volatile(),
  allowShort: z.boolean().default(false),
  allowMargin: z.boolean().default(false),
  allowlist: z.array(z.string()).default([]).volatile(),
  denylist: z.array(z.string()).default([]).volatile(),
  staleQuoteMs: z.number().min(0).default(30_000).volatile(),
  driftTolerance: z.number().min(0).max(MAX_DRIFT).default(0.01).volatile(),
  barsDefault: z.number().default(100),
  barsCap: z.number().default(500),
  reconcileMs: z.number().default(60_000),
  exitRetryMs: z.array(z.number()).default([500, 1_000, 2_000]),
  stopStartDistance: z.number().min(0.001).max(0.5).default(0.03),
  cryptoStopLimitOffset: z.number().min(CRYPTO_STOP_OFFSET_RANGE.min).max(CRYPTO_STOP_OFFSET_RANGE.max).default(0.01).volatile(),
  protectiveAckMs: z.number().min(1_000).default(10_000),
  cancelSettleMs: z.array(z.number().min(0)).min(1).default([250, 500, 1_000, 2_000]),
  cancelWatchMs: z.number().min(1_000).default(600_000),
})

/** The values every risk check reads, captured once per check. */
export interface LiveSettings {
  /** The limits `checkRisk` applies. */
  readonly limits: RiskLimits
  /** Re-check drift tolerance and market-order cap, as a fraction. */
  readonly driftTolerance: number
}

const MAX_BARS = 10_000

function fail(message: string): never {
  throw new RangeError(`tool-trading: ${message}`)
}

function finite(name: string, value: number, min: number, max?: number): void {
  if (Number.isFinite(value) && value >= min && (max === undefined || value <= max)) return
  fail(`${name} must be a finite number >= ${min}${max === undefined ? '' : ` and <= ${max}`}`)
}

function whole(name: string, value: number, min: number): void {
  if (!(Number.isInteger(value) && value >= min)) fail(`${name} must be a whole number >= ${min}`)
}

function tickers(name: string, values: readonly string[]): string[] {
  return values.map((value) => {
    try {
      return parseSymbol(value).ticker
    } catch (error) {
      return fail(`${name} entry ${JSON.stringify(value)}: ${(error as Error).message}`)
    }
  })
}

/**
 * Read the live limits once for one check, rejecting values the schema cannot express (non-finite, out of range,
 * fractional counts) and canonicalizing the symbol lists, so a bad value never silently loosens a check.
 * @param config - the plugin's configuration.
 * @returns the limits and drift tolerance in force now.
 * @throws RangeError naming the first invalid field.
 */
export function liveSettings(config: Config): LiveSettings {
  const limits = {
    maxOrderNotional: config.maxOrderNotional.get(), maxPositionPct: config.maxPositionPct.get(), dailyLossPct: config.dailyLossPct.get(),
    maxOrdersPerDay: config.maxOrdersPerDay.get(), allowShort: config.allowShort, allowMargin: config.allowMargin,
    allowlist: tickers('allowlist', config.allowlist.get()), denylist: tickers('denylist', config.denylist.get()),
    staleQuoteMs: config.staleQuoteMs.get(),
  }
  finite('maxOrderNotional', limits.maxOrderNotional, 0)
  finite('maxPositionPct', limits.maxPositionPct, 0, 1)
  finite('dailyLossPct', limits.dailyLossPct, 0, 1)
  whole('maxOrdersPerDay', limits.maxOrdersPerDay, 0)
  finite('staleQuoteMs', limits.staleQuoteMs, 0)
  const driftTolerance = config.driftTolerance.get()
  if (!(Number.isFinite(driftTolerance) && driftTolerance >= 0 && driftTolerance <= MAX_DRIFT)) {
    fail(`driftTolerance must be a finite number >= 0 and <= ${String(MAX_DRIFT)}`)
  }
  return { limits, driftTolerance }
}

/**
 * Read the crypto stop-limit offset for one protective change, rejecting a live value outside the spec's bounds.
 * @param config - the plugin's configuration.
 * @returns the offset as a fraction.
 * @throws RangeError naming the field.
 */
export function cryptoStopLimitOffset(config: Config): number {
  const offset = config.cryptoStopLimitOffset.get()
  finite('cryptoStopLimitOffset', offset, CRYPTO_STOP_OFFSET_RANGE.min, CRYPTO_STOP_OFFSET_RANGE.max)
  return offset
}

/**
 * Validate the fixed fields and the initial live values, so a misconfigured row fails the executor at load.
 * @param config - the plugin's configuration.
 * @throws RangeError naming the first invalid field.
 */
export function validateConfig(config: Config): void {
  liveSettings(config)
  whole('barsDefault', config.barsDefault, 1)
  if (!(Number.isInteger(config.barsCap) && config.barsCap >= config.barsDefault && config.barsCap <= MAX_BARS)) {
    fail(`barsCap must be a whole number between barsDefault (${config.barsDefault}) and ${MAX_BARS}`)
  }
  finite('reconcileMs', config.reconcileMs, 1_000)
  if (!config.exitRetryMs.every(delay => Number.isFinite(delay) && delay >= 0)) {
    fail('exitRetryMs entries must be finite numbers >= 0')
  }
  finite('stopStartDistance', config.stopStartDistance, 0.001, 0.5)
  cryptoStopLimitOffset(config)
  finite('protectiveAckMs', config.protectiveAckMs, 1_000)
  if (!config.cancelSettleMs.every(delay => Number.isFinite(delay) && delay >= 0)) {
    fail('cancelSettleMs entries must be finite numbers >= 0')
  }
  finite('cancelWatchMs', config.cancelWatchMs, 1_000)
}
