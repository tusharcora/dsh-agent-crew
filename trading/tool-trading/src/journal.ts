/**
 * The trading journal: one durable entry per proposal and per bracket exit leg in the storage service (domain
 * `trading_journal`, table `entries`), from proposal to final order state. It maps broker client order ids back to the
 * proposing session, survives restarts, and backs `list_orders` and the daily order count. Table `actions` holds the
 * user's own controls (source `user`), apart from proposals: never counted and never mapped to a session.
 *
 * @module @deepseek-ai/dsh-experimental-tool-trading/journal
 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { BrokerOrderId, ClientOrderId, ProposalId } from '@deepseek-ai/dsh-experimental-trading'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { type Domain, defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { type ZodType, z as zod } from 'zod'
import type { JournalEntry, JournalStatus, UserActionEntry, UserActionId, UserActionKind } from './types.ts'

const STATUSES = [
  'proposed', 'denied', 'rejected', 'submitted', 'partially_filled', 'filled', 'canceled', 'expired', 'failed', 'unknown',
] as const satisfies readonly JournalStatus[]

// Branded ids are plain strings on disk; the transforms restore the brands the executor wrote.
const entrySchema: ZodType<JournalEntry> = zod.object({
  proposalId: zod.string().transform(value => brandString<ProposalId>(value)),
  sessionId: zod.string().transform(value => brandString<SessionId>(value)),
  callId: zod.string().transform(value => brandString<ToolCallId>(value)).exactOptional(),
  source: zod.enum(['dsh-agent', 'claude-code-mcp']),
  kind: zod.enum(['order', 'cancel']),
  ticker: zod.string(),
  side: zod.enum(['buy', 'sell']),
  qty: zod.number().exactOptional(),
  notional: zod.number().exactOptional(),
  rationale: zod.string(),
  clientOrderId: zod.string().transform(value => brandString<ClientOrderId>(value)).exactOptional(),
  orderId: zod.string().transform(value => brandString<BrokerOrderId>(value)).exactOptional(),
  status: zod.enum(STATUSES),
  filledQty: zod.number(),
  filledAvgPrice: zod.number().exactOptional(),
  day: zod.string(),
  createdAt: zod.number(),
  updatedAt: zod.number(),
  note: zod.string().exactOptional(),
  parentProposalId: zod.string().transform(value => brandString<ProposalId>(value)).exactOptional(),
  leg: zod.enum(['take_profit', 'stop_loss']).exactOptional(),
}).strict()

const ACTION_KINDS = [
  'halt', 'resume', 'close', 'flatten', 'cancel', 'stop-add', 'order-move',
] as const satisfies readonly UserActionKind[]

const trailSchema = zod.object({ kind: zod.enum(['percent', 'price']), value: zod.number() }).strict()

const actionSchema: ZodType<UserActionEntry> = zod.object({
  id: zod.string().transform(value => brandString<UserActionId>(value)),
  source: zod.literal('user'),
  kind: zod.enum(ACTION_KINDS),
  ticker: zod.string().exactOptional(),
  orderId: zod.string().transform(value => brandString<BrokerOrderId>(value)).exactOptional(),
  orders: zod.number().exactOptional(),
  outcome: zod.enum(['done', 'failed']),
  note: zod.string().exactOptional(),
  day: zod.string(),
  at: zod.number(),
  protect: zod.object({
    target: zod.enum(['stop', 'trail', 'take-profit']), qty: zod.number().exactOptional(), from: zod.number().exactOptional(),
    to: zod.number().exactOptional(), trail: trailSchema.exactOptional(), converted: zod.boolean().exactOptional(),
    briefGap: zod.boolean().exactOptional(), notice: zod.enum(['stop-gone', 'take-profit-gone']).exactOptional(),
  }).strict().exactOptional(),
}).strict()

/**
 * Storage domain holding the trading journal. A journal written before table `actions` existed opens unchanged: a table
 * with no stored records loads empty, so adding it keeps `version: 1`.
 */
export const tradingJournalSpec = defineDomain({
  name: 'trading_journal',
  version: 1,
  tables: {
    entries: domainTable<ProposalId, JournalEntry>(entrySchema),
    actions: domainTable<UserActionId, UserActionEntry>(actionSchema),
  },
})

/** Fields a lifecycle update may change. */
export interface JournalPatch {
  readonly status?: JournalStatus
  readonly orderId?: BrokerOrderId
  /** The successor's key after a replace; the predecessor's key keeps resolving to the same entry. */
  readonly clientOrderId?: ClientOrderId
  readonly filledQty?: number
  readonly filledAvgPrice?: number
  /** New note; `null` removes the entry's note. */
  readonly note?: string | null
}

/** A journaled order whose broker state is not final yet. */
export type InFlightEntry = JournalEntry & { readonly clientOrderId: ClientOrderId }

