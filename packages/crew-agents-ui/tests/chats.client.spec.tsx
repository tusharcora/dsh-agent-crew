// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ENTRIES, t } from './translate.client.ts'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { CrewFace } from '@deepseek-ai/dsh-crew-faces/client'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import { ago, ChatsView, historyOf } from '../src/client/ChatsView.tsx'
import type { CrewMemberState } from '../src/roster.ts'

afterEach(cleanup)

const members: readonly CrewMemberState[] = ENTRIES.map(({ id, name, face }) => ({
  id, name, face, status: 'idle' as const, open: false, home: undefined, focus: undefined,
  sessions: id === 'crew-mail' ? [SessionId('m-old'), SessionId('m-new'), SessionId('m-sub')] : [],
}))

const row = (id: string, title: string, updatedAt: number, extra: object = {}) =>
  ({ id: SessionId(id), displayTitle: title, updatedAt, running: false, retainedBy: {}, ...extra })

const list = { byId: {
  'm-old': row('m-old', 'Old triage', 1_000),
  'm-new': row('m-new', 'Inbox rundown', 5_000, { running: true }),
  'm-sub': row('m-sub', 'Subagent run', 9_000, { origin: 'subagent' }),
} } as unknown as SessionListState

const hook = <T,>(value: T) => ((selector: (value: T) => unknown) => selector(value)) as never

it('lists a member\'s chats newest first and leaves out subagent runs', () => {
  expect(historyOf(members.find(m => m.id === 'crew-mail')!, list).map(entry => entry.title)).toEqual(['Inbox rundown', 'Old triage'])
  expect(ago(0, 30_000)).toBe('just now')
  expect(ago(0, 5 * 60_000)).toBe('5m')
  expect(ago(0, 3 * 3_600_000)).toBe('3h')
})

it('shows the session\'s member, starts a new chat with the typed message, and reopens history', async () => {
  const startChat = vi.fn(() => Promise.resolve(true))
  const openSession = vi.fn()
  render(<ChatsView sessionId={SessionId('m-new')} useMembers={hook(members)} useSessions={hook(list)} Face={CrewFace}
    startChat={startChat} openSession={openSession} t={t} />)
  expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Mail')
  expect(screen.getByText('Open now')).toBeTruthy()
  const box = screen.getByLabelText('New chat with Mail')
  fireEvent.change(box, { target: { value: '  Summarize my inbox  ' } })
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
  expect(startChat).toHaveBeenCalledWith('crew-mail', 'Summarize my inbox')
  expect((box as HTMLTextAreaElement).value).toBe('')
  fireEvent.click(screen.getByText('Old triage'))
  expect(openSession).toHaveBeenCalledWith('m-old')
  fireEvent.click(screen.getByRole('radio', { name: 'Code' }))
  expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Code')
  expect(screen.getByText('No chats with Code yet. Start one above.')).toBeTruthy()
})
