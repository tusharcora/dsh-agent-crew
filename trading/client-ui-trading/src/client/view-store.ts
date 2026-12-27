/** The Trading tab's per-Session view state: chart symbol and timeframe, indicators, Follow agent, and panel toggles. */
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'
import type { Timeframe } from '@deepseek-ai/dsh-experimental-trading'
import type { IndicatorName } from '@deepseek-ai/dsh-experimental-tool-trading/types'

/** Bottom tab of the panel. */
export type PanelTab = 'positions' | 'orders' | 'trades'

/**
 * What the Trading tab shows. The last applied tab navigation is not kept here: sidebar navigation revisions restart
 * with each tab occurrence, so the panel tracks the applied revision itself.
 */
export interface TradingViewState {
  /** Chart symbol. */
  symbol: string
  /** Chart candle length. */
  timeframe: Timeframe
  /** Indicators drawn on the chart, in toggle order. */
  indicators: IndicatorName[]
  /** Switch the chart to the agent's latest get_bars or place_order call. */
  follow: boolean
  /** Selected bottom tab. */
  tab: PanelTab
  /** Whether the watchlist is collapsed. */
  watchCollapsed: boolean
  /** Whether agent annotations are hidden on the chart. */
  annotationsHidden: boolean
  /** The agent call the chart last followed. */
  followedCallId: string | null
}

type Actions = {
  show: (draft: TradingViewState, symbol: string, timeframe?: Timeframe) => void
  setTimeframe: (draft: TradingViewState, timeframe: Timeframe) => void
  toggleIndicator: (draft: TradingViewState, name: IndicatorName) => void
  setFollow: (draft: TradingViewState, follow: boolean) => void
  followed: (draft: TradingViewState, callId: string, symbol: string, timeframe?: Timeframe) => void
  navigated: (draft: TradingViewState, symbol?: string, timeframe?: Timeframe) => void
  setTab: (draft: TradingViewState, tab: PanelTab) => void
  toggleWatch: (draft: TradingViewState) => void
  toggleAnnotations: (draft: TradingViewState) => void
}

/** The view store's handle type. */
export type TradingViewStore = EngineStoreHandle<TradingViewState, Actions>

/**
 * Create the Trading tab's view store; one instance per Session, persisted in the browser.
 * @returns the store handle.
 */
export function createTradingViewStore(): TradingViewStore {
  return defineStore({
    persist: 'trading.view',
    init: (): TradingViewState => ({
      symbol: 'BTC/USD', timeframe: '1h', indicators: ['ema', 'rsi'], follow: true, tab: 'positions', watchCollapsed: false,
      annotationsHidden: false, followedCallId: null,
    }),
    actions: {
      show: (draft, symbol, timeframe) => { draft.symbol = symbol; if (timeframe !== undefined) draft.timeframe = timeframe },
      setTimeframe: (draft, timeframe) => { draft.timeframe = timeframe },
      toggleIndicator: (draft, name) => {
        draft.indicators = draft.indicators.includes(name) ? draft.indicators.filter(item => item !== name) : [...draft.indicators, name]
      },
      setFollow: (draft, follow) => { draft.follow = follow },
      followed: (draft, callId, symbol, timeframe) => {
        draft.followedCallId = callId
        draft.symbol = symbol
        if (timeframe !== undefined) draft.timeframe = timeframe
      },
      navigated: (draft, symbol, timeframe) => {
        if (symbol !== undefined) draft.symbol = symbol
        if (timeframe !== undefined) draft.timeframe = timeframe
      },
      setTab: (draft, tab) => { draft.tab = tab },
      toggleWatch: (draft) => { draft.watchCollapsed = !draft.watchCollapsed },
      toggleAnnotations: (draft) => { draft.annotationsHidden = !draft.annotationsHidden },
    },
  })
}