const IN_FLIGHT: ReadonlySet<JournalStatus> = new Set(['submitted', 'partially_filled', 'unknown'])
const COUNTED: ReadonlySet<JournalStatus> = new Set(['submitted', 'partially_filled', 'filled', 'canceled', 'expired', 'unknown'])

/** Reads and writes over the open journal domain. Reads are synchronous; writes resolve once durable. */
export class Journal {
  private readonly byClientOrder = new Map<ClientOrderId, ProposalId>()

  /** @param domain - the open `trading_journal` domain; the caller closes it. */
  constructor(private readonly domain: Domain<typeof tradingJournalSpec>) {
    for (const [, entry] of domain.table('entries').entries()) this.index(entry)
  }

  /**
   * Read one journal entry.
   * @param id - proposal id.
   * @returns the entry.
   */
  get(id: ProposalId): JournalEntry | undefined {
    return this.domain.table('entries').get(id)
  }

  /**
   * Find the entry of the order sent with a client order id.
   * @param id - client order id sent to the broker.
   * @returns the entry of the proposal that sent it.
   */
  byClientOrderId(id: ClientOrderId): JournalEntry | undefined {
    const proposalId = this.byClientOrder.get(id)
    return proposalId === undefined ? undefined : this.get(proposalId)
  }

  /**
   * Find the order entry that currently carries a broker order id. Cancel proposals, which name the order they target,
   * are never returned.
   * @param id - broker order id.
   * @returns the order entry, or undefined when no order entry names it.
   */
  byOrderId(id: BrokerOrderId): JournalEntry | undefined {
    for (const [, entry] of this.domain.table('entries').entries()) if (entry.kind === 'order' && entry.orderId === id) return entry
    return undefined
  }

  /**
   * Write a new entry.
   * @param entry - the entry.
   * @returns when the write is durable.
   */
  async put(entry: JournalEntry): Promise<void> {
    await this.domain.table('entries').put(entry.proposalId, entry)
    this.index(entry)
  }

  /**
   * Change an entry's lifecycle fields.
   * @param id - proposal id.
   * @param patch - fields to change; a `null` note removes the note.
   * @param now - update time, UTC epoch milliseconds.
   * @returns the updated entry once durable. A new client order id is indexed beside the old one, which keeps resolving to
   * this entry (a late view of a replaced order folds into it).
   */
  async update(id: ProposalId, patch: JournalPatch, now: number): Promise<JournalEntry> {
    const { note, ...fields } = patch
    const next = await this.domain.table('entries').update(id, ({ note: kept, ...current }) => {
      const noteNext = note === null ? undefined : note ?? kept
      return { ...current, ...fields, ...noteNext === undefined ? {} : { note: noteNext }, updatedAt: now }
    })
    this.index(next)
    return next
  }

  /**
   * List the orders reconciliation re-reads.
   * @returns order entries the broker may still be working: submitted, partially filled, or of unknown outcome.
   */
  inFlight(): InFlightEntry[] {
    return [...this.domain.table('entries').entries()].flatMap(([, entry]) =>
      entry.kind === 'order' && entry.clientOrderId !== undefined && IN_FLIGHT.has(entry.status)
        ? [{ ...entry, clientOrderId: entry.clientOrderId }]
        : [])
  }

  /**
   * List one trading day's entries.
   * @param day - trading day, `YYYY-MM-DD`.
   * @returns that day's entries, oldest first.
   */
  on(day: string): JournalEntry[] {
    return [...this.domain.table('entries').entries()].map(([, entry]) => entry)
      .filter(entry => entry.day === day)
      .sort((left, right) => left.createdAt - right.createdAt)
  }

  /**
   * Count the desk orders that reached the broker on one trading day; bracket exit legs are not counted.
   * @param day - trading day, `YYYY-MM-DD`.
   * @returns how many desk orders reached the broker that day.
   */
  submittedOn(day: string): number {
    return this.on(day).filter(entry => entry.kind === 'order' && entry.parentProposalId === undefined && COUNTED.has(entry.status))
      .length
  }

  /**
   * Write one user action.
   * @param entry - the action.
   * @returns when the write is durable.
   */
  async putAction(entry: UserActionEntry): Promise<void> {
    await this.domain.table('actions').put(entry.id, entry)
  }

  /**
   * List one trading day's user actions.
   * @param day - trading day, `YYYY-MM-DD`.
   * @returns that day's actions, oldest first.
   */
  actionsOn(day: string): UserActionEntry[] {
    return [...this.domain.table('actions').entries()].map(([, entry]) => entry)
      .filter(entry => entry.day === day)
      .sort((left, right) => left.at - right.at)
  }

  private index(entry: JournalEntry): void {
    if (entry.clientOrderId !== undefined) this.byClientOrder.set(entry.clientOrderId, entry.proposalId)
  }
}
