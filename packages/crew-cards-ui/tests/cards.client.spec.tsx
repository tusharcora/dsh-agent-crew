// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { UiNode } from '@deepseek-ai/dsh-crew-cards/types'
import { DESCRIPTION, parseUi } from '../../crew-cards/src/index.ts'
import { SHOW_UI_TOOL as HOST_TOOL } from '../../crew-cards/src/index.ts'
import { cardDefinition, SHOW_UI_TOOL } from '../src/client/card-definition.ts'
import { layout } from '../src/client/graphics.tsx'
import { UiCard } from '../src/client/UiCard.tsx'
import type {} from '../src/client/index.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)
const translate = makeTranslate(en)
const t: TranslateNS<'crewCards'> = (key, params) => translate(key, params)

function show(children: readonly UiNode[], send = vi.fn(() => Promise.resolve(true))) {
  render(<UiCard ui={parseUi(children)} send={send} t={t} />)
  return send
}

it('draws the example the model reads and sends the chosen option', async () => {
  const send = show(JSON.parse(DESCRIPTION.slice(DESCRIPTION.indexOf('Example: ') + 9)) as UiNode[])
  expect(screen.getByRole('heading', { name: /Trail Runner 2/ })).toBeTruthy()
  expect(screen.getByRole('link', { name: 'View' }).getAttribute('rel')).toBe('noopener noreferrer')
  const pick = screen.getByRole('button', { name: 'Pick this' })
  expect(pick.title).toBe('Sends: I pick the Trail Runner 2 from Example Store')
  await act(async () => { fireEvent.click(pick) })
  expect(send).toHaveBeenCalledExactlyOnceWith('I pick the Trail Runner 2 from Example Store')
})

it('draws every component', () => {
  show([
    { type: 'tabs', tabs: [{ label: 'One', children: [{ type: 'heading', text: 'H' }] }, { label: 'Two', children: [{ type: 'text', text: 'second' }] }] },
    { type: 'accordion', items: [{ label: 'More', children: [{ type: 'separator' }] }] },
    { type: 'row', children: [{ type: 'badge', text: 'New' }, { type: 'image', src: 'https://example.com/a.png', alt: 'A shoe' }] },
    { type: 'alert', title: 'Careful', variant: 'destructive' },
    { type: 'list', items: [{ title: 'Example College', badge: 'Urgent', badgeVariant: 'destructive', href: 'https://example.com', action: { type: 'button', label: 'Reply', message: 'Draft a reply' } }] },
    { type: 'table', columns: ['Name'], rows: [['Ada']] },
    { type: 'stat', label: 'Total', value: '12', change: '+2' },
    { type: 'progress', label: 'Done', value: 40 },
    { type: 'chart', kind: 'bar', label: 'Net', data: [{ label: 'Mon', value: -3 }, { label: 'Tue', value: 5 }] },
    { type: 'chart', kind: 'line', label: 'Price', data: [{ label: 'Mon', value: 3 }] },
    { type: 'artifact', title: 'main.py', code: 'print(1)', language: 'python' },
    { type: 'attachment', name: 'report.pdf', description: 'PDF' },
    { type: 'agent', name: 'Helper', model: 'opus', instructions: 'Help.', tools: [{ name: 'search', description: 'Find' }], output: 'string' },
    { type: 'canvas', steps: [{ id: 'a', title: 'Start' }, { id: 'b', title: 'End' }], links: [{ from: 'a', to: 'b' }] },
  ])
  for (const text of ['Careful', 'Example College', 'Urgent', 'Ada', 'Total', '40%', 'main.py', 'report.pdf', 'Helper', 'Start']) expect(screen.getByText(text)).toBeTruthy()
  expect(screen.getByRole('img', { name: /Net: Mon -3, Tue 5/ })).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: 'Two' }))
  expect(screen.getByRole('tabpanel').textContent).toBe('second')
  fireEvent.keyDown(screen.getByRole('tab', { name: 'Two' }), { key: 'ArrowRight' })
  expect(screen.getByRole('tab', { name: 'One' }).getAttribute('aria-selected')).toBe('true')
})

