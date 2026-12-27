/**
 * Proposal ids, client order ids (of proposals, replacements, and user actions), user action ids, and the trading day.
 *
 * @module @deepseek-ai/dsh-experimental-tool-trading/ids
 */
import { createHash, randomUUID } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import { canonicalChange, type ClientOrderId, type ProposalId, type ReplaceChange } from '@deepseek-ai/dsh-experimental-trading'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { UserActionId } from './types.ts'

const NEW_YORK_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' })

/**
 * Mint a fresh proposal id at the first step of a proposal.
 * @returns `p-<uuid>`.
 */
export function mintProposalId(): ProposalId {
  return brandString<ProposalId>(`p-${randomUUID()}`)
}

/**
 * Mint the id of one recorded user action.
 * @returns `u-<uuid>`.
 */
export function mintUserActionId(): UserActionId {
  return brandString<UserActionId>(`u-${randomUUID()}`)
}

/**
 * The broker idempotency key for one proposal. Provider call ids repeat across sessions and MCP calls have none, so the
 * key hashes the session id and the proposal id.
 * @param sessionId - session that recorded the proposal.
 * @param proposalId - proposal id.
 * @returns 64 lowercase hex characters (Alpaca accepts up to 128).
 */
export function clientOrderIdFor(sessionId: SessionId, proposalId: ProposalId): ClientOrderId {
  return brandString<ClientOrderId>(createHash('sha256').update(`${sessionId}:${proposalId}`).digest('hex'))
}

/**
 * The client order id of a replacement: deterministic per predecessor and change, so a retried replace reuses it.
 * @param predecessor - the replaced order's client order id.
 * @param change - the requested change.
 * @returns 64 lowercase hex characters.
 */
export function replaceClientOrderId(predecessor: ClientOrderId, change: ReplaceChange): ClientOrderId {
  return brandString<ClientOrderId>(createHash('sha256').update(`${predecessor}:replace:${canonicalChange(change)}`).digest('hex'))
}

/**
 * The client order id of an order a user action places.
 * @param actionId - the recorded user action.
 * @param part - which of the action's orders, when it places more than one.
 * @returns 64 lowercase hex characters.
 */
export function userOrderId(actionId: UserActionId, part?: string): ClientOrderId {
  return brandString<ClientOrderId>(createHash('sha256').update(`user:${actionId}${part === undefined ? '' : `:${part}`}`).digest('hex'))
}

/**
 * The broker's trading day for a time.
 * @param t - UTC epoch milliseconds.
 * @returns `YYYY-MM-DD` in America/New_York.
 */
export function tradingDay(t: number): string {
  return NEW_YORK_DAY.format(t)
}
