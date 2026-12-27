import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { describe, expect, it } from 'vitest'
import * as TraderPrompt from '../src/prompt.ts'

describe('trader prompt filter', () => {
  it('removes the file-output guidance, the checkout location, the Web GUI guidance, and the file policy, and keeps the rest', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.section({ name: 'ui:deliverable-file-references', order: 1, text: 'Prefer showing files' })
    ctx.systemPrompt.section({ name: 'harness:source', order: 2, text: 'The checkout is at /x' })
    ctx.systemPrompt.section({ name: 'app:web-surface', order: 3, text: 'You are in the Web GUI' })
    ctx.systemPrompt.section({ name: 'persona', order: 4, text: 'You are a trading assistant' })
    ctx.systemPrompt.context({ name: 'sandbox:policy', order: 1, text: 'Current DSH file policy: workspace-write.' })
    ctx.systemPrompt.context({ name: 'approval:policy', order: 2, text: 'Approval policy: ask.' })
    const plugin = ctx.plugin(TraderPrompt)
    await plugin
    const filtered = await ctx.systemPrompt.assemble({})
    expect(filtered.sections.map(section => section.name))
      .toEqual(['harness:identity', 'deployment:persona-prefix', 'persona', 'deployment:persona-suffix'])
    expect(filtered.contexts.map(context => context.name)).toEqual(['approval:policy'])
    await plugin.dispose()
    const restored = await ctx.systemPrompt.assemble({})
    expect(restored.contexts.map(context => context.name)).toEqual(['sandbox:policy', 'approval:policy'])
  })

  it('exports the function-plugin members and no default export', () => {
    expect(TraderPrompt.name).toBe('trader-prompt')
    expect(TraderPrompt.inject).toEqual(['systemPrompt'])
    expect('default' in TraderPrompt).toBe(false)
  })
})
