// @vitest-environment jsdom
/** The trading UI's registration: the Remote mount, the dictionaries, the live sources, and the Trading tab, each withdrawn on dispose. */
import { Context, Service } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { BrokerOrderId, Timeframe } from '@deepseek-ai/dsh-experimental-trading'
import type { BarStreamEvent, DeskSnapshot, WatchRow } from '@deepseek-ai/dsh-experimental-trading-gateway/types'
import { RemoteError, type TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { apply as hostApply } from '../src/index.ts'
import { selectTradingApproval, TradingApproval } from '../src/client/approval/TradingApproval.tsx'
import { createSources, inject, mountTradingUi, type TradingSources } from '../src/client/mount.ts'
import { TAB_ID, type TradingPanelInjected } from '../src/client/panel/face.ts'
import { barKey } from '../src/client/sources.ts'
import { TradingSettings, type TradingSettingsInjected } from '../src/client/settings/TradingSettings.tsx'
import { AnnotateToolView } from '../src/client/toolviews/AnnotateToolView.tsx'
import { BarsToolView, type ToolViewInjected } from '../src/client/toolviews/BarsToolView.tsx'
import { OrderToolView } from '../src/client/toolviews/OrderToolView.tsx'
import { AccountToolView, PositionsToolView } from '../src/client/toolviews/TableToolViews.tsx'

const REMOTE: TypertRemoteContribution = { package: '@deepseek-ai/dsh-experimental-trading-gateway', descriptors: [] }

/** A Remote stream handle the test feeds and ends by hand. */
function stream<T>() {
  const queue: T[] = []
  let wake: (() => void) | undefined
  let ended = false
  const handle = {
    disposed: vi.fn(),
    push(item: T) { queue.push(item); wake?.() },
    end() { ended = true; wake?.() },
    dispose() { handle.disposed(); ended = true; wake?.() },
    async *[Symbol.asyncIterator](): AsyncIterator<T> {
      while (true) {
        const next = queue.shift()
        if (next !== undefined) { yield next; continue }
        if (ended) return
        await new Promise<void>((resolve) => { wake = resolve })
      }
    },
  }
  return handle
}

function remoteTrading() {
  const handles: { readonly disposed: ReturnType<typeof vi.fn> }[] = []
  const accounts: ReturnType<typeof stream<DeskSnapshot>>[] = []
  const watchlists: ReturnType<typeof stream<WatchRow[]>>[] = []
  const open = <T>(into: ReturnType<typeof stream<T>>[]) => {
    const handle = stream<T>()
    handles.push(handle)
    into.push(handle)
    return handle
  }
  return {
    handles,
    accounts,
    watchlists,
    streamAccount: vi.fn((_signal?: AbortSignal) => open(accounts)),
    streamWatchlist: vi.fn((_signal?: AbortSignal) => open(watchlists)),
    streamBars: vi.fn((_symbol: string, _timeframe: Timeframe, _signal?: AbortSignal) => open<BarStreamEvent>([])),
    bars: vi.fn(async (symbol: string, _timeframe: Timeframe, before?: number) => symbol === 'AAPL'
      ? { ok: true as const, value: { bars: [{ t: (before ?? 0) - 1, o: 1, h: 1, l: 1, c: 1, v: 1 }], complete: true } }
      : { ok: false as const, error: new RemoteError('trading/invalid', `${symbol} is not a symbol`, { reason: 'symbol' }) }),
  }
}

/** A settings form scope the test edits by hand. */
function formScope<T>(value: T) {
  const listeners = new Set<() => void>()
  let snapshot: { status: 'loading' | 'ready'; value: T; base: object; user: object; writable: boolean; revision: number } =
    { status: 'ready', value, base: {}, user: {}, writable: true, revision: 7 }
  return {
    listeners,
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    mutate: vi.fn(async (_ops: readonly unknown[], _revision?: number) => true),
    change(next: T, status: 'loading' | 'ready' = 'ready') {
      snapshot = { ...snapshot, value: next, status }
      for (const listener of listeners) listener()
    },
  }
}

function context() {
  const ctx = new Context()
  const unmount = vi.fn(async () => {})
  const remoteListeners = new Map<string, (payload: string) => void>()
  class Remote extends Service {
    constructor() { super(ctx, 'remote') }
    async $mount(contribution: TypertRemoteContribution) { expect(contribution).toBe(REMOTE); return unmount }
    $on(event: string, listener: (payload: string) => void) {
      remoteListeners.set(event, listener)
      return () => { remoteListeners.delete(event) }
    }
  }
  new Remote()
  const trading = {
    ...remoteTrading(),
    halt: vi.fn(async () => ({ ok: true as const, value: undefined })),
    resume: vi.fn(async () => ({ ok: false as const, error: new RemoteError('trading/venue', 'Alpaca is down', { code: 'unavailable' }) })),
    flatten: vi.fn(async () => ({ ok: true as const, value: 3 })),
    closePosition: vi.fn(async () => { throw new Error('connection lost') }),
    cancelOrder: vi.fn(async () => ({ ok: true as const, value: undefined })),
  }
  ctx.provide('remote.trading', trading)
  const credentials = {
    describe: vi.fn(async (refs: string[]) => ({ ok: true as const,
      value: Object.fromEntries(refs.map(ref => [ref, { configured: false, writable: true }])) })),
    set: vi.fn(async () => ({ ok: true as const, value: undefined })),
  }
  ctx.provide('remote.credentials', credentials)
  const tabDisposer = vi.fn()
  const registerTab = vi.fn((_definition: object) => tabDisposer)
  const openTabIn = vi.fn()
  ctx.provide('sidebarRight', { openTabIn })
  ctx.provide('sidebarRightTabs', { register: registerTab })
  const forms = {
    'trading-alpaca': formScope<{ apiKeyEnv?: string } | undefined>(undefined),
    'trading-gateway': formScope<{ watchlist?: string[] } | undefined>({ watchlist: ['AAPL', 'btcusd', '../x'] }),
    'trading-executor': formScope<Record<string, unknown>>({ maxOrderNotional: 1_000, driftTolerance: 0.01 }),
  }
  // The namespaces the Host serves, as the settings mirror reports them.
  let served = new Set(['trading-executor', 'trading-alpaca', 'trading-gateway'])
  const servedWatchers = new Set<() => void>()
  const configForms = {
    get: (id: keyof typeof forms) => forms[id],
    whileServed(namespaces: readonly string[], register: (served: ReadonlySet<string>) => () => void) {
      let off: (() => void) | undefined
      const sync = () => {
        const watched = namespaces.some(namespace => served.has(namespace))
        if (watched && off === undefined) off = register(served)
        else if (!watched && off !== undefined) { off(); off = undefined }
      }
      servedWatchers.add(sync)
      sync()
      return () => { servedWatchers.delete(sync); off?.(); off = undefined }
    },
    serve(namespaces: string[]) {
      served = new Set(namespaces)
      for (const sync of servedWatchers) sync()
    },
    servedWatchers,
  }
  ctx.provide('configForms', configForms)
  const theme = { active: { id: 'light' }, revision: 1 }
  ctx.provide('theme', { getTheme: () => theme })
  const openSession = vi.fn()
  ctx.provide('uiWorkspace', { openSession })
  const warn = vi.fn()
  ctx.logger.warn = warn as never
  return {
    ctx, unmount, trading, warn, credentials, remoteListeners, registerTab, tabDisposer, forms, configForms, theme, openSession, openTabIn,
  }
}

it('exposes the host marker and the browser inject list', () => {
  hostApply()
  expect(inject).toEqual(['remote', 'slots', 'locale', 'sidebarRight', 'sidebarRightTabs', 'configForms', 'theme', 'uiWorkspace'])
})

it('mounts the trading Remote, registers the dictionaries, and withdraws both on dispose', async () => {
  const { ctx, unmount } = context()
  ctx.provide('locale', new LocaleRuntime(ctx))
  await ctx.plugin(SlotRegistry)
  let dispose: (() => Promise<void>) | undefined
  await ctx.plugin({ inject: [...inject], apply: async (plugin: Context) => { dispose = await mountTradingUi(plugin, REMOTE) } })
  expect(ctx.locale.bind('trading')('tab.title')).toBe('Trading')
  await dispose?.()
  expect(unmount).toHaveBeenCalled()
  expect(ctx.locale.bind('trading')('tab.title')).not.toBe('Trading')
})

it('withdraws the Remote mount when the registration fails', async () => {
  const { ctx, unmount } = context()
  const locale = new LocaleRuntime(ctx)
  ctx.provide('locale', locale)
  await ctx.plugin(SlotRegistry)
  vi.spyOn(locale, 'register').mockImplementationOnce(() => { throw new Error('locale failed') })
  const fiber = ctx.plugin({ inject: [...inject], apply: (plugin: Context) => mountTradingUi(plugin, REMOTE) })
  await expect(fiber).rejects.toThrow('locale failed')
  expect(unmount).toHaveBeenCalled()
})

async function mountedTab() {
  const f = context()
  f.ctx.provide('locale', new LocaleRuntime(f.ctx))
  await f.ctx.plugin(SlotRegistry)
  const slots = f.ctx.get('slots') as SlotRegistry
  slots.register({ name: 'root', children: {
    'sidebar.right.pane.tab': { kind: 'keyed', scope: 'session' }, 'conversation.composer': { kind: 'chain', scope: 'session' },
    'tool.call.toolview': { kind: 'keyed', scope: 'session' }, 'settings.section': { kind: 'list', scope: 'root' },
  } } as never, () => null)
  let dispose: (() => Promise<void>) | undefined
  await f.ctx.plugin({ inject: [...inject], apply: async (plugin: Context) => { dispose = await mountTradingUi(plugin, REMOTE) } })
  const entry = () => slots.entries('sidebar.right.pane.tab').find(item => item.options.key === TAB_ID)
  const resolve = entry()?.inject
  if (resolve === undefined || dispose === undefined) throw new Error('the Trading tab did not register')
  const face: TradingPanelInjected = resolve() as never
  return { ...f, entry, face, dispose }
}

it('registers the Trading tab type and body, and withdraws both on dispose', async () => {
  const f = await mountedTab()
  expect(f.registerTab).toHaveBeenCalledWith(expect.objectContaining({ id: TAB_ID, kind: 'trading', keepMounted: true }))
  type Definition = { title: () => string; guide: { title: () => string; description: () => string }[] }
  const definition = f.registerTab.mock.calls[0]?.[0] as Definition
  expect(definition.title()).toBe('Trading')
  expect(definition.guide.map(item => [item.title(), item.description()]))
    .toEqual([['Trading desk', 'Live chart, account, and the agent\'s orders']])
  expect(f.entry()).toBeDefined()
  await f.dispose()
  expect(f.tabDisposer).toHaveBeenCalled()
  expect(f.entry()).toBeUndefined()
  expect(f.forms['trading-alpaca'].listeners.size).toBe(0)
  expect(f.remoteListeners.size).toBe(0)
})

it('registers the trading approval card ahead of the generic approval prompt and withdraws it on dispose', async () => {
  const f = await mountedTab()
  const slots = f.ctx.get('slots') as SlotRegistry
  const composer = () => slots.entries('conversation.composer').find(item => item.component === TradingApproval)
  expect(composer()?.options.priority).toBe(0)
  expect(composer()?.select).toBe(selectTradingApproval)
  expect(composer()?.locale).toBe('trading')
  await f.dispose()
  expect(composer()).toBeUndefined()
})

it('registers six keyed trading tool views that open the chart in their Session, and withdraws them on dispose', async () => {
  const f = await mountedTab()
  const slots = f.ctx.get('slots') as SlotRegistry
  const views = () => new Map(slots.entries('tool.call.toolview').map(item => [item.options.key, item]))
  expect([...views().keys()].sort()).toEqual(['annotate_chart', 'cancel_order', 'get_account', 'get_bars', 'get_positions', 'place_order'])
  expect(views().get('get_bars')?.component).toBe(BarsToolView)
  expect(views().get('place_order')?.component).toBe(OrderToolView)
  expect(views().get('cancel_order')?.component).toBe(OrderToolView)
  expect(views().get('get_account')?.component).toBe(AccountToolView)
  expect(views().get('get_positions')?.component).toBe(PositionsToolView)
  expect(views().get('annotate_chart')?.component).toBe(AnnotateToolView)
  expect([...views().values()].every(item => item.locale === 'trading')).toBe(true)
  const session = 'session-1' as SessionId
  const bars: ToolViewInjected = views().get('get_bars')?.inject?.(session as never) as never
  bars.openChart('BTC/USD', '1h')
  expect(f.openTabIn).toHaveBeenLastCalledWith(session, 'trading', { params: { symbol: 'BTC/USD', timeframe: '1h' } })
  const annotate: ToolViewInjected = views().get('annotate_chart')?.inject?.(session as never) as never
  annotate.openChart('AAPL')
  expect(f.openTabIn).toHaveBeenLastCalledWith(session, 'trading', { params: { symbol: 'AAPL' } })
  await f.dispose()
  expect(views().size).toBe(0)
})

it('serves chart sources by key and keeps a subscribed one past the cache limit', async () => {
  const f = await mountedTab()
  const kept = f.face.keyedHooks.bars(barKey('AAPL', '1h'))
  const off = kept.subscribe(() => {})
  const dropped = f.face.keyedHooks.bars(barKey('MSFT', '1h'))
  for (const symbol of ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']) f.face.keyedHooks.bars(barKey(symbol, '1h'))
  expect(f.face.keyedHooks.bars(barKey('AAPL', '1h'))).toBe(kept)
  expect(f.face.keyedHooks.bars(barKey('MSFT', '1h'))).not.toBe(dropped)
  f.face.loadOlder(barKey('AAPL', '1h'))
  expect(f.trading.bars).not.toHaveBeenCalled()
  off()
  expect(f.face.hooks.desk.getSnapshot()).toBeUndefined()
  expect(f.face.hooks.watch.getSnapshot()).toEqual([])
  await f.dispose()
})

it('maps the controls\' Remote results to outcomes', async () => {
  const f = await mountedTab()
  expect(await f.face.controls.halt()).toEqual({ ok: true })
  expect(f.trading.halt).toHaveBeenCalledTimes(1)
  expect(await f.face.controls.resume()).toEqual({ ok: false, message: 'Alpaca is down' })
  expect(await f.face.controls.flatten()).toEqual({ ok: true, count: 3 })
  expect(await f.face.controls.closePosition('AAPL')).toEqual({ ok: false, message: 'connection lost' })
  expect(f.trading.closePosition).toHaveBeenCalledWith('AAPL')
  expect(await f.face.controls.cancelOrder(brandString<BrokerOrderId>('o-1'))).toEqual({ ok: true })
  expect(f.trading.cancelOrder).toHaveBeenCalledWith('o-1')
  await f.dispose()
})

it('edits the watchlist setting by canonical symbol and reports refusals', async () => {
  const f = await mountedTab()
  const gateway = f.forms['trading-gateway']
  expect(await f.face.watchlist.add('nope/')).toBe('nope/ is not a symbol')
  expect(await f.face.watchlist.add('BTC/USD')).toBeUndefined()
  expect(gateway.mutate).not.toHaveBeenCalled()
  expect(await f.face.watchlist.add('eth/usd')).toBeUndefined()
  expect(gateway.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['watchlist'], value: ['AAPL', 'btcusd', '../x', 'ETH/USD'] }], 7)
  expect(await f.face.watchlist.remove('BTC/USD')).toBeUndefined()
  expect(gateway.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['watchlist'], value: ['AAPL', '../x'] }], 7)
  gateway.mutate.mockResolvedValueOnce(false)
  expect(await f.face.watchlist.remove('../x')).toBe('Some values were not saved')
  gateway.mutate.mockRejectedValueOnce(new Error('settings offline'))
  expect(await f.face.watchlist.remove('AAPL')).toBe('settings offline')
  gateway.change(undefined)
  expect(await f.face.watchlist.add('btcusd')).toBeUndefined()
  expect(gateway.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['watchlist'], value: ['BTC/USD'] }], 7)
  gateway.change({})
  expect(await f.face.watchlist.remove('AAPL')).toBeUndefined()
  expect(gateway.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['watchlist'], value: [] }], 7)
  const writes = gateway.mutate.mock.calls.length
  gateway.change(undefined, 'loading')
  expect(await f.face.watchlist.add('NVDA')).toBe('Some values were not saved')
  expect(await f.face.watchlist.remove('AAPL')).toBe('Some values were not saved')
  expect(gateway.mutate).toHaveBeenCalledTimes(writes)
  await f.dispose()
})

