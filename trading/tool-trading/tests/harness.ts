/**
 * Boots the executor over a real storage stack, session store, agent registry, tool registry, and approval service,
 * with the in-memory venue as the only fake. One registered agent owns one session with an open turn.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { unsupportedInbox, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { ToolCallId, UserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { type Session, type SessionEvent, type SessionEventType, SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import ToolRuntime, { type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import ApprovalService, { type ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { vi } from 'vitest'
import type { ConfigInput } from '../src/config.ts'
import TradingExecutor, { type TradingEvent, type TradingEventType, tradingEventOf } from '../src/index.ts'
import * as TradingTools from '../src/tools.ts'
import FakeVenue from './fake-venue.ts'

/** Timers long enough that tests drive reconciliation themselves; one-millisecond exit retries. */
export const TEST_CONFIG: Partial<ConfigInput> = { reconcileMs: 3_600_000, exitRetryMs: [1, 1] }

/** How to boot a desk. */
export interface DeskOptions {
  /** Executor configuration over {@link TEST_CONFIG}. */
  readonly config?: Partial<ConfigInput>
  /** Approval service policy, or `none` to compose no approval service. */
  readonly approval?: 'ask' | 'never' | 'none'
  /** Storage folder to reuse (restart tests); the caller removes it. */
  readonly root?: string
  /** Session id of the desk's agent. */
  readonly sessionId?: string
  /** Set venue state before the executor starts. */
  readonly prepare?: (venue: FakeVenue) => void
  /** Mount the tools plugin; default true. */
  readonly tools?: boolean
}

/** A booted desk. */
/** One model tool call, as the tool service's batch API runs it. */
export interface ToolCall {
  readonly callId: ToolCallId
  readonly name: string
  readonly arguments: unknown
  readonly agent?: Agent
  readonly signal: AbortSignal
}

/**
 * Run one tool call through the tool service.
 * @param ctx - the composition.
 * @param call - the call.
 * @returns the call's result.
 */
export async function executeTool(ctx: Context, call: ToolCall): Promise<ToolExecutionResult> {
  const { results } = await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: call.callId, name: call.name, arguments: JSON.stringify(call.arguments) }],
    signal: call.signal, ...call.agent === undefined ? {} : { agent: call.agent },
  })
  const result = results[0]?.result
  if (result === undefined) throw new Error(`${call.name} returned no result`)
  return result
}

/** The desk records of one type in a session's log. */
export function tradingEvents<T extends TradingEventType>(session: Session, type: T): TradingEvent<T>[] {
  return session.snapshotEvents().flatMap(event => {
    const record = tradingEventOf(event)
    return record?.type === type ? [record as TradingEvent<T>] : []
  })
}

export interface Desk {
  readonly ctx: Context
  readonly venue: FakeVenue
  readonly executor: TradingExecutor
  readonly session: Session
  readonly agent: Agent
  /** Messages injected into the agent. */
  readonly injected: UserMessage[]
  /** What the approval answerer returns next. */
  answer: ApprovalOutcome
  /** Events of one type appended to the desk session. */
  events<T extends TradingEventType>(type: T): TradingEvent<T>[]
  events<T extends SessionEventType>(type: T): SessionEvent<T>[]
  /** Dispose everything; safe to call twice. */
  close(): Promise<void>
}

/**
 * Boot a desk.
 * @param options - configuration, approval policy, storage folder, session id, venue preparation.
 * @returns the desk.
 */
export async function bootDesk(options: DeskOptions = {}): Promise<Desk> {
  const root = options.root ?? await mkdtemp(join(tmpdir(), 'dsh-tool-trading-'))
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  if (options.approval !== 'none') await ctx.plugin(ApprovalService, { policy: options.approval ?? 'ask' })
  await ctx.plugin(FakeVenue)
  const venue = ctx.get('tradingVenue')
  if (!(venue instanceof FakeVenue)) throw new Error('the fake venue did not start')
  options.prepare?.(venue)
  // The session and its agent exist before the executor starts, so startup reconciliation can reach them.
  const session = ctx.sessions.create(SessionId(options.sessionId ?? 'trading-session'))
  const injected: UserMessage[] = []
  const scope = ctx.plugin(() => {})
  const agent: Agent = {
    id: session.id, options: {}, session, inbox: unsupportedInbox(), model: unsupportedModel(), status: 'idle', ctx: scope.ctx,
    followup: () => {}, steer: () => {}, inject: (message) => { injected.push(message) }, send: () => {}, cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  await ctx.agents.register(agent)
  session.append('turn/start', { turn: 1 })
  await ctx.plugin(TradingExecutor, { ...TEST_CONFIG, ...options.config })
  await vi.waitFor(() => { if (ctx.get('tradingExecutor') === undefined) throw new Error('the executor did not start') })
  const executor = ctx.get('tradingExecutor')
  if (executor === undefined) throw new Error('the executor did not start')
  if (options.tools !== false) await ctx.plugin(TradingTools)
  let closed = false
  const desk: Desk = {
    ctx, venue, executor, session, agent, injected, answer: 'allowed-once',
    events(type: string): never[] {
      // Desk records are plugin records; every other type is a core session event.
      return (type.startsWith('trading/')
        ? tradingEvents(session, type as TradingEventType)
        : session.snapshotEvents().filter(event => event.type === type)) as never[]
    },
    async close() {
      if (closed) return
      closed = true
      await ctx.fiber.dispose()
      if (options.root === undefined) await rm(root, { recursive: true, force: true })
    },
  }
  ctx.on('approval/request', async () => desk.answer)
  return desk
}
