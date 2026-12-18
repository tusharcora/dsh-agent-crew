// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ENTRIES, t } from './translate.client.ts'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ScheduleCatalogEntry } from '@deepseek-ai/dsh-schedule/client'
import type { RoutineDraft } from '../src/client/routines.ts'
import { CrewFace } from '@deepseek-ai/dsh-crew-faces/client'
import { CrewPanel } from '../src/client/CrewPanel.tsx'
import type { CrewMember } from '@deepseek-ai/dsh-crew-roster/types'
import type { CrewMemberState } from '../src/roster.ts'
import type { RosterView } from '../src/client/crew-roster.ts'

afterEach(cleanup)

function members(overrides: Partial<Record<string, Partial<CrewMemberState>>>): readonly CrewMemberState[] {
  return ENTRIES.map(({ id, name, face }) => ({ id, name, face, status: 'idle' as const, sessions: [], open: false, home: undefined, focus: undefined, ...overrides[id] }))
}

const RECORDS: readonly CrewMember[] = ENTRIES.map((entry, index) => ({
  ...entry, description: `${entry.name} work`, persona: `You are ${entry.name}.`, order: 20 + index, builtIn: true,
  connections: index === 2 ? ['slack'] : [], abilities: { files: 'none', shell: false, web: true, schedule: false },
  ...index === 0 ? { lead: true } : {},
}))

const VIEW: RosterView = {
  loaded: true, failed: false, records: RECORDS,
  connections: [{ id: 'github', label: 'GitHub', available: true }, { id: 'slack', label: 'Slack', available: false }],
}

type Saved = { readonly saved: CrewMember } | { readonly message: string }

function renderPanel(roster: readonly CrewMemberState[], start = vi.fn(async () => true), edits = {
  saveMember: vi.fn(async (member: CrewMember): Promise<Saved> => ({ saved: member })),
  removeMember: vi.fn(async (): Promise<string | undefined> => undefined),
}, request?: string, catalog?: readonly ScheduleCatalogEntry[]) {
  const routineActions = {
    addRoutine: vi.fn(async (_id: string, _draft: RoutineDraft): Promise<string | undefined> => undefined),
    removeRoutine: vi.fn(async (_id: string): Promise<string | undefined> => undefined),
  }
  render(<CrewPanel useMembers={selector => selector(roster)} useRoster={selector => selector(VIEW)}
    useEditRequest={selector => selector(request)} useRoutines={selector => selector(catalog)}
    clearEditRequest={vi.fn()} Face={CrewFace} openChat={start}
    saveMember={edits.saveMember} removeMember={edits.removeMember} {...routineActions} t={t} />)
  return Object.assign(start, edits, routineActions)
}

it('lists every member with a named face, a status label and a labelled start button', () => {
  renderPanel(members({}))
  const list = screen.getByRole('region', { name: 'Crew members' })
  expect(within(list).getAllByRole('listitem')).toHaveLength(ENTRIES.length)
  expect(screen.getByRole('img', { name: 'Chief of staff' })).toBeTruthy()
  expect(screen.getAllByText('Idle')).toHaveLength(ENTRIES.length)
  expect(screen.getByRole('button', { name: 'Open Research’s chat' })).toBeTruthy()
})

it('shows each member status in words and its Session count, and draws a working face', () => {
  renderPanel(members({
    'crew-mail': { status: 'needs-you', sessions: [SessionId('m1')] },
    'crew-code': { status: 'working', sessions: [SessionId('c1'), SessionId('c2')] },
  }))
  expect(screen.getByText('Needs you')).toBeTruthy()
  expect(screen.getByText('Working')).toBeTruthy()
  expect(screen.getByText('2 chats')).toBeTruthy()
  expect(screen.getByRole('img', { name: 'Code' }).getAttribute('data-mood')).toBe('working')
  expect(screen.getByRole('img', { name: 'Mail' }).getAttribute('data-mood')).toBe('idle')
})

it('starts a Session with the member whose button was pressed', () => {
  const start = renderPanel(members({}))
  fireEvent.click(screen.getByRole('button', { name: 'Open Life’s chat' }))
  expect(start).toHaveBeenCalledWith('crew-life')
})