it('opens the proposing Session and scrolls to its call', async () => {
  const f = await mountedTab()
  const other = document.createElement('div')
  other.dataset['chatCallId'] = 'c-2'
  const target = document.createElement('div')
  target.dataset['chatCallId'] = 'c-1'
  const otherScrolled = vi.fn()
  const targetScrolled = vi.fn()
  other.scrollIntoView = otherScrolled
  target.scrollIntoView = targetScrolled
  document.body.append(other, target)
  f.face.openTrade('s2' as SessionId, 'c-1')
  expect(f.openSession).toHaveBeenCalledWith('s2')
  await vi.waitFor(() => { expect(targetScrolled).toHaveBeenCalledWith({ block: 'center' }) })
  expect(otherScrolled).not.toHaveBeenCalled()
  f.face.openTrade('s3' as SessionId)
  expect(f.openSession).toHaveBeenLastCalledWith('s3')
  other.remove()
  target.remove()
  await f.dispose()
})

it('follows the theme and the Alpaca keys', async () => {
  const f = await mountedTab()
  expect(f.face.hooks.theme.getSnapshot()).toBe(f.theme)
  const changed = vi.fn()
  const off = f.face.hooks.theme.subscribe(changed)
  f.ctx.emit('theme/change', f.theme as never)
  expect(changed).toHaveBeenCalledTimes(1)
  off()
  await vi.waitFor(() => { expect(f.credentials.describe).toHaveBeenCalledWith(['ALPACA_API_KEY', 'ALPACA_SECRET_KEY']) })
  expect(f.face.hooks.keys.getSnapshot().refs).toEqual({ keyId: 'ALPACA_API_KEY', secret: 'ALPACA_SECRET_KEY' })
  const reads = f.credentials.describe.mock.calls.length
  f.remoteListeners.get('credentials/reference-updated')?.('ALPACA_SECRET_KEY')
  await vi.waitFor(() => { expect(f.credentials.describe.mock.calls.length).toBe(reads + 1) })
  await f.face.saveKeys('PK1', 's1')
  expect(f.credentials.set.mock.calls).toEqual([['ALPACA_API_KEY', 'PK1'], ['ALPACA_SECRET_KEY', 's1']])
  expect(f.face.createSurface).toBeTypeOf('function')
  await f.dispose()
})

