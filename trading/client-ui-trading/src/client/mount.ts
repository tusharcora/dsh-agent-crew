/** Source-safe browser registration of the trading UI: the Remote mount, the live sources, and every slot entry. */
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-approval/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import type { ThemeSnapshot } from '@deepseek-ai/dsh-client-ui-theme/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { parseSymbol, type Timeframe } from '@deepseek-ai/dsh-experimental-trading'
import type {} from '@deepseek-ai/dsh-experimental-trading-gateway/remote'
import type { BarStreamEvent, DeskSnapshot, WatchRow } from '@deepseek-ai/dsh-experimental-trading-gateway/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { selectTradingApproval, TradingApproval } from './approval/TradingApproval.tsx'
import { createChartSurface } from './chart/surface.ts'
import { type AlpacaSettings, KeysController } from './keys.ts'
import { en, NS, type TradingKey } from './locales.ts'
import { type ControlOutcome, type PanelControls, TAB_ID, type TradingPanelInjected, type WatchlistActions } from './panel/face.ts'
import { TradingPanel } from './panel/TradingPanel.tsx'
import { TradingSettingsController } from './settings/settings-controller.ts'
import { TradingSettings, type TradingSettingsInjected } from './settings/TradingSettings.tsx'
import { BarSource, type DeskView, loseDesk, messageOf, type RemoteStreamHandle, StreamSource } from './sources.ts'
import { AnnotateToolView } from './toolviews/AnnotateToolView.tsx'
import { BarsToolView, type ToolViewInjected } from './toolviews/BarsToolView.tsx'
import { OrderToolView } from './toolviews/OrderToolView.tsx'
import { AccountToolView, PositionsToolView } from './toolviews/TableToolViews.tsx'
import { createTradingViewStore } from './view-store.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Trading panel, approval card, tool views, and settings copy. */
    trading: TradingKey
  }
}

/** Browser services the trading UI needs before the Remote is mounted. */
export const inject = ['remote', 'slots', 'locale', 'sidebarRight', 'sidebarRightTabs', 'configForms', 'theme', 'uiWorkspace']

/** The `trading-gateway` settings fields the panel edits. */
interface GatewaySettings {
  /** Watchlist entries as stored: raw spellings the gateway canonicalizes. */
  watchlist?: string[]
}

/** Wait before the first reopen of an ended stream, milliseconds; it doubles per loss in a row up to 30 s. */
const RETRY_MS = 2_000
/** Chart sources kept beyond which the oldest unsubscribed ones leave the cache. */
const KEPT_CHARTS = 8

/** The handle a chart source opens after disposal; `StreamSource` disposes it without iterating. */
const NO_STREAM: RemoteStreamHandle<BarStreamEvent> = {
  dispose: () => {},
  /* v8 ignore next -- never iterated: the source is closed when it receives this handle */
  async *[Symbol.asyncIterator]() {},
}

/** The live sources shared by every registration. */
export interface TradingSources {
  /** The account stream; `undefined` until the first snapshot arrives, and marked disconnected while its stream is lost. */
  readonly desk: StreamSource<DeskSnapshot, DeskView | undefined>
  /** The watchlist rows stream. */
  readonly watch: StreamSource<WatchRow[], WatchRow[]>
  /**
   * @param key - `barKey(symbol, timeframe)`.
   * @returns that chart's source.
   */
  bars(key: string): BarSource
}

/**
 * Create the live sources over `ctx.remote.trading`; they close when `ctx` is disposed. Beyond eight cached chart
 * sources, the oldest sources without subscribers leave the cache without closing: an unsubscribed source holds no
 * stream, and a holder that subscribes to it later still opens one, which `ctx` disposal closes.
 * @param ctx - browser Context with the mounted `remote.trading` namespace.
 * @returns the sources.
 */
