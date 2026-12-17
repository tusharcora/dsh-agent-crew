/** Right-panel Crew tab: the crew at a glance, then one switcher over the views of this chat (Board, Handoffs, Tools, Desktop). */
import type { ComponentType } from 'react'
import { Button, SegmentedTabs, type SegmentedTab } from '@deepseek-ai/dsh-client-ui-primitives'
import type { CrewFaceProps } from '@deepseek-ai/dsh-crew-faces/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots'
import type { CrewMemberId, CrewMemberState } from '../roster.ts'
import { activeId, type HubEntry } from './hub.ts'
import { MemberFace } from './MemberFace.tsx'
import { StatusSummary } from './StatusSummary.tsx'
import type {} from './index.ts'
import css from './CrewActivity.module.css'

/** What the tab reads and does. */
export interface CrewActivityInjected {
  hooks: {
    views: HostObservable<readonly HubEntry[]>
    selected: HostObservable<string | undefined>
    members: HostObservable<readonly CrewMemberState[]>
  }
  Face: ComponentType<CrewFaceProps>
  /** Show one view. */
  select: (id: string) => void
  /** Open a member's chat. */
  openChat: (id: CrewMemberId) => Promise<boolean>
  /** Open the Crew hub page. */
  openHub: () => void
}

type Props = InjectFace<CrewActivityInjected> & PropsLocale<'crew'> & PropsRenderSlots<'crew.activity.view'>

/**
 * Draw the member strip, the view switcher and the selected view.
 * @param props - views, selection, members, actions and the slot renderer.
 * @returns the tab body.
 */
export function CrewActivity({ useViews, useSelected, useMembers, Face, select, openChat, openHub, renderSlot, t }: Props) {
  const views = useViews(value => value)
  const members = useMembers(value => value)
  const active = activeId(views, useSelected(value => value))
  const items = views.map((view): SegmentedTab => ({ value: view.id, label: view.label, id: `crew-view-${view.id}`, panelId: 'crew-view-panel' }))
  const [first, ...rest] = items
  return (
    <div className={css.tab}>
      <header className={css.header}>
        <div className={css.row}>
          <StatusSummary members={members} t={t} />
          <span className={css.grow} />
          <Button size="sm" variant="ghost" onClick={openHub}>{t('hub.manage')}</Button>
        </div>
        <ul className={css.members} aria-label={t('panel.list')}>
          {members.map(member => (
            <li key={member.id}>
              <button type="button" className={css.member} data-status={member.status}
                aria-label={t('activity.open', { name: member.name, status: t(`status.${member.status}`) })}
                title={`${member.name} · ${t(`status.${member.status}`)}`}
                onClick={() => { void openChat(member.id) }}>
                <MemberFace Face={Face} member={member} size={28} />
                <span className={css.name}>{member.name}</span>
              </button>
            </li>
          ))}
        </ul>
        {first !== undefined && active !== undefined
          && <SegmentedTabs size="sm" items={[first, ...rest]} value={active} onChange={select} label={t('activity.views')} />}
      </header>
      <div id="crew-view-panel" role="tabpanel" className={css.view}
        {...active === undefined ? {} : { 'aria-labelledby': `crew-view-${active}` }}>
        {active !== undefined && renderSlot('crew.activity.view', {}, { only: active })}
      </div>
    </div>
  )
}
