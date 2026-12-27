// oxlint-disable typescript/no-misused-spread -- `Config` names a plain-object interface; the rule mistakes the interface
// merged with the `Config` schema value for a class instance.
import { describe, expect, it } from 'vitest'
import { Config, type ConfigInput, cryptoStopLimitOffset, liveSettings, validateConfig } from '../src/config.ts'

const config = (input: ConfigInput = {}): Config => Config(input)

describe('tool-trading Config', () => {
  it('defaults to the spec limits and reads them live', () => {
    expect(liveSettings(config())).toEqual({
      limits: {
        maxOrderNotional: 1_000, maxPositionPct: 0.2, dailyLossPct: 0.03, maxOrdersPerDay: 20, allowShort: false,
        allowMargin: false, allowlist: [], denylist: [], staleQuoteMs: 30_000,
      },
      driftTolerance: 0.01,
    })
    const { barsDefault, barsCap, reconcileMs, exitRetryMs } = config()
    expect({ barsDefault, barsCap, reconcileMs, exitRetryMs }).toEqual({ barsDefault: 100, barsCap: 500, reconcileMs: 60_000,
      exitRetryMs: [500, 1_000, 2_000] })
  })

  it('canonicalizes the symbol lists at every read', () => {
    expect(liveSettings(config({ allowlist: ['btcusd', 'AAPL'], denylist: ['eth/usd'] })).limits)
      .toMatchObject({ allowlist: ['BTC/USD', 'AAPL'], denylist: ['ETH/USD'] })
  })

  it.each([
    ['maxOrderNotional', Number.POSITIVE_INFINITY, 'maxOrderNotional must be a finite number >= 0'],
    ['dailyLossPct', Number.NaN, 'dailyLossPct must be a finite number >= 0 and <= 1'],
    ['driftTolerance', 0.06, 'driftTolerance must be a finite number >= 0 and <= 0.05'],
  ] as const)('refuses a live %s of %s', (field, value, message) => {
    // The schema bounds form input; a value the bounds cannot express (NaN, Infinity) still reaches the reader.
    const bad: Config = { ...config(), [field]: { get: () => value } }
    expect(() => liveSettings(bad)).toThrow(new RangeError(`tool-trading: ${message}`))
  })

  it.each([
    [{ maxPositionPct: 1.5 }], [{ maxOrdersPerDay: 2.5 }], [{ staleQuoteMs: -5 }], [{ maxOrderNotional: -1 }],
    [{ driftTolerance: 0.0501 }],
  ] as const)('refuses %o at the schema, naming the field', (input) => {
    expect(() => config(input)).toThrow(Object.keys(input).join())
  })

  it('accepts the largest drift tolerance, which is also the market-order cap', () => {
    expect(liveSettings(config({ driftTolerance: 0.05 })).driftTolerance).toBe(0.05)
  })

  it('keeps shorting and margin fixed rather than live, because the broker enforces them', () => {
    const fixed = config({ allowShort: false, allowMargin: false })
    expect(fixed.allowShort).toBe(false)
    expect(fixed.allowMargin).toBe(false)
    expect(liveSettings(fixed).limits).toMatchObject({ allowShort: false, allowMargin: false })
  })

  it.each([
    [{ barsDefault: 0 }, 'barsDefault must be a whole number >= 1'],
    [{ barsCap: 50 }, 'barsCap must be a whole number between barsDefault (100) and 10000'],
    [{ reconcileMs: 10 }, 'reconcileMs must be a finite number >= 1000'],
    [{ exitRetryMs: [100, Number.NaN] }, 'exitRetryMs entries must be finite numbers >= 0'],
    [{ denylist: ['not a symbol'] }, 'denylist entry "not a symbol"'],
    [{ stopStartDistance: Number.NaN }, 'stopStartDistance must be a finite number >= 0.001 and <= 0.5'],
    [{ cryptoStopLimitOffset: Number.NaN }, 'cryptoStopLimitOffset must be a finite number >= 0.001 and <= 0.05'],
    [{ protectiveAckMs: Number.NaN }, 'protectiveAckMs must be a finite number >= 1000'],
    [{ cancelSettleMs: [250, Number.NaN] }, 'cancelSettleMs entries must be finite numbers >= 0'],
  ])('fails at load for %o', (input, message) => {
    expect(() => { validateConfig(config(input)) }).toThrow(`tool-trading: ${message}`)
  })

  it('defaults the protective settings and refuses a crypto offset outside 0.1%–5%', () => {
    const { stopStartDistance, protectiveAckMs, cancelSettleMs } = config()
    expect({ stopStartDistance, protectiveAckMs, cancelSettleMs })
      .toEqual({ stopStartDistance: 0.03, protectiveAckMs: 10_000, cancelSettleMs: [250, 500, 1_000, 2_000] })
    expect(config().cryptoStopLimitOffset.get()).toBe(0.01)
    expect(cryptoStopLimitOffset(config({ cryptoStopLimitOffset: 0.05 }))).toBe(0.05)
    expect(() => config({ cryptoStopLimitOffset: 0.06 })).toThrow('cryptoStopLimitOffset')
    expect(() => config({ cryptoStopLimitOffset: 0.0005 })).toThrow('cryptoStopLimitOffset')
    expect(() => { validateConfig(config({ stopStartDistance: 0.6 })) }).toThrow('stopStartDistance')
  })

  it('reads the crypto offset live and refuses a live value the schema cannot express', () => {
    const bad: Config = { ...config(), cryptoStopLimitOffset: { get: () => Number.POSITIVE_INFINITY } }
    expect(() => cryptoStopLimitOffset(bad))
      .toThrow(new RangeError('tool-trading: cryptoStopLimitOffset must be a finite number >= 0.001 and <= 0.05'))
  })

  it('defaults the late-cancel watch to ten minutes and refuses one under a second', () => {
    expect(config().cancelWatchMs).toBe(600_000)
    expect(() => { validateConfig(config({ cancelWatchMs: 500 })) }).toThrow('cancelWatchMs')
    const bad: Config = { ...config(), cancelWatchMs: Number.NaN }
    expect(() => { validateConfig(bad) }).toThrow('tool-trading: cancelWatchMs must be a finite number >= 1000')
  })
})
