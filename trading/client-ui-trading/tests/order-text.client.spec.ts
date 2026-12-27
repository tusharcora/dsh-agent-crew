import { brandString } from '@deepseek-ai/dsh-brand'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { BrokerOrderId, DeskOrder } from '@deepseek-ai/dsh-experimental-trading'
import { describe, expect, it } from 'vitest'
import { en } from '../src/client/locales.ts'
import {
  bracketLine, brokerFields, orderLine, orderSize, requestFields, submissionLine, timeInForceLabel,
} from '../src/client/order-text.ts'

const t = makeTranslate(en)
const aapl = { assetClass: 'equity', ticker: 'AAPL' } as const
const stop: DeskOrder = { id: brandString<BrokerOrderId>('o-7'), symbol: { assetClass: 'equity', ticker: 'AAPL' }, side: 'sell',
  type: 'stop', timeInForce: 'gtc', qty: 2, stopPrice: 220, filledQty: 0, status: 'open' }

describe('order text', () => {
  it('shows the type and stop price of an open protective stop', () => {
    expect(orderLine(t, brokerFields(stop))).toBe('SELL 2 AAPL · stop 220.00 · GTC')
  })

  it('shows both prices of a stop limit and a notional order in dollars, even when the broker reports a quantity', () => {
    expect(orderLine(t, brokerFields({ ...stop, side: 'buy', type: 'stop_limit', limitPrice: 236, stopPrice: 235, timeInForce: 'day' })))
      .toBe('BUY 2 AAPL · stop limit · limit 236.00 · stop 235.00 · day')
    const { stopPrice: _stop, ...market } = stop
    expect(orderSize(t, brokerFields({ ...market, type: 'market', notional: 500 }))).toBe('SELL $500.00 of AAPL')
    expect(orderLine(t, brokerFields({ ...market, type: 'market', notional: 500, timeInForce: 'ioc' })))
      .toBe('SELL $500.00 of AAPL · market · IOC')
  })

  it('keeps a size it cannot read as a dash and a broker time-in-force code the desk does not place', () => {
    const { qty: _qty, ...unsized } = stop
    expect(orderSize(t, brokerFields(unsized))).toBe('SELL — AAPL')
    expect(timeInForceLabel(t, 'opg')).toBe('opg')
  })

  it('shows proposed limit, stop-limit, notional, and bracket orders in full', () => {
    const limit = requestFields({ symbol: aapl, side: 'buy', qty: 2, type: 'limit', limitPrice: 230, timeInForce: 'day' })
    expect(limit === undefined ? undefined : orderLine(t, limit)).toBe('BUY 2 AAPL · limit 230.00 · day')
    const stopLimit = requestFields({ symbol: aapl, side: 'buy', qty: 2, type: 'stop_limit', limitPrice: 236, stopPrice: 235,
      timeInForce: 'gtc' })
    expect(stopLimit === undefined ? undefined : orderLine(t, stopLimit))
      .toBe('BUY 2 AAPL · stop limit · limit 236.00 · stop 235.00 · GTC')
    const notional = requestFields({ symbol: aapl, side: 'buy', notional: 500, type: 'market', timeInForce: 'day' })
    expect(notional === undefined ? undefined : orderSize(t, notional)).toBe('BUY $500.00 of AAPL')
    expect(notional === undefined ? undefined : orderLine(t, notional)).toBe('BUY $500.00 of AAPL · market · day')
    expect(bracketLine(t, { takeProfit: 250, stopLoss: 220 })).toBe('Bracket: take profit 250.00 · stop loss 220.00')
    expect(bracketLine(t, undefined)).toBeUndefined()
  })

  it('reads a recorded order without trusting its fields', () => {
    expect(requestFields(undefined)).toBeUndefined()
    expect(requestFields({ side: 'hold', symbol: aapl })).toBeUndefined()
    expect(requestFields({ side: 'buy', symbol: { ticker: '' } })).toBeUndefined()
    expect(requestFields({ side: 'buy' })).toBeUndefined()
    const loose = requestFields({ side: 'sell', symbol: aapl, type: 'trailing_stop', qty: -1, notional: Number.NaN, limitPrice: 0,
      stopPrice: '220' })
    expect(loose === undefined ? undefined : orderLine(t, loose)).toBe('SELL — AAPL · other · —')
    expect(bracketLine(t, { takeProfit: 250 })).toBe('Bracket: take profit 250.00 · stop loss —')
  })

  it('says how the order is sent: capped, at market, or as proposed', () => {
    expect(submissionLine(t, { type: 'limit', limitPrice: 63_460.32, timeInForce: 'ioc', capped: true }, 62_832))
      .toBe('Sent as a limit capped at 63,460.32 (IOC) so the fill stays within 1.00% of the approved price')
    expect(submissionLine(t, { type: 'limit', limitPrice: 99, timeInForce: 'ioc', capped: true }, 100))
      .toBe('Sent as a limit capped at 99.00 (IOC) so the fill stays within 1.00% of the approved price')
    expect(submissionLine(t, { type: 'limit', limitPrice: 99, timeInForce: 'ioc', capped: true }, 0))
      .toBe('Sent as a limit capped at 99.00 (IOC) so the fill stays within — of the approved price')
    expect(submissionLine(t, { type: 'market', timeInForce: 'day', capped: false })).toBe('Sent as a market order (day)')
    expect(submissionLine(t, { type: 'stop_limit', limitPrice: 236, timeInForce: 'gtc', capped: false }))
      .toBe('Sent as proposed (stop limit, GTC)')
    expect(submissionLine(t, { type: 'limit', capped: true })).toBe('Sent as proposed (limit, —)')
    expect(submissionLine(t, { type: 'trailing_stop' })).toBeUndefined()
    expect(submissionLine(t, undefined)).toBeUndefined()
  })
})