export function createSources(ctx: Context): TradingSources {
  const remote = ctx.remote.trading
  const report = (message: string): void => { ctx.logger.warn(`client-ui-trading: ${message}`) }
  const desk = new StreamSource<DeskSnapshot, DeskView | undefined>(signal => remote.streamAccount(signal), undefined,
    (_state, event) => event, report, RETRY_MS, { lose: loseDesk })
  const watch = new StreamSource<WatchRow[], WatchRow[]>(signal => remote.streamWatchlist(signal), [], (_state, event) => event, report,
    RETRY_MS)
  const charts = new Map<string, BarSource>()
  // Every chart source with an open stream, cached or evicted, so disposal reaches the evicted ones too.
  const streaming = new Set<BarSource>()
  // After disposal an evicted source a holder subscribes to closes instead of opening a Remote stream.
  let disposed = false
  const evict = (kept: string): void => {
    for (const [key, source] of charts) {
      if (charts.size <= KEPT_CHARTS) return
      if (key !== kept && source.idle()) charts.delete(key)
    }
  }
  const bars = (key: string): BarSource => {
    let source = charts.get(key)
    if (source === undefined) {
      const split = key.lastIndexOf('|')
      const symbol = key.slice(0, split)
      // The key was built by `barKey`, so its suffix is a Timeframe.
      const timeframe = key.slice(split + 1) as Timeframe
      const opened: BarSource = new BarSource((signal) => {
        if (disposed) {
          opened.close()
          return NO_STREAM
        }
        streaming.add(opened)
        signal.addEventListener('abort', () => { streaming.delete(opened) })
        return remote.streamBars(symbol, timeframe, signal)
      }, async (before) => {
        const result = await remote.bars(symbol, timeframe, before)
        if (!result.ok) throw result.error
        return result.value
      }, report, RETRY_MS)
      source = opened
      charts.set(key, source)
      evict(key)
    }
    return source
  }
  ctx.effect(() => () => {
    disposed = true
    desk.close()
    watch.close()
    for (const source of [...charts.values(), ...streaming]) source.close()
    charts.clear()
    streaming.clear()
  }, 'client-ui-trading: sources')
  return { desk, watch, bars }
}

/**
 * Settle a Remote control call into the panel's outcome; a transport failure is a refusal too.
 * @param call - the pending Remote call.
 * @param count - reads the closing-order count from a successful value.
 * @returns the outcome.
 */
async function settle<T>(call: Promise<RemoteResult<T>>, count?: (value: T) => number): Promise<ControlOutcome> {
  let result: RemoteResult<T>
  try {
    result = await call
  } catch (error) {
    return { ok: false, message: messageOf(error) }
  }
  if (!result.ok) return { ok: false, message: result.error.message }
  return count === undefined ? { ok: true } : { ok: true, count: count(result.value) }
}

/**
 * The canonical spelling of a stored watchlist entry, so raw spellings (`btcusd`) compare with the gateway's rows.
 * @param entry - stored entry.
 * @returns its canonical ticker, or the entry itself when it does not parse.
 */
function canonicalEntry(entry: string): string {
  try {
    return parseSymbol(entry).ticker
  } catch (_unparsed) {
    return entry // The gateway shows an unparseable entry as an error row under its stored spelling.
  }
}