it('registers Settings → Trading while the Host serves the trading settings, and withdraws it on dispose', async () => {
  const f = await mountedTab()
  const slots = f.ctx.get('slots') as SlotRegistry
  const section = () => slots.entries('settings.section').find(item => item.component === TradingSettings)
  const entry = section()
  expect(entry?.options).toMatchObject({ id: 'trading', order: 60 })
  expect((entry?.options as { label: () => string } | undefined)?.label()).toBe('Trading')
  expect(entry?.locale).toBe('trading')
  const face: TradingSettingsInjected = entry?.inject?.() as never
  expect(face.hooks.keys.getSnapshot().refs).toEqual({ keyId: 'ALPACA_API_KEY', secret: 'ALPACA_SECRET_KEY' })
  expect(face.hooks.desk.getSnapshot()).toBeUndefined()
  expect(face.hooks.alpaca.getSnapshot()).toMatchObject({ available: true, feed: { text: '' } })
  expect(face.hooks.limits.getSnapshot().fields.driftTolerance.text).toBe('1')
  face.limitsActions.edit('maxOrderNotional', '500')
  face.limitsActions.save()
  const executor = f.forms['trading-executor']
  await vi.waitFor(() => { expect(executor.mutate).toHaveBeenCalledWith([{ op: 'set', path: ['maxOrderNotional'], value: 500 }], 7) })
  face.alpacaActions.edit('feed', 'sip')
  face.alpacaActions.save()
  await vi.waitFor(() => {
    expect(f.forms['trading-alpaca'].mutate).toHaveBeenCalledWith([{ op: 'set', path: ['feed'], value: 'sip' }], 7)
  })
  await face.saveKeys('PK2', 's2')
  expect(f.credentials.set.mock.calls).toEqual([['ALPACA_API_KEY', 'PK2'], ['ALPACA_SECRET_KEY', 's2']])
  expect(await face.controls.flatten()).toEqual({ ok: true, count: 3 })
  f.configForms.serve(['trading-gateway'])
  expect(section()).toBeUndefined()
  f.configForms.serve(['trading-executor'])
  expect(section()).toBeDefined()
  await f.dispose()
  expect(section()).toBeUndefined()
  expect(f.configForms.servedWatchers.size).toBe(0)
  expect(executor.listeners.size).toBe(0)
})

