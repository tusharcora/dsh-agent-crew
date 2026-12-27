/** The cards beneath a Turn's closing answer. */
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type { CardData } from './card-definition.ts'
import { UiCard, type SendFn } from './UiCard.tsx'
import type {} from './index.ts'

/** What the tail entry receives from its registration. */
export interface CardTailInjected {
  readonly send: SendFn
  readonly keyedHooks: {
    /** One Turn's cards, in the order they were shown. */
    cards: (turn: string) => ObservableSnapshot<readonly CardData[]>
  }
}

type Props = PropsRuntime<'conversation.chat.turnTail'> & InjectFace<CardTailInjected> & PropsLocale<'crewCards'>

/**
 * Render the Turn's cards; the tail list renders for every Turn.
 * @param props - the Turn, its cards, the send function and copy.
 * @returns the cards, or null when the Turn showed none.
 */
export function CardTail({ turn, useCards, send, t }: Props) {
  const cards = useCards(String(turn.turn))
  if (cards === undefined || cards.length === 0) return null
  return <>{cards.map(card => <UiCard key={card.callId} ui={card.ui} send={send} t={t} />)}</>
}
