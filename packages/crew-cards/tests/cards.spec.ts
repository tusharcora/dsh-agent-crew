import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { expect, it, onTestFinished } from 'vitest'
import * as Cards from '../src/index.ts'
import * as Preset from '../src/preset.ts'
import { DESCRIPTION, MAX_NODES, parseUi, SHOW_UI_TOOL } from '../src/index.ts'

const button = { type: 'button', label: 'Pick', message: 'I pick it' }

it('accepts the example the model reads', () => {
  const example: unknown = JSON.parse(DESCRIPTION.slice(DESCRIPTION.indexOf('Example: ') + 9))
  expect(parseUi(example)).toEqual({ children: example })
})

it('says what is wrong and where', () => {
  expect(() => parseUi([{ type: 'card', children: [{ type: 'image', src: 'javascript:alert(1)', alt: 'x' }] }]))
    .toThrow(/children\[0\]\.children\[0\]\.src/)
  expect(() => parseUi([{ type: 'carousel' }])).toThrow(/children\[0\]\.type/)
  expect(() => parseUi([{ type: 'button', label: 'Go' }])).toThrow(/either message or href/)
  expect(() => parseUi([{ ...button, href: 'https://example.com' }])).toThrow(/either message or href/)
  expect(() => parseUi([])).toThrow(/not shown/)
  expect(() => parseUi('card')).toThrow(/not shown/)
})

it('refuses unsafe links and secret fields', () => {
  expect(() => parseUi([{ type: 'button', label: 'Open', href: 'file:///etc/passwd' }])).toThrow(/http/)
  expect(() => parseUi([{ type: 'attachment', name: 'x', href: 'data:text/html,x' }])).toThrow(/http/)
  expect(() => parseUi([{ type: 'field', name: 'p', label: 'Password', input: 'password' }])).toThrow(/never ask for passwords/)
})

it('checks what spans components: names, options, cells, links, size and depth', () => {
  const field = { type: 'field', name: 'size', label: 'Size', input: 'text' }
  expect(() => parseUi([{ type: 'row', children: [field] }, field])).toThrow(/two fields are named "size"/)
  expect(() => parseUi([{ ...field, input: 'select' }])).toThrow(/needs options/)
  expect(() => parseUi([{ type: 'table', columns: ['a', 'b'], rows: [['1']] }])).toThrow(/one cell per column/)
  expect(() => parseUi([{ type: 'canvas', steps: [{ id: 'a', title: 'A' }], links: [{ from: 'a', to: 'b' }] }])).toThrow(/unknown step "b"/)
  expect(() => parseUi(Array.from({ length: MAX_NODES + 1 }, () => ({ type: 'separator' })))).toThrow(/too many/)
  let deep: unknown = { type: 'separator' }
  for (let level = 0; level < 9; level += 1) deep = { type: 'row', children: [deep] }
  expect(() => parseUi([deep])).toThrow(/too deeply/)
})

it('registers show_ui, returns the checked card as display data, and reports a bad one', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(Cards)
  const call = async (children: unknown) => {
    const { results } = await ctx.tools.execute({
      calls: [{ type: 'tool-call', id: 'c' as never, name: SHOW_UI_TOOL, arguments: JSON.stringify({ children }) }],
      signal: new AbortController().signal,
    })
    return results[0]!.result
  }
  expect(await call([button])).toMatchObject({ isError: false, meta: { children: [button] } })
  expect(await call([{ type: 'nope' }])).toMatchObject({ isError: true })
})

it('hides the GenUI plugin\'s instructions where the preset row is mounted', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(Preset)
  const { sections } = await ctx.systemPrompt.assemble()
  expect(sections.filter(section => section.name === 'genui:cards' && section.text !== '')).toEqual([])
})