async function sourcesFixture() {
  const f = context()
  let sources: TradingSources | undefined
  const fiber = f.ctx.plugin({ inject: ['remote'], apply: (plugin: Context) => { sources = createSources(plugin) } })
  await fiber
  if (sources === undefined) throw new Error('no sources')
  return { ...f, fiber, sources }
}

it('streams the desk and watchlist, shares one source per chart, and closes every stream on dispose', async () => {
  const f = await sourcesFixture()
  expect(f.sources.desk.getSnapshot()).toBeUndefined()
  expect(f.sources.watch.getSnapshot()).toEqual([])
  f.sources.desk.subscribe(() => {})
  f.sources.watch.subscribe(() => {})
  const chart = f.sources.bars(barKey('BTC/USD', '4h'))
  expect(f.sources.bars(barKey('BTC/USD', '4h'))).toBe(chart)
  chart.subscribe(() => {})
  expect(f.trading.streamAccount).toHaveBeenCalledTimes(1)
  expect(f.trading.streamWatchlist).toHaveBeenCalledTimes(1)
  expect(f.trading.streamBars).toHaveBeenCalledWith('BTC/USD', '4h', expect.any(AbortSignal))
  const loading: DeskSnapshot = {
    mode: 'paper', status: 'ready', statusReason: '', feed: 'iex', usage: { equity: 0, equityLimit: 30, crypto: 0 }, positions: [],
    orders: [], trades: [], actions: [], assets: {}, closed: [], at: 1,
  }
  f.trading.accounts[0]?.push(loading)
  f.trading.watchlists[0]?.push([{ symbol: 'AAPL', stale: false }])
  await vi.waitFor(() => {
    expect(f.sources.desk.getSnapshot()).toBe(loading)
    expect(f.sources.watch.getSnapshot()).toEqual([{ symbol: 'AAPL', stale: false }])
  })
  await f.fiber.dispose()
  expect(f.trading.handles).toHaveLength(3)
  for (const handle of f.trading.handles) expect(handle.disposed).toHaveBeenCalledTimes(1)
})

