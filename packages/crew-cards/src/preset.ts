/**
 * The preset row that leaves crew members one way to draw cards: an empty section that shadows the GenUI plugin's
 * instructions, which teach a second card format.
 * @module @deepseek-ai/dsh-crew-cards/preset
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-system-prompt'

export const name = 'crew-cards-preset'
export const inject = ['systemPrompt']

/**
 * Shadow the section for this preset's Agents only.
 * @param ctx - the crew preset scope.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.systemPrompt.section({ name: 'genui:cards', order: 80, text: '' }), 'crew-cards: one card format')
}