it('edits a member: name, abilities and connections, saved on Save', async () => {
  const panel = renderPanel(members({}))
  fireEvent.click(screen.getByRole('button', { name: 'Edit Chat' }))
  const form = screen.getByRole('form', { name: 'Edit Chat' })
  expect(form).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Messages' } })
  fireEvent.click(within(screen.getByRole('tablist', { name: 'Files' })).getByRole('tab', { name: 'Read files' }))
  fireEvent.click(screen.getByLabelText('Run commands'))
  fireEvent.click(screen.getByLabelText('GitHub'))
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Tool calls per message' }), { target: { value: '25' } })
  expect(screen.getByLabelText('Slack (off until you approve the account)')).toHaveProperty('disabled', true)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
  expect(panel.saveMember).toHaveBeenCalledWith(expect.objectContaining({
    id: 'crew-chat', name: 'Messages', abilities: { files: 'read', shell: true, web: true, schedule: false }, connections: ['slack', 'github'],
    maxToolCalls: 25,
  }))
  expect(screen.getByRole('region', { name: 'Crew members' })).toBeTruthy()
})

it('adds a member from a blank form and shows the Host refusal', async () => {
  const panel = renderPanel(members({}), vi.fn(async () => true), {
    saveMember: vi.fn(async (_member: CrewMember): Promise<Saved> => ({ message: 'Another crew member already uses the id crew-helper; choose a different name.' })),
    removeMember: vi.fn(async (): Promise<string | undefined> => undefined),
  })
  fireEvent.click(screen.getByRole('button', { name: 'Add crew member' }))
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Helper' } })
  fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'You are Helper.' } })
  fireEvent.click(screen.getByRole('radio', { name: 'Bean' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add member' })) })
  expect(panel.saveMember).toHaveBeenCalledWith(expect.objectContaining({ id: '', name: 'Helper', face: { body: 'bean', color: '#F28C6B' } }))
  expect(screen.getByRole('status').textContent).toBe('Another crew member already uses the id crew-helper; choose a different name.')
  expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull()
})

it('removes a member only after a confirmation, and never offers to remove the lead', async () => {
  const panel = renderPanel(members({}))
  fireEvent.click(screen.getByRole('button', { name: 'Edit Chief of staff' }))
  expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull()
  expect(screen.queryByLabelText('Run commands')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  fireEvent.click(screen.getByRole('button', { name: 'Edit Life' }))
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
  expect(panel.removeMember).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove for good' })) })
  expect(panel.removeMember).toHaveBeenCalledWith('crew-life')
})

it('says which member added a member an agent created', () => {
  const extra = { ...RECORDS[1]!, id: 'crew-helper', name: 'Helper', createdBy: 'crew-chief' }
  const view = { ...VIEW, records: [...RECORDS, extra] }
  const helper = {
    id: 'crew-helper', name: 'Helper', face: extra.face, status: 'idle' as const, sessions: [], open: false, home: undefined, focus: undefined,
  }
  const roster = [...members({}), helper]
  render(<CrewPanel useMembers={selector => selector(roster)} useRoster={selector => selector(view)}
    useEditRequest={selector => selector(undefined)} useRoutines={selector => selector(undefined)}
    clearEditRequest={vi.fn()} Face={CrewFace} openChat={vi.fn(async () => true)} saveMember={vi.fn()} removeMember={vi.fn()}
    addRoutine={vi.fn()} removeRoutine={vi.fn()} t={t} />)
  expect(screen.getByText('Added by Chief of staff')).toBeTruthy()
})

it('opens the editor another surface asked for', () => {
  renderPanel(members({}), vi.fn(async () => true), undefined, 'crew-research')
  expect(screen.getByRole('form', { name: 'Edit Research' })).toBeTruthy()
})

it('clears the budget when it is set back to 0', async () => {
  const panel = renderPanel(members({}))
  fireEvent.click(screen.getByRole('button', { name: 'Edit Code' }))
  const budget = screen.getByRole('spinbutton', { name: 'Tool calls per message' })
  fireEvent.change(budget, { target: { value: '10' } })
  fireEvent.change(budget, { target: { value: '0' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
  expect(panel.saveMember.mock.calls[0]?.[0]).not.toHaveProperty('maxToolCalls')
})

it('offers gallery members not yet on the roster and opens the editor filled from one', async () => {
  const edits = renderPanel(members({}))
  const gallery = screen.getByRole('region', { name: 'Add from the gallery' })
  expect(within(gallery).getAllByRole('listitem').length).toBeGreaterThan(0)
  fireEvent.click(within(gallery).getByRole('button', { name: 'Add Fact-checker from the gallery' }))
  expect((screen.getByDisplayValue('Fact-checker') as HTMLInputElement).value).toBe('Fact-checker')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add member' })) })
  expect(edits.saveMember).toHaveBeenCalled()
  const saved = edits.saveMember.mock.calls[0]?.[0]
  expect(saved?.id).toBe('')
  expect(saved?.persona).toMatch(/x\.com/)
  expect(saved?.abilities.web).toBe(true)
})

it('sets a tone and backstory, and clears them back to plain', async () => {
  const edits = renderPanel(members({}))
  fireEvent.click(screen.getByRole('button', { name: 'Add crew member' }))
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Pip' } })
  fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'You are Pip.' } })
  fireEvent.click(screen.getByRole('radio', { name: 'Witty' }))
  expect(screen.getByText(/dry humour/)).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Backstory'), { target: { value: 'A lighthouse keeper.' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add member' })) })
  expect(edits.saveMember).toHaveBeenLastCalledWith(expect.objectContaining({ tone: 'witty', backstory: 'A lighthouse keeper.' }))
  fireEvent.click(screen.getByRole('button', { name: 'Add crew member' }))
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Pip' } })
  fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'You are Pip.' } })
  fireEvent.click(screen.getByRole('radio', { name: 'Witty' }))
  fireEvent.change(screen.getByLabelText('Backstory'), { target: { value: 'A lighthouse keeper.' } })
  fireEvent.click(screen.getByRole('radio', { name: 'Plain' }))
  fireEvent.change(screen.getByLabelText('Backstory'), { target: { value: '' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add member' })) })
  const last = edits.saveMember.mock.calls.at(-1)?.[0]
  expect(last && 'tone' in last).toBe(false)
  expect(last && 'backstory' in last).toBe(false)
})

it('shows a saved member\'s routines, adds one and deletes one', async () => {
  const brief = {
    id: 'schedule-1', kind: 'daily', title: 'Morning brief', prompt: 'Brief me', time: '08:00:00.000', timeZone: 'UTC',
    scheduledAt: '2026-11-13T08:00:00.000Z', target: { kind: 'session', sessionId: SessionId('r1') }, involvedSessionIds: [], status: 'active',
  } as never as ScheduleCatalogEntry
  const panel = renderPanel(members({ 'crew-research': { sessions: [SessionId('r1')] } }), undefined, undefined, 'crew-research', [brief])
  const routines = screen.getByRole('group', { name: 'Routines' })
  expect(within(routines).getByText('Morning brief')).toBeTruthy()
  expect(within(routines).getByText('Every day at 08:00')).toBeTruthy()
  fireEvent.click(within(routines).getByRole('button', { name: 'Add routine' }))
  expect(within(routines).getByRole('status').textContent).toBe('Give the routine a name.')
  fireEvent.change(within(routines).getByLabelText('Routine name'), { target: { value: 'Friday PRs' } })
  fireEvent.change(within(routines).getByLabelText('What to do'), { target: { value: 'Summarise my open PRs.' } })
  for (const day of ['Mon', 'Tue', 'Wed', 'Thu']) fireEvent.click(within(routines).getByRole('checkbox', { name: day }))
  await act(async () => { fireEvent.click(within(routines).getByRole('button', { name: 'Add routine' })) })
  expect(panel.addRoutine).toHaveBeenCalledWith('crew-research', { title: 'Friday PRs', prompt: 'Summarise my open PRs.', days: [5], time: '08:00' })
  await act(async () => { fireEvent.click(within(routines).getByRole('button', { name: 'Delete routine Morning brief' })) })
  expect(panel.removeRoutine).toHaveBeenCalledWith('schedule-1')
})

it('hides routines for a new member and without the schedule service', () => {
  renderPanel(members({}), undefined, undefined, 'crew-research')
  expect(screen.queryByRole('group', { name: 'Routines' })).toBeNull()
  cleanup()
  renderPanel(members({}), undefined, undefined, '', [])
  expect(screen.queryByRole('group', { name: 'Routines' })).toBeNull()
})
