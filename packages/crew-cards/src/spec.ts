/** Checks what a model passes to `show_ui`, with errors it can act on. */
import { z } from 'zod'
import type { ButtonNode, Ui, UiNode } from './types.ts'

/** Components in one call, nested ones included. */
export const MAX_NODES = 300
/** Levels of nesting. */
export const MAX_DEPTH = 8

const short = z.string().trim().min(1).max(300)
const long = z.string().max(20_000)
const web = z.url({ protocol: /^https?$/, error: 'must be a full http(s) link' }).max(2000)
const link = z.url({ protocol: /^(https?|mailto)$/, error: 'must be a full http(s) or mailto link' }).max(2000)
const image = web.startsWith('https://', 'images must use https')
const variant = z.enum(['default', 'secondary', 'outline', 'ghost', 'link', 'destructive'])

const button: z.ZodType<ButtonNode> = z.strictObject({
  type: z.literal('button'), label: short, message: z.string().trim().min(1).max(2000).optional(), href: link.optional(),
  submit: z.boolean().optional(), variant: variant.optional(),
}).refine(value => (value.message === undefined) !== (value.href === undefined), 'a button needs either message or href, not both')
  .refine(value => value.submit !== true || value.message !== undefined, 'a submit button needs message')

const children = z.array(z.lazy(() => node))
const panel = z.strictObject({ label: short, children })
const options = z.array(short).min(1).max(50)

const node: z.ZodType<UiNode> = z.lazy(() => z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('card'), title: short.optional(), description: long.optional(), badge: short.optional(), image: image.optional(),
    imageAlt: short.optional(), action: button.optional(), children: children.optional(), footer: children.optional(),
  }),
  z.strictObject({ type: z.literal('tabs'), tabs: z.array(panel).min(1).max(12) }),
  z.strictObject({ type: z.literal('accordion'), items: z.array(panel).min(1).max(30) }),
  z.strictObject({ type: z.literal('grid'), columns: z.int().min(1).max(4).optional(), children }),
  z.strictObject({ type: z.literal('row'), children }),
  z.strictObject({ type: z.literal('text'), text: long, muted: z.boolean().optional() }),
  z.strictObject({ type: z.literal('heading'), text: short }),
  z.strictObject({ type: z.literal('badge'), text: short, variant: variant.optional() }),
  z.strictObject({ type: z.literal('alert'), title: short, text: long.optional(), variant: z.enum(['default', 'destructive']).optional() }),
  z.strictObject({ type: z.literal('image'), src: image, alt: short }),
  z.strictObject({ type: z.literal('separator') }),
  z.strictObject({
    type: z.literal('list'), items: z.array(z.strictObject({
      title: short, description: long.optional(), meta: short.optional(), badge: short.optional(), badgeVariant: variant.optional(),
      image: image.optional(), href: link.optional(), action: button.optional(),
    })).min(1).max(100),
  }),
  z.strictObject({ type: z.literal('table'), columns: z.array(short).min(1).max(12), rows: z.array(z.array(z.string().max(1000))).max(200) }),
  z.strictObject({ type: z.literal('stat'), label: short, value: short, change: short.optional() }),
  z.strictObject({ type: z.literal('progress'), label: short, value: z.number().min(0).max(100) }),
  z.strictObject({
    type: z.literal('chart'), kind: z.enum(['bar', 'line']), label: short,
    data: z.array(z.strictObject({ label: short, value: z.number() })).min(1).max(200),
  }),
  z.strictObject({ type: z.literal('artifact'), title: short, description: short.optional(), code: long, language: short.optional() }),
  z.strictObject({ type: z.literal('attachment'), name: short, description: short.optional(), image: image.optional(), href: link.optional() }),
  z.strictObject({
    type: z.literal('agent'), name: short, model: short.optional(), instructions: long.optional(),
    tools: z.array(z.strictObject({ name: short, description: long.optional() })).max(50).optional(), output: long.optional(),
  }),
  z.strictObject({
    type: z.literal('canvas'), steps: z.array(z.strictObject({
      id: short, title: short, description: short.optional(), text: long.optional(), footer: short.optional(),
    })).min(1).max(40),
    links: z.array(z.strictObject({ from: short, to: short, dashed: z.boolean().optional() })).max(80),
  }),
  z.strictObject({
    type: z.literal('field'), name: z.string().regex(/^[\w-]{1,64}$/), label: short,
    // No password kind: a submitted value becomes a chat message, so secrets must never be asked for here.
    input: z.enum(['text', 'email', 'url', 'tel', 'number', 'date', 'textarea', 'select', 'radio', 'checkbox', 'switch'], {
      error: 'must be text, email, url, tel, number, date, textarea, select, radio, checkbox or switch; never ask for passwords, API keys or card numbers in a card',
    }),
    description: long.optional(), placeholder: short.optional(), options: options.optional(),
    value: z.string().max(5000).optional(), required: z.boolean().optional(),
  }),
  button as never,
]))

/** Every node of a tree with its depth, parents first. */
function* walk(nodes: readonly UiNode[], depth = 1): Generator<{ readonly node: UiNode; readonly depth: number }> {
  for (const entry of nodes) {
    yield { node: entry, depth }
    if (entry.type === 'tabs') for (const tab of entry.tabs) yield* walk(tab.children, depth + 1)
    if (entry.type === 'accordion') for (const item of entry.items) yield* walk(item.children, depth + 1)
    if (entry.type === 'grid' || entry.type === 'row') yield* walk(entry.children, depth + 1)
    if (entry.type === 'card') {
      yield* walk(entry.children ?? [], depth + 1)
      yield* walk(entry.footer ?? [], depth + 1)
    }
  }
}

/** The rules one component's shape cannot express. */
function problem(ui: Ui): string | undefined {
  const names = new Set<string>()
  let count = 0
  for (const { node: entry, depth } of walk(ui.children)) {
    count += 1
    if (count > MAX_NODES) return `too many components; use at most ${String(MAX_NODES)}`
    if (depth > MAX_DEPTH) return `nested too deeply; use at most ${String(MAX_DEPTH)} levels`
    if (entry.type === 'field') {
      if (names.has(entry.name)) return `two fields are named "${entry.name}"; give each its own name`
      names.add(entry.name)
      if ((entry.input === 'select' || entry.input === 'radio') && entry.options === undefined) return `field "${entry.name}" needs options`
    }
    if (entry.type === 'table' && entry.rows.some(row => row.length !== entry.columns.length)) return 'every table row needs one cell per column'
    if (entry.type === 'canvas') {
      const ids = new Set(entry.steps.map(step => step.id))
      if (ids.size !== entry.steps.length) return 'canvas step ids must be unique'
      const stray = entry.links.flatMap(({ from, to }) => [from, to]).find(id => !ids.has(id))
      if (stray !== undefined) return `canvas link names an unknown step "${stray}"`
    }
  }
  return undefined
}

/**
 * Check one card description.
 * @param value - what the model passed as `children`.
 * @returns the checked description.
 * @throws {Error} naming the first few problems and where they are.
 */
export function parseUi(value: unknown): Ui {
  const parsed = z.array(node).min(1).safeParse(value)
  if (!parsed.success) {
    const lines = parsed.error.issues.slice(0, 5).map(issue => `children${issue.path.map(key => typeof key === 'number' ? `[${String(key)}]` : `.${String(key)}`).join('')}: ${issue.message}`)
    throw new Error(`The card was not shown. ${lines.join('; ')}`)
  }
  const ui: Ui = { children: parsed.data }
  const wrong = problem(ui)
  if (wrong !== undefined) throw new Error(`The card was not shown: ${wrong}`)
  return ui
}