describe('forms', () => {
  const form: readonly UiNode[] = [{ type: 'card', title: 'Trip', children: [
    { type: 'field', name: 'city', label: 'City', input: 'text', required: true },
    { type: 'field', name: 'seat', label: 'Seat', input: 'radio', options: ['Aisle', 'Window'], value: 'Aisle' },
    { type: 'field', name: 'bags', label: 'Bags', input: 'switch' },
    { type: 'field', name: 'note', label: 'Note', input: 'textarea' },
  ], footer: [{ type: 'button', label: 'Plan it', message: 'Plan my trip', submit: true }, { type: 'button', label: 'Skip', message: 'Skip this' }] }]

  it('asks for missing required fields, then sends the filled-in ones by label', async () => {
    const send = show(form)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Plan it' })) })
    expect(send).not.toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toBe('Fill in: City.')
    fireEvent.change(screen.getByLabelText(/City/), { target: { value: ' Lisbon ' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Window' }))
    fireEvent.click(screen.getByRole('switch', { name: 'Bags' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Plan it' })) })
    expect(send).toHaveBeenCalledExactlyOnceWith('Plan my trip\n- City: Lisbon\n- Seat: Window\n- Bags: Yes')
  })

  it('leaves the fields out of an ordinary button, and says when sending failed', async () => {
    const send = show(form, vi.fn(() => Promise.resolve(false)))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Skip' })) })
    expect(send).toHaveBeenCalledExactlyOnceWith('Skip this')
    expect(screen.getByRole('status').textContent).toBe(en.failed)
  })
})

it('drops a picture that cannot load', () => {
  show([{ type: 'image', src: 'https://example.com/gone.png', alt: 'Gone' }])
  fireEvent.error(screen.getByRole('img', { name: 'Gone' }))
  expect(screen.queryByRole('img')).toBeNull()
})

it('shows a note instead of failing on a record it cannot draw', () => {
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
  render(<UiCard ui={{ children: [{ type: 'list' } as never] }} send={() => Promise.resolve(true)} t={t} />)
  expect(screen.getByText(en.broken)).toBeTruthy()
  quiet.mockRestore()
})

it('lays steps out left to right and survives a loop', () => {
  const steps = ['a', 'b', 'c'].map(id => ({ id, title: id }))
  const { at } = layout({ steps, links: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }] })
  expect(at.get('a')!.x).toBeLessThan(at.get('b')!.x)
  expect(at.get('b')!.x).toBeLessThan(at.get('c')!.x)
  expect(layout({ steps, links: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }] }).at.size).toBe(3)
})

describe('recorded cards', () => {
  const ui = { children: [{ type: 'separator' }] }
  const draw = (...events: readonly { readonly type: string; readonly data: object }[]) => {
    let context: Record<string, unknown> | undefined
    for (const [seq, raw] of events.entries()) {
      const event = { ...raw, seq } as never
      const match = cardDefinition.match(event)
      if (match === null) continue
      const at = { event, location: { kind: 'session' } } as never
      context ??= { key: `crew-card:${match.id}`, id: match.id, matches: [], state: undefined }
      if (match.role === 'start') context = { ...context, start: at, state: cardDefinition.start(context as never, at, undefined as never) }
      else context = { ...context, state: cardDefinition.update(context as never, at) }
    }
    return context === undefined ? null : cardDefinition.buildViewNode!(context as never)
  }

  it('uses the Host tool\'s name', () => { expect(SHOW_UI_TOOL).toBe(HOST_TOOL) })

  it('reads a card shown from a run_code program', () => {
    const data = { rootCallId: 'r', parentCallId: 'r', subCallId: 'r:ptc:1', name: 'show_ui', arguments: ui, isError: false, content: [], meta: ui }
    expect(draw({ type: 'tool/ptc-dispatch', data })).toMatchObject({ kind: 'crew-card', visibility: 'hidden', data: { callId: 'r:ptc:1', ui } })
    expect(draw({ type: 'tool/ptc-dispatch', data: { ...data, isError: true } })).toBeNull()
    expect(draw({ type: 'tool/ptc-dispatch', data: { ...data, name: 'other' } })).toBeNull()
  })

  it('waits for a direct call to settle', () => {
    expect(draw({ type: 'tool/call', data: { turn: 1, step: 1, callId: 'c', name: 'show_ui', arguments: '{}' } })).toBeNull()
  })
})
