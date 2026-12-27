/**
 * One hidden chat Node per settled `show_ui` call, called directly or from a `run_code` program, so its card can be drawn
 * beneath the Turn's answer. Cards come from the recorded result, so reopening a chat draws them again.
 */
import type {} from '@deepseek-ai/dsh-tool-executor-ptc/client'
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { Ui } from '@deepseek-ai/dsh-crew-cards/types'
import { isAppendSurfaceEvent } from '@deepseek-ai/dsh-session/surface'

/** Wire tool name. */
export const SHOW_UI_TOOL = 'show_ui'

/** One recorded card. */
export interface CardData {
  readonly callId: string
  readonly ui: Ui
}

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    /** A card one `show_ui` call recorded. */
    'crew-card': CardData
  }
}

/** The tool checked the tree before recording it; this only rules out a record of another shape. */
function asUi(meta: unknown): Ui | undefined {
  return typeof meta === 'object' && meta !== null && Array.isArray((meta as { children?: unknown }).children) ? meta as Ui : undefined
}

/** Card so far: undefined until the call settles with one. */
type State = CardData | undefined

export const cardDefinition: ConversationNodeDefinition<State> = {
  kind: 'crew-card',
  target: 'chat',
  match: (event) => {
    if (event.type === 'tool/call' && event.data.name === SHOW_UI_TOOL) return { id: String(event.data.callId), role: 'start' }
    if (event.type === 'tool/result' && isAppendSurfaceEvent(event)) return { id: String(event.data.message.source.callId), role: 'update' }
    if (event.type === 'tool/ptc-dispatch' && event.data.name === SHOW_UI_TOOL) return { id: String(event.data.subCallId), role: 'start' }
    return null
  },
  start: (context, { event }) => {
    if (event.type !== 'tool/ptc-dispatch' || event.data.isError) return undefined
    const ui = asUi(event.data.meta)
    return ui === undefined ? undefined : { callId: context.id, ui }
  },
  update: (context, { event }) => {
    if (event.type !== 'tool/result' || event.data.message.isError === true) return context.state
    const ui = asUi(event.data.meta)
    return ui === undefined ? context.state : { callId: context.id, ui }
  },
  buildViewNode: (context) => {
    if (context.start === undefined || context.state === undefined) return null
    return {
      key: context.key, kind: 'crew-card', id: context.id, target: 'chat', anchorSeq: context.start.event.seq,
      location: context.start.location, visibility: 'hidden', data: context.state,
    } satisfies ChatNode<'crew-card'>
  },
}
