import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { BrokerOrderId, ClientOrderId, ProposalId } from '@deepseek-ai/dsh-experimental-trading'
import { SessionId } from '@deepseek-ai/dsh-session'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import { afterEach, describe, expect, it } from 'vitest'
import { tradingJournalSpec } from '../src/journal.ts'
import type { JournalEntry } from '../src/types.ts'
import { bootDesk, type Desk } from './harness.ts'

/** The journal domain as written before the `actions` table existed: same name and version, `entries` only. */
const entriesOnlySpec = defineDomain({
  name: 'trading_journal',
  version: 1,
  tables: { entries: domainTable<ProposalId, JournalEntry>(tradingJournalSpec.tables.entries.valueSchema) },
})

/**
 * Write one filled order into an entries-only journal under a storage folder, then close it.
 * @param root - storage folder.
 * @param entry - the entry.
 */
async function seedEntriesOnly(root: string, entry: JournalEntry): Promise<void> {
  const ctx = new Context()
  try {
    await ctx.plugin(Storage)
    await ctx.plugin(StorageJson, { root })
    await ctx.plugin(StorageDomain, { backend: 'json' })
    const domain = await ctx.storageDomain.open(entriesOnlySpec)
    await domain.table('entries').put(entry.proposalId, entry)
    await domain.close()
  } finally {
    await ctx.fiber.dispose()
  }
}

let desk: Desk
const roots: string[] = []
afterEach(async () => {
  await desk.close()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

describe('user actions in the journal', () => {
  it('records user actions with source user, apart from proposals, the daily count, and fill notices', async () => {
    desk = await bootDesk()
    const close = await desk.executor.recordUserAction({ kind: 'close', ticker: 'BTC/USD',
      orderId: brandString<BrokerOrderId>('close-1'), outcome: 'done' })
    expect(close).toMatchObject({ source: 'user', kind: 'close', ticker: 'BTC/USD', outcome: 'done' })
    await desk.executor.recordUserAction({ kind: 'halt', outcome: 'failed', note: 'no keys' })
    expect((await desk.executor.userActions()).map(entry => [entry.kind, entry.outcome])).toEqual([['close', 'done'], ['halt', 'failed']])
    expect(await desk.executor.journal()).toEqual([])
    expect((await desk.executor.orders()).today).toEqual([])
    // A fill of the user's closing order is not a desk order: no journal change, no trading/fill event, no notice.
    desk.venue.emit({ kind: 'update', update: { event: 'fill', t: 1, fillPrice: 62_000, fillQty: 0.01, order: {
      id: brandString<BrokerOrderId>('close-1'), clientOrderId: brandString<ClientOrderId>('alpaca-generated'),
      symbol: { assetClass: 'crypto', ticker: 'BTC/USD' }, side: 'sell', type: 'market', timeInForce: 'gtc', qty: 0.01,
      filledQty: 0.01, filledAvgPrice: 62_000, status: 'filled' } } })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(desk.events('trading/fill')).toEqual([])
    expect(desk.injected).toEqual([])
  })

  it('reopens a journal written before the actions table existed, and keeps actions across a reboot', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-user-actions-'))
    roots.push(root)
    const earlier: JournalEntry = {
      proposalId: brandString<ProposalId>('p-earlier'), sessionId: SessionId('trading-session'), source: 'dsh-agent',
      kind: 'order', ticker: 'AAPL', side: 'buy', qty: 1, rationale: 'r', status: 'filled', filledQty: 1, day: '2026-10-05',
      createdAt: 1, updatedAt: 1,
    }
    await seedEntriesOnly(root, earlier)
    desk = await bootDesk({ root })
    expect(await desk.executor.journal('2026-10-05')).toEqual([earlier])
    expect(await desk.executor.userActions()).toEqual([])
    const resume = await desk.executor.recordUserAction({ kind: 'resume', outcome: 'done' })
    const cancel = await desk.executor.recordUserAction({ kind: 'cancel', orderId: brandString<BrokerOrderId>('o-1'), outcome: 'done' })
    await desk.close()
    desk = await bootDesk({ root })
    expect(await desk.executor.userActions()).toEqual([resume, cancel])
  })
})
