/**
 * The "Chats" conversation view: pick a crew member, start a new chat with them from one box, and reopen their earlier
 * chats from the history below.
 */
import { useState, type ComponentType, type KeyboardEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { CrewFaceProps } from '@deepseek-ai/dsh-crew-faces/client'
import type { HostObservable, InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { CrewMemberId, CrewMemberState } from '../roster.ts'
import { MemberFace } from './MemberFace.tsx'
import type {} from './index.ts'
import css from './ChatsView.module.css'

/** What the view reads besides the Session id. */
export interface ChatsViewInjected {
  hooks: {
    members: HostObservable<readonly CrewMemberState[]>
    sessions: HostObservable<SessionListState>
  }
  Face: ComponentType<CrewFaceProps>
  /**
   * Create a chat with the member, open it, and send the first message.
   * @param id - member id.
   * @param text - first message.
   * @returns whether the chat started.
   */
  startChat: (id: CrewMemberId, text: string) => Promise<boolean>
  /**
   * Open one of the member's chats.
   * @param sessionId - the chat.
   */
  openSession: (sessionId: SessionId) => void
}

type Props = { readonly sessionId: SessionId } & InjectFace<ChatsViewInjected> & PropsLocale<'crew'>

/** One row of a member's history. */
export interface HistoryRow {
  readonly id: SessionId
  readonly title: string
  readonly updatedAt: number
  readonly running: boolean
}

/** Rows shown before "Show all". */
const HISTORY_PREVIEW = 8

/**
 * A member's chats, newest first, leaving out subagent runs.
 * @param member - the member.
 * @param list - the Session list.
 * @returns history rows.
 */
export function historyOf(member: Pick<CrewMemberState, 'sessions'>, list: SessionListState): readonly HistoryRow[] {
  return member.sessions.flatMap((id) => {
    const summary = list.byId[id]
    if (summary === undefined || summary.origin === 'subagent') return []
    return [{ id, title: summary.displayTitle, updatedAt: summary.updatedAt, running: summary.running }]
  }).sort((left, right) => right.updatedAt - left.updatedAt)
}

/**
 * A short relative time: "just now", "5m", "3h", "2d", or the date.
 * @param time - Unix epoch milliseconds.
 * @param now - current time.
 * @returns the label.
 */
export function ago(time: number, now = Date.now()): string {
  const minutes = Math.floor((now - time) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${String(minutes)}m`
  if (minutes < 24 * 60) return `${String(Math.floor(minutes / 60))}h`
  if (minutes < 7 * 24 * 60) return `${String(Math.floor(minutes / (24 * 60)))}d`
  return new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/**
 * Render the view.
 * @param props - Session id, roster and list hooks, actions and copy.
 * @returns the view.
 */
export function ChatsView({ sessionId, useMembers, useSessions, Face, startChat, openSession, t }: Props) {
  const members = useMembers(value => value)
  const list = useSessions(value => value)
  const own = members.find(member => member.sessions.includes(sessionId))
  const [picked, setPicked] = useState<CrewMemberId | undefined>(undefined)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const member = members.find(entry => entry.id === picked) ?? own ?? members[0]
  if (member === undefined) return <div className={css.root}><p className={css.empty}>{t('chats.noCrew')}</p></div>

  const history = historyOf(member, list)
  const shown = showAll ? history : history.slice(0, HISTORY_PREVIEW)
  const send = (): void => {
    const text = draft.trim()
    if (text === '' || sending) return
    setSending(true)
    setFailed(false)
    void startChat(member.id, text).then((ok) => {
      setSending(false)
      if (ok) setDraft('')
      else setFailed(true)
    })
  }
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      send()
    }
  }
  const choose = (id: CrewMemberId): void => {
    setPicked(id)
    setShowAll(false)
    setFailed(false)
  }

  return (
    <div className={css.root}>
      <div className={css.column}>
        <div className={css.switcher} role="radiogroup" aria-label={t('chats.pick')}>
          {members.map(entry => (
            <button key={entry.id} type="button" role="radio" aria-checked={entry.id === member.id}
              className={css.switch} data-selected={entry.id === member.id} title={entry.name}
              onClick={() => { choose(entry.id) }}>
              <MemberFace Face={Face} member={entry} size={28} label={entry.name} />
            </button>
          ))}
        </div>

        <section className={css.hero} aria-live="polite">
          <div className={css.face} data-status={member.status}>
            <MemberFace Face={Face} member={member} size={96} />
          </div>
          <h2 className={css.name}>{member.name}</h2>
          <p className={css.status} data-status={member.status}>{t(`status.${member.status}`)}</p>
        </section>

        <form className={css.composer} data-busy={sending}
          onSubmit={(event) => { event.preventDefault(); send() }}>
          <label className={css.label} htmlFor="crew-chats-new">{t('chats.new', { name: member.name })}</label>
          <textarea id="crew-chats-new" className={css.input} rows={3} value={draft} disabled={sending}
            placeholder={t('chats.placeholder', { name: member.name })}
            onChange={(event) => { setDraft(event.target.value) }} onKeyDown={onKey} />
          <div className={css.actions}>
            <span className={css.hint}>{failed ? t('chats.failed') : t('chats.hint')}</span>
            <Button type="submit" size="sm" disabled={sending || draft.trim() === ''}>
              {sending ? t('chats.starting') : t('chats.start')}
            </Button>
          </div>
        </form>

        <section className={css.history} aria-label={t('chats.history', { name: member.name })}>
          <h3 className={css.heading}>
            {t('chats.history', { name: member.name })}
            {history.length > 0 && <span className={css.count}>{history.length}</span>}
          </h3>
          {history.length === 0
            ? <p className={css.empty}>{t('chats.none', { name: member.name })}</p>
            : (
                <ul className={css.list}>
                  {shown.map(row => (
                    <li key={row.id}>
                      <button type="button" className={css.row} data-current={row.id === sessionId}
                        onClick={() => { openSession(row.id) }}>
                        <span className={css.dot} data-running={row.running} aria-hidden="true" />
                        <span className={css.title}>{row.title}</span>
                        <span className={css.when}>{row.id === sessionId ? t('chats.current') : ago(row.updatedAt)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
          {history.length > HISTORY_PREVIEW && (
            <button type="button" className={css.more} onClick={() => { setShowAll(!showAll) }}>
              {showAll ? t('chats.fewer') : t('chats.all', { count: String(history.length) })}
            </button>
          )}
        </section>
      </div>
    </div>
  )
}
