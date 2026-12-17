/** The Crew hub: one page for the whole crew, with a tab per section that the crew packages register. */
import type { ComponentType } from 'react'
import { IconUsersOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { CrewFaceProps } from '@deepseek-ai/dsh-crew-faces/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { CrewMemberState } from '../roster.ts'
import { activeId, type HubEntry } from './hub.ts'
import { MemberFace } from './MemberFace.tsx'
import { StatusSummary } from './StatusSummary.tsx'
import type {} from './index.ts'
import css from './CrewHub.module.css'

/** What the hub reads and does. */
export interface CrewHubInjected {
  hooks: {
    sections: HostObservable<readonly HubEntry[]>
    selected: HostObservable<string | undefined>
    members: HostObservable<readonly CrewMemberState[]>
  }
  Face: ComponentType<CrewFaceProps>
  /** Show one section. */
  select: (id: string) => void
}

type Props = InjectFace<CrewHubInjected> & PropsLocale<'crew'> & PropsRenderSlots<'crew.hub.section'>

/**
 * Draw the header with the crew at a glance, the section tabs, then the selected section.
 * @param props - sections, selection, members and the slot renderer.
 * @returns the page.
 */
export function CrewHub({ useSections, useSelected, useMembers, Face, select, renderSlot, t }: Props) {
  const sections = useSections(value => value)
  const members = useMembers(value => value)
  const active = activeId(sections, useSelected(value => value))
  return (
    <div className={css.hub}>
      <header className={css.header}>
        <div className={css.titleRow}>
          <h1 className={css.title}>{t('hub.title')}</h1>
          <StatusSummary members={members} t={t} />
          <span className={css.grow} />
          <div className={css.faces} aria-hidden="true">
            {members.slice(0, 8).map(member => <MemberFace key={member.id} Face={Face} member={member} size={24} />)}
          </div>
        </div>
        <nav className={css.tabs} role="tablist" aria-label={t('hub.sections')}>
          {sections.map(section => (
            <button key={section.id} type="button" role="tab" id={`crew-hub-tab-${section.id}`} aria-controls="crew-hub-panel"
              aria-selected={section.id === active} tabIndex={section.id === active ? 0 : -1} className={css.tab}
              onClick={() => { select(section.id) }}
              onKeyDown={(event) => {
                const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
                if (step === 0) return
                const index = sections.findIndex(entry => entry.id === active)
                const next = sections[(index + step + sections.length) % sections.length]
                if (next === undefined) return
                select(next.id)
                document.getElementById(`crew-hub-tab-${next.id}`)?.focus()
              }}>
              {section.label}
            </button>
          ))}
        </nav>
      </header>
      <div id="crew-hub-panel" role="tabpanel" className={css.body}
        {...active === undefined ? {} : { 'aria-labelledby': `crew-hub-tab-${active}` }}>
        {active !== undefined && renderSlot('crew.hub.section', {}, { only: active })}
      </div>
    </div>
  )
}

/**
 * Sidebar glyph for the hub; the sidebar owns the accessible label.
 * @param props - the sidebar's icon share.
 * @returns the people glyph.
 */
export function CrewHubIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconUsersOutlineRegular size={size} />
}
