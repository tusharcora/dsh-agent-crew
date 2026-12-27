/**
 * Real-composition and HMR guard: the storage stack, sessions, agents, the system prompt, tools, approval, the Typert
 * registry, an in-memory venue, the executor, and the gateway boot from a test-only cordis.yml through the Loader +
 * Include path. The desk streams the journal and the watchlist; a live watchlist change reaches an open stream without
 * reloading the gateway; disabling the gateway's entry removes the service and its market subscriptions.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader, { type ModuleLoaderV2 } from '@deepseek-ai/cordis-plugin-loader'
import * as AgentModule from '@deepseek-ai/dsh-agent'
import * as ToolTrading from '@deepseek-ai/dsh-experimental-tool-trading'
import * as SessionModule from '@deepseek-ai/dsh-session'
import * as SessionProjectionModule from '@deepseek-ai/dsh-session-projection'
import * as Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import * as SystemPromptModule from '@deepseek-ai/dsh-system-prompt'
import * as ToolsModule from '@deepseek-ai/dsh-tools'
import * as TypertRegistryModule from '@deepseek-ai/dsh-typert-registry'
import * as ApprovalModule from '@deepseek-ai/dsh-user-approval'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as FakeVenueModule from '../../tool-trading/tests/fake-venue.ts'
import { FakeVenue } from '../../tool-trading/tests/fake-venue.ts'
import * as Gateway from '../src/index.ts'
import type { WatchRow } from '../src/types.ts'

const GATEWAY = '@deepseek-ai/dsh-experimental-trading-gateway'

let root: string
let contexts: Context[]

const modules = new Map<string, unknown>([
  ['@deepseek-ai/dsh-storage', Storage],
  ['@deepseek-ai/dsh-storage-json', StorageJson],
  ['@deepseek-ai/dsh-storage-domain', StorageDomain],
  ['@deepseek-ai/dsh-session', SessionModule],
  ['@deepseek-ai/dsh-session-projection', SessionProjectionModule],
  ['@deepseek-ai/dsh-agent', AgentModule],
  ['@deepseek-ai/dsh-system-prompt', SystemPromptModule],
  ['@deepseek-ai/dsh-tools', ToolsModule],
  ['@deepseek-ai/dsh-user-approval', ApprovalModule],
  ['@deepseek-ai/dsh-typert-registry', TypertRegistryModule],
  ['fake-trading-venue', FakeVenueModule],
  ['@deepseek-ai/dsh-experimental-tool-trading', ToolTrading],
  [GATEWAY, Gateway],
])

async function boot(): Promise<Context> {
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    "- name: '@deepseek-ai/dsh-storage'",
    "- name: '@deepseek-ai/dsh-storage-json'",
    '  config:',
    `    root: ${JSON.stringify(join(root, 'storages'))}`,
    "- name: '@deepseek-ai/dsh-storage-domain'",
    '  config:',
    '    backend: json',
    "- name: '@deepseek-ai/dsh-session'",
    "- name: '@deepseek-ai/dsh-session-projection'",
    "- name: '@deepseek-ai/dsh-agent'",
    "- name: '@deepseek-ai/dsh-system-prompt'",
    "- name: '@deepseek-ai/dsh-tools'",
    "- name: '@deepseek-ai/dsh-user-approval'",
    "- name: '@deepseek-ai/dsh-typert-registry'",
    '- name: fake-trading-venue',
    "- name: '@deepseek-ai/dsh-experimental-tool-trading'",
    '  config:',
    '    reconcileMs: 3600000',
    `- name: '${GATEWAY}'`,
    '  config:',
    "    watchlist: ['BTC/USD']",
    '',
  ].join('\n'))
  const ctx = new Context()
  contexts.push(ctx)
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const internal: ModuleLoaderV2 = {
    version: 'v2',
    loadCache: new Map(),
    import: (specifier: string) => {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return Promise.resolve(modules.get(specifier))
    },
    register(): never { throw new Error('unexpected module hook registration') },
    getOrCreateModuleJob(): never { throw new Error('unexpected module job creation') },
    resolveSync(): never { throw new Error('unexpected synchronous module resolution') },
    load(): never { throw new Error('unexpected module load') },
  }
  ctx.loader.internal = internal
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  return ctx
}

const venueOf = (ctx: Context): FakeVenue => {
  const venue = ctx.get('tradingVenue')
  if (!(venue instanceof FakeVenue)) throw new Error('fake venue missing')
  return venue
}

/**
 * Find a Loader entry by plugin name.
 * @param ctx - booted context.
 * @param name - plugin name in cordis.yml.
 * @returns the qualified id the Loader addresses the entry by (it sits inside the include's tree) and its config.
 */