it('marks the desk disconnected when its stream ends, reopens it after 2 s, and clears the mark with the next snapshot', async () => {
  const f = await sourcesFixture()
  vi.useFakeTimers()
  try {
    f.sources.desk.subscribe(() => {})
    const first: DeskSnapshot = {
      mode: 'paper', status: 'ready', statusReason: '', feed: 'iex', usage: { equity: 0, equityLimit: 30, crypto: 0 }, positions: [],
      orders: [], trades: [], actions: [], assets: {}, closed: [], at: 1,
    }
    f.trading.accounts[0]?.push(first)
    await vi.advanceTimersByTimeAsync(0)
    expect(f.sources.desk.getSnapshot()).toBe(first)
    f.trading.accounts[0]?.end()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.sources.desk.getSnapshot()).toEqual({ ...first, disconnected: true })
    await vi.advanceTimersByTimeAsync(1_999)
    expect(f.trading.streamAccount).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(f.trading.streamAccount).toHaveBeenCalledTimes(2)
    expect(f.sources.desk.getSnapshot()).toEqual({ ...first, disconnected: true })
    const next = { ...first, at: 2 }
    f.trading.accounts[1]?.push(next)
    await vi.advanceTimersByTimeAsync(0)
    expect(f.sources.desk.getSnapshot()).toBe(next)
  } finally {
    vi.useRealTimers()
  }
  await f.fiber.dispose()
})

