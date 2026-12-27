import { describe, expect, it } from 'vitest'
import { createTradingViewStore } from '../src/client/view-store.ts'

describe('trading view store', () => {
  it('starts on BTC/USD 1h with EMA and RSI, follows the agent, and applies navigation targets', () => {
    const store = createTradingViewStore().create()
    expect(store.getSnapshot()).toEqual({ symbol: 'BTC/USD', timeframe: '1h', indicators: ['ema', 'rsi'], follow: true,
      tab: 'positions', watchCollapsed: false, annotationsHidden: false, followedCallId: null })
    store.actions.toggleIndicator('macd')
    store.actions.toggleIndicator('ema')
    expect(store.getSnapshot().indicators).toEqual(['rsi', 'macd'])
    store.actions.followed('call-1', 'AAPL', '1D')
    expect(store.getSnapshot()).toMatchObject({ symbol: 'AAPL', timeframe: '1D', followedCallId: 'call-1' })
    store.actions.followed('call-2', 'NVDA')
    expect(store.getSnapshot()).toMatchObject({ symbol: 'NVDA', timeframe: '1D', followedCallId: 'call-2' })
    store.actions.navigated('ETH/USD', '5m')
    expect(store.getSnapshot()).toMatchObject({ symbol: 'ETH/USD', timeframe: '5m' })
    store.actions.navigated()
    expect(store.getSnapshot()).toMatchObject({ symbol: 'ETH/USD', timeframe: '5m' })
    store.actions.show('SPY')
    expect(store.getSnapshot()).toMatchObject({ symbol: 'SPY', timeframe: '5m' })
    store.actions.show('QQQ', '4h')
    store.actions.setTimeframe('15m')
    store.actions.setFollow(false)
    store.actions.setTab('trades')
    store.actions.toggleWatch()
    store.actions.toggleAnnotations()
    expect(store.getSnapshot()).toMatchObject({ symbol: 'QQQ', timeframe: '15m', follow: false, tab: 'trades', watchCollapsed: true,
      annotationsHidden: true })
    expect(store.getSnapshot()).not.toHaveProperty('navigationRevision')
  })
})
