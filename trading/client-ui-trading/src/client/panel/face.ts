/** The Trading tab's inject face, its props, and its navigation parameters. */
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { ThemeSnapshot } from '@deepseek-ai/dsh-client-ui-theme/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { BrokerOrderId, Timeframe } from '@deepseek-ai/dsh-experimental-trading'
import type {} from '@deepseek-ai/dsh-experimental-tool-trading/types'
import type { WatchRow } from '@deepseek-ai/dsh-experimental-trading-gateway/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ChartSurfaceFactory } from '../chart/surface.ts'
import type { KeysState } from '../keys.ts'
import type { NS } from '../locales.ts'
import type { BarsState, DeskView } from '../sources.ts'
import type { TradingViewStore } from '../view-store.ts'

declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
  interface SidebarRightTabParamsMap {
    /** Show this symbol and timeframe on the Trading tab's chart. */
    trading: { readonly symbol?: string; readonly timeframe?: Timeframe }
  }
}

/** The Trading tab type's identity and slot key. */
export const TAB_ID = '@deepseek-ai/dsh-experimental-client-ui-trading'

/** What a user control returned: success (with the closing-order count for Cancel all & flatten) or a readable refusal. */
export type ControlOutcome = { readonly ok: true; readonly count?: number } | { readonly ok: false; readonly message: string }

/** The user's controls; each resolves to its outcome and never throws. */
export interface PanelControls {
  /** Halt new orders. */
  halt(): Promise<ControlOutcome>
  /** Resume after a halt. */
  resume(): Promise<ControlOutcome>
  /** Cancel every open order and close every position; `count` is the number of closing orders sent. */
  flatten(): Promise<ControlOutcome>
  /** @param symbol - canonical ticker whose open orders are cancelled and whose position is sold at market. */
  closePosition(symbol: string): Promise<ControlOutcome>
  /** @param orderId - broker order id to cancel; refused while trading is halted. */
  cancelOrder(orderId: BrokerOrderId): Promise<ControlOutcome>
}

/** Watchlist edits through the gateway's live setting; each resolves to a readable refusal or undefined. */
export interface WatchlistActions {
  /** @param text - typed symbol; refused when it does not parse. */
  add(text: string): Promise<string | undefined>
  /** @param symbol - canonical ticker of the row to remove. */
  remove(symbol: string): Promise<string | undefined>
}

/** The registration's inject face. */
export interface TradingPanelInjected {
  /** Live sources: the account desk, the watchlist rows, the application theme, and the Alpaca keys. */
  readonly hooks: {
    readonly desk: HostObservable<DeskView | undefined>
    readonly watch: HostObservable<WatchRow[]>
    readonly theme: HostObservable<ThemeSnapshot>
    readonly keys: HostObservable<KeysState>
  }
  /** One chart's bars by `barKey(symbol, timeframe)`. */
  readonly keyedHooks: { readonly bars: (key: string) => HostObservable<BarsState> }
  /** Load the page of bars before the oldest one of a chart. */
  readonly loadOlder: (key: string) => void
  readonly controls: PanelControls
  readonly watchlist: WatchlistActions
  /** Write the Alpaca keys; resolves whether both are configured afterwards. */
  readonly saveKeys: (keyId: string, secret: string) => Promise<boolean>
  /** Open the proposing Session and scroll to the call when it is loaded. */
  readonly openTrade: (sessionId: SessionId, callId?: string) => void
  /** Creates the chart's drawing surface. */
  readonly createSurface: ChartSurfaceFactory
}

/** Full props of the Trading tab body. */
export type TradingPanelProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<typeof NS> & PropsStore<TradingViewStore>
  & InjectFace<TradingPanelInjected>