function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, 'en', en), 'client-ui-trading: dictionaries')
  const t = ctx.locale.bind(NS)
  const sources = createSources(ctx)
  const remote = ctx.remote.trading
  const keys = new KeysController(ctx.configForms.get<AlpacaSettings>('trading-alpaca'), ctx.remote.credentials)
  void keys.refresh()
  ctx.effect(() => () => { keys.dispose() }, 'client-ui-trading: keys')
  ctx.effect(() => ctx.remote.$on('credentials/reference-updated', (ref) => { keys.refreshRef(ref) }), 'client-ui-trading: key updates')
  const controls: PanelControls = {
    halt: () => settle(remote.halt()),
    resume: () => settle(remote.resume()),
    flatten: () => settle(remote.flatten(), count => count),
    closePosition: symbol => settle(remote.closePosition(symbol)),
    cancelOrder: orderId => settle(remote.cancelOrder(orderId)),
  }
  const gatewayForm = ctx.configForms.get<GatewaySettings>('trading-gateway')
  const writeList = async (next: string[], revision: number | undefined): Promise<string | undefined> => {
    let ok: boolean
    try {
      ok = await gatewayForm.mutate([{ op: 'set', path: ['watchlist'], value: next }], revision)
    } catch (error) {
      return messageOf(error)
    }
    return ok ? undefined : t('settings.failed')
  }
  // Edits are refused until the settings form has read the stored list: a write before that would replace it unfenced.
  const watchlist: WatchlistActions = {
    add: async (text) => {
      let ticker: string
      try {
        ticker = parseSymbol(text).ticker
      } catch (_invalid) {
        return t('chart.invalidSymbol', { symbol: text }) // The refusal is the user's feedback; nothing is written.
      }
      const snapshot = gatewayForm.getSnapshot()
      if (snapshot.status !== 'ready') return t('settings.failed')
      const list = snapshot.value?.watchlist ?? []
      return list.map(canonicalEntry).includes(ticker) ? undefined : await writeList([...list, ticker], snapshot.revision)
    },
    remove: async (symbol) => {
      const snapshot = gatewayForm.getSnapshot()
      if (snapshot.status !== 'ready') return t('settings.failed')
      const list = snapshot.value?.watchlist ?? []
      return await writeList(list.filter(entry => canonicalEntry(entry) !== symbol), snapshot.revision)
    },
  }
  // ui-layout's presenter writes the new theme's --dsw values inside the same `theme/change` emit; the panel re-renders
  // (and the chart re-reads its palette in an effect) after the emit returns.
  const theme: HostObservable<ThemeSnapshot> = {
    getSnapshot: () => ctx.theme.getTheme(),
    subscribe: listener => ctx.on('theme/change', listener),
  }
  const openTrade = (sessionId: SessionId, callId?: string): void => {
    ctx.uiWorkspace.openSession(sessionId)
    if (callId === undefined) return
    requestAnimationFrame(() => {
      const calls = document.querySelectorAll<HTMLElement>('[data-chat-call-id]')
      for (const element of calls) {
        if (element.dataset['chatCallId'] === callId) element.scrollIntoView({ block: 'center' })
      }
    })
  }
  const viewStore = createTradingViewStore()
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: TAB_ID, kind: 'trading', keepMounted: true, priority: 'extension', title: () => t('tab.title'),
    guide: [{ id: 'open', order: 5, title: () => t('guide.title'), description: () => t('guide.description') }],
  }), 'client-ui-trading: tab type')
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: TAB_ID, locale: NS, store: viewStore,
    inject: (): TradingPanelInjected => ({
      hooks: { desk: sources.desk, watch: sources.watch, theme, keys: keys.state },
      keyedHooks: { bars: chartKey => sources.bars(chartKey) },
      loadOlder: (chartKey) => { void sources.bars(chartKey).loadOlder() },
      controls, watchlist, saveKeys: (keyId, secret) => keys.save(keyId, secret), openTrade, createSurface: createChartSurface,
    }),
  }, TradingPanel))
  // Open in panel / Show on chart: the tool view's Session shows the symbol on its Trading tab.
  const toolFace = (sessionId: SessionId): ToolViewInjected => ({
    openChart: (symbol, timeframe) => {
      ctx.sidebarRight.openTabIn(sessionId, 'trading', { params: timeframe === undefined ? { symbol } : { symbol, timeframe } })
    },
  })
  // Six keyed views; get_quote and list_orders keep the generic tool card.
  ctx.slots.inject('tool.call.toolview', function* () {
    yield ctx.slots.register({ name: 'tool.call.toolview', key: 'get_bars', locale: NS, inject: toolFace }, BarsToolView)
    yield ctx.slots.register({ name: 'tool.call.toolview', key: 'place_order', locale: NS }, OrderToolView)
    yield ctx.slots.register({ name: 'tool.call.toolview', key: 'cancel_order', locale: NS }, OrderToolView)
    yield ctx.slots.register({ name: 'tool.call.toolview', key: 'get_account', locale: NS }, AccountToolView)
    yield ctx.slots.register({ name: 'tool.call.toolview', key: 'get_positions', locale: NS }, PositionsToolView)
    yield ctx.slots.register({ name: 'tool.call.toolview', key: 'annotate_chart', locale: NS, inject: toolFace }, AnnotateToolView)
  })
  // Settings → Trading, shown while the Host serves the executor's or the Alpaca venue's settings.
  const settings = new TradingSettingsController(ctx.configForms.get('trading-executor'),
    ctx.configForms.get<AlpacaSettings>('trading-alpaca'))
  ctx.effect(() => () => { settings.dispose() }, 'client-ui-trading: settings forms')
  const settingsFace = (): TradingSettingsInjected => ({
    hooks: { limits: settings.limits, alpaca: settings.alpaca, keys: keys.state, desk: sources.desk },
    limitsActions: settings.limitsActions(), alpacaActions: settings.alpacaActions(),
    saveKeys: (keyId, secret) => keys.save(keyId, secret), controls,
  })
  ctx.effect(() => ctx.configForms.whileServed(['trading-executor', 'trading-alpaca'], () => ctx.slots.inject('settings.section', () =>
    ctx.slots.register({ name: 'settings.section', id: 'trading', order: 60, label: () => t('settings.nav'), locale: NS,
      inject: settingsFace }, TradingSettings))), 'client-ui-trading: settings section')
  // Tried before ui-approval (priority 1): place_order and cancel_order approvals get the order card, every other approval
  // falls through to the generic prompt.
  ctx.slots.inject('conversation.composer', () => ctx.slots.register({
    name: 'conversation.composer', priority: 0, locale: NS, select: selectTradingApproval,
  }, TradingApproval))
}

/**
 * Mount the trading Remote and register the trading UI.
 * @param ctx - browser Context with the declared `inject` services.
 * @param contribution - the generated `trading` Remote contribution.
 * @returns the disposer that withdraws the UI and the Remote mount.
 */
export async function mountTradingUi(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const disposeRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote.trading', 'remote.credentials', ...inject], registerUi)
  try {
    await ui
  } catch (error) {
    await ui.dispose()
    await disposeRemote()
    throw error
  }
  return async () => {
    await ui.dispose()
    await disposeRemote()
  }
}