it('pages older bars through the Remote and logs a refused page', async () => {
  const f = await sourcesFixture()
  const apple = f.sources.bars(barKey('AAPL', '1D'))
  apple.update(state => ({ ...state, loaded: true, bars: [{ t: 100, o: 2, h: 2, l: 2, c: 2, v: 2 }] }))
  await apple.loadOlder()
  expect(f.trading.bars).toHaveBeenCalledWith('AAPL', '1D', 100)
  expect(apple.getSnapshot()).toMatchObject({ complete: true, prepended: 1 })
  const bogus = f.sources.bars(barKey('NOPE', '1m'))
  bogus.update(state => ({ ...state, bars: [{ t: 5, o: 1, h: 1, l: 1, c: 1, v: 1 }] }))
  await bogus.loadOlder()
  expect(f.warn).toHaveBeenCalledWith('client-ui-trading: NOPE is not a symbol')
  await f.fiber.dispose()
})

it('closes the oldest unsubscribed chart sources beyond eight and keeps subscribed ones', async () => {
  const f = await sourcesFixture()
  const keys = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'].map(symbol => barKey(symbol, '1h'))
  const first = f.sources.bars(keys[0] ?? '')
  first.subscribe(() => {})
  const second = f.sources.bars(keys[1] ?? '')
  for (const key of keys.slice(2)) f.sources.bars(key)
  expect(f.sources.bars(keys[0] ?? '')).toBe(first)
  expect(f.sources.bars(keys[1] ?? '')).not.toBe(second)
  await f.fiber.dispose()
})

