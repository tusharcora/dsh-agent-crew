/** Draw every `show_ui` card beneath the answer of the Turn that showed it. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { cardDefinition } from './card-definition.ts'
import { CardTail, type CardTailInjected } from './CardTail.tsx'
import { en, zh, type CrewCardsKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap { crewCards: CrewCardsKey }
}

/** Registries this plugin contributes to, and the Sessions its buttons write to. */
export const inject = ['slots', 'locale', 'sessions', 'uiConversation']

/**
 * Register the copy, the recorded-card reader and the turn-tail entry.
 * @param ctx - Client plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('crewCards', { en, zh }), 'crew-cards-ui: locale')
  ctx.effect(() => ctx.uiConversation.events.register(cardDefinition), 'crew-cards-ui: cards')
  ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
    name: 'conversation.chat.turnTail', id: 'crew-cards', order: 20, locale: 'crewCards',
    inject: (sessionId: SessionId): CardTailInjected => {
      const binding = ctx.sessions.binding(sessionId)
      if (binding === undefined) throw new Error(`crew-cards-ui: unknown session "${sessionId}"`)
      const chat = ctx.uiConversation.binding(binding).target('chat')
      return {
        // Sent as its own message, so whatever the user is typing stays in the composer.
        send: async text => (await binding.session.prompt([{ type: 'text', text }], 'queue')).ok,
        keyedHooks: {
          cards: (turn) => {
            const snapshot = chat.getSnapshot()
            if (snapshot === undefined) throw new Error('crew-cards-ui: the chat is unavailable')
            return snapshot.nodes.turnDataSource(Number(turn), 'crew-card')
          },
        },
      }
    },
  }, CardTail))
}
