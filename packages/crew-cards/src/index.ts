/**
 * The `show_ui` tool: interactive cards beneath an answer, from a fixed set of shadcn/ui-style components.
 * @module @deepseek-ai/dsh-crew-cards
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { parseUi } from './spec.ts'

export type * from './types.ts'
export { MAX_DEPTH, MAX_NODES, parseUi } from './spec.ts'

export const name = 'crew-cards'
export const inject = ['tools']

/** Model-facing tool name. */
export const SHOW_UI_TOOL = 'show_ui'

/** What the model reads about the tool. */
export const DESCRIPTION = `Show the user finished, interactive cards beneath your answer. Use it for options to choose from, digests, forms, connect prompts, comparisons, charts and dashboards; answer plain questions in text.

children is a list of components. "?" marks optional properties:
- card {title?, description?, badge?, image?, imageAlt?, action?: button, children?, footer?: components}
- grid {columns?: 1-4, children}, row {children}, tabs {tabs: [{label, children}]}, accordion {items: [{label, children}]}, separator {}
- heading {text}, text {text, muted?}, badge {text, variant?}, alert {title, text?, variant?: default|destructive}, image {src, alt}
- list {items: [{title, description?, meta?, badge?, badgeVariant?, image?, href?, action?: button}]}
- table {columns: [text], rows: [[text]]}, stat {label, value, change?}, progress {label, value: 0-100}, chart {kind: bar|line, label, data: [{label, value}]}
- artifact {title, description?, code, language?}, attachment {name, description?, image?, href?}
- agent {name, model?, instructions?, tools?: [{name, description?}], output?}, canvas {steps: [{id, title, description?, text?, footer?}], links: [{from, to, dashed?}]}
- field {name, label, input: text|email|url|tel|number|date|textarea|select|radio|checkbox|switch, description?, placeholder?, options?, value?, required?}
- button {label, message or href, submit?, variant?}: message continues the chat as the user; submit also sends the card's field values.
variant is default|secondary|outline|ghost|link|destructive.

Design it like a finished product: put related things in one card with a title and a one-line description, use a grid of cards with images for products, a list with badges for mail and tasks, tabs for more than one view, and one default button per card with the rest outline. Keep text short. Links and images must be real https addresses you found; leave an image out when you have none. Never ask for passwords, API keys or card numbers. Buttons never buy, send or delete anything by themselves.

Example: [{"type":"grid","columns":2,"children":[{"type":"card","title":"Trail Runner 2","description":"Light, for daily miles","badge":"Best value","children":[{"type":"stat","label":"Example Store","value":"$89"}],"footer":[{"type":"button","label":"Pick this","message":"I pick the Trail Runner 2 from Example Store"},{"type":"button","label":"View","href":"https://example.com/trail-runner-2","variant":"outline"}]}]}]`

/**
 * Register the tool.
 * @param ctx - owning plugin context.
 */
export function apply(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: SHOW_UI_TOOL,
    description: DESCRIPTION,
    parameters: {
      children: { type: 'array', required: true, items: { type: 'object', additionalProperties: true }, description: 'Components, top to bottom.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true, properties: { children: { type: 'array', required: true } } },
      render: () => [{ type: 'text', text: 'Shown to the user beneath your answer. Reply with one short sentence; do not repeat what the card says.' }],
      presentationMeta: (_args, value) => value,
    },
    isConcurrencySafe: () => true,
    execute: args => Promise.resolve().then(() => parseUi(args.children) as unknown as { children: JsonValue[] }),
  }))
}