it('opens and later closes a stream for a source evicted before its first subscriber', async () => {
  const f = await sourcesFixture()
  const keys = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'].map(symbol => barKey(symbol, '5m'))
  const handedOut = f.sources.bars(keys[0] ?? '')
  for (const key of keys.slice(1)) f.sources.bars(key)
  expect(f.sources.bars(keys[0] ?? '')).not.toBe(handedOut)
  handedOut.subscribe(() => {})
  expect(f.trading.streamBars).toHaveBeenCalledWith('A', '5m', expect.any(AbortSignal))
  expect(f.trading.handles).toHaveLength(1)
  await f.fiber.dispose()
  expect(f.trading.handles[0]?.disposed).toHaveBeenCalledTimes(1)
})

it('opens no Remote stream for an evicted source subscribed after disposal', async () => {
  const f = await sourcesFixture()
  const keys = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'].map(symbol => barKey(symbol, '4h'))
  const evicted = f.sources.bars(keys[0] ?? '')
  for (const key of keys.slice(1)) f.sources.bars(key)
  await f.fiber.dispose()
  evicted.subscribe(() => {})
  expect(f.trading.streamBars).not.toHaveBeenCalled()
  expect(evicted.idle()).toBe(true)
})

it('forgets an unsubscribed chart stream and keeps every chart source while all are subscribed', async () => {
  const f = await sourcesFixture()
  const off = f.sources.bars(barKey('Z', '1W')).subscribe(() => {})
  off()
  expect(f.trading.handles[0]?.disposed).toHaveBeenCalledTimes(1)
  await f.fiber.dispose()
  expect(f.trading.handles[0]?.disposed).toHaveBeenCalledTimes(1)
})

it('keeps every chart source while all are subscribed', async () => {
  const f = await sourcesFixture()
  const keys = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'].map(symbol => barKey(symbol, '15m'))
  const opened = keys.map((key) => { const source = f.sources.bars(key); source.subscribe(() => {}); return source })
  keys.forEach((key, index) => { expect(f.sources.bars(key)).toBe(opened[index]) })
  await f.fiber.dispose()
  expect(f.trading.streamBars).toHaveBeenCalledTimes(9)
})