function entryOf(ctx: Context, name: string): { readonly id: string; readonly config: Record<string, unknown> } {
  const entry = [...ctx.loader.entries()].find(candidate => candidate.options.name === name)
  if (entry === undefined) throw new Error(`${name} entry missing`)
  return { id: entry.id, config: entry.options.config as Record<string, unknown> }
}

/**
 * Pull the next watchlist value.
 * @param watch - the watchlist stream.
 * @returns the rows.
 */
async function rowsOf(watch: AsyncIterator<WatchRow[]>): Promise<WatchRow[]> {
  const next = await watch.next()
  if (next.done === true) throw new Error('the watchlist stream ended')
  return next.value
}

/**
 * Pull a stream until it ends.
 * @param stream - the open stream.
 * @returns true once it ended; never settles while the stream stays open.
 */
async function endOf(stream: AsyncIterator<unknown>): Promise<boolean> {
  while ((await stream.next()).done !== true) { /* a value read before the dispose */ }
  return true
}

const gatewayOf = (ctx: Context) => vi.waitFor(() => {
  const value = ctx.get('tradingGateway')
  if (value === undefined) throw new Error('gateway missing')
  return value
})

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-trading-gateway-composition-'))
  await mkdir(join(root, 'storages'))
  contexts = []
})

afterEach(async () => {
  for (const ctx of contexts) await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

describe('trading-gateway real composition', () => {
  it('serves the desk with the journal, the watchlist, and bars from the composed venue and executor', async () => {
    const ctx = await boot()
    const gateway = await gatewayOf(ctx)
    const controller = new AbortController()
    const desk = gateway.streamAccount(controller.signal)[Symbol.asyncIterator]()
    await vi.waitFor(async () => { expect((await desk.next()).value).toMatchObject({ status: 'ready', mode: 'paper', trades: [] }) })
    const watch = gateway.streamWatchlist(controller.signal)[Symbol.asyncIterator]()
    expect(await rowsOf(watch)).toEqual([expect.objectContaining({ symbol: 'BTC/USD', assetClass: 'crypto' })])
    expect(await gateway.bars('BTC/USD', '1h')).toEqual({ bars: [], complete: true })
    controller.abort()
  })

  it('re-reads the watchlist when its live setting changes, without reloading the gateway', async () => {
    const ctx = await boot()
    const venue = venueOf(ctx)
    const gateway = await gatewayOf(ctx)
    const controller = new AbortController()
    const watch = gateway.streamWatchlist(controller.signal)[Symbol.asyncIterator]()
    await watch.next()
    const entry = entryOf(ctx, GATEWAY)
    await ctx.loader.update(entry.id, { config: { ...entry.config, watchlist: ['BTC/USD', 'ETH/USD'] } })
    // The stream opened before the update carries the new list: a reload would have closed its feed.
    await vi.waitFor(async () => { expect((await rowsOf(watch)).map(row => row.symbol)).toEqual(['BTC/USD', 'ETH/USD']) })
    expect(venue.marketListenerCount).toBe(2)
    controller.abort()
  })

  it('removes the service, its listeners, and its market subscriptions when the gateway entry is disabled', async () => {
    const ctx = await boot()
    const venue = venueOf(ctx)
    const gateway = await gatewayOf(ctx)
    // The executor's order-update listener is the baseline the desk stream adds to.
    const baseline = venue.listenerCount
    const controller = new AbortController()
    const watch = gateway.streamWatchlist(controller.signal)[Symbol.asyncIterator]()
    await watch.next()
    const desk = gateway.streamAccount(controller.signal)[Symbol.asyncIterator]()
    await desk.next()
    expect(venue.marketListenerCount).toBe(1)
    expect(venue.listenerCount).toBe(baseline + 1)
    await ctx.loader.update(entryOf(ctx, GATEWAY).id, { disabled: true })
    expect(ctx.get('tradingGateway')).toBeUndefined()
    expect(venue.marketListenerCount).toBe(0)
    expect(venue.listenerCount).toBe(baseline)
    controller.abort()
  })

  it('ends every open stream when the gateway entry is disabled, though the client never aborts', async () => {
    const ctx = await boot()
    const gateway = await gatewayOf(ctx)
    const controller = new AbortController()
    const watch = gateway.streamWatchlist(controller.signal)[Symbol.asyncIterator]()
    await watch.next()
    const desk = gateway.streamAccount(controller.signal)[Symbol.asyncIterator]()
    await desk.next()
    const bars = gateway.streamBars('BTC/USD', '1m', controller.signal)[Symbol.asyncIterator]()
    await bars.next()
    // Values read before the dispose may still arrive; every stream then ends.
    const ends = [watch, desk, bars].map(endOf)
    await ctx.loader.update(entryOf(ctx, GATEWAY).id, { disabled: true })
    expect(await Promise.all(ends)).toEqual([true, true, true])
    expect(controller.signal.aborted).toBe(false)
  })
})
