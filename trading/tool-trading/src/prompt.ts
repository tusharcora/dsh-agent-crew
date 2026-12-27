/**
 * The trader agent's prompt filter: removes Web-app guidance about producing and linking files, the harness checkout
 * location, the Web GUI's development guidance (its URL, reloads, and servers), and the file-sandbox policy, none of which
 * the trader can act on (it has no file, shell, or code tools).
 * Mounted only in the `trader` preset, so it filters only that agent's assemblies.
 *
 * @module @deepseek-ai/dsh-experimental-tool-trading/prompt
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-system-prompt'

/** Plugin name. */
export const name = 'trader-prompt'
/** The system-prompt registry whose assemblies this plugin filters. */
export const inject = ['systemPrompt']

/** Section names removed from the trader's system prompt. */
export const HIDDEN_SECTIONS: readonly string[] = ['ui:deliverable-file-references', 'harness:source', 'app:web-surface']
/** Runtime-context names removed from the trader's requests. */
export const HIDDEN_CONTEXTS: readonly string[] = ['sandbox:policy']

/**
 * Register the filter as a `system-prompt/assemble` waterfall listener; it delegates first and filters the result.
 * @param ctx - the preset's plugin context.
 */
export function apply(ctx: Context): void {
  ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
    const assembled = await next()
    return {
      ...assembled,
      sections: assembled.sections.filter(section => !HIDDEN_SECTIONS.includes(section.name)),
      contexts: assembled.contexts.filter(context => !HIDDEN_CONTEXTS.includes(context.name)),
    }
  })
}
