/** Right-panel Crew tab: each member's face, name, live status, chat and edit buttons, and adding a member. */
import { useEffect, useState, type ComponentType } from 'react'
import { Button, IconPlusOutlineRegular, Tag, type TagTone } from '@deepseek-ai/dsh-client-ui-primitives'
import type { CrewFaceProps } from '@deepseek-ai/dsh-crew-faces/client'
import type { CrewMember } from '@deepseek-ai/dsh-crew-roster/types'
import type { HostObservable, InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { CrewMemberId, CrewMemberState, CrewStatus } from '../roster.ts'
import type { RosterView } from './crew-roster.ts'
import { MemberEditor, newMember } from './MemberEditor.tsx'
import { MemberFace } from './MemberFace.tsx'
import { availableTemplates, fromTemplate } from './gallery.ts'
import { routinesIn, type RoutineDraft } from './routines.ts'
import type { ScheduleCatalogEntry } from '@deepseek-ai/dsh-schedule/client'
import type {} from './index.ts'
import css from './CrewPanel.module.css'

/** Status tag tone; the tag's text carries the meaning, so colour is never the only signal. */
const TONE: Readonly<Record<CrewStatus, TagTone>> = { working: 'info', 'needs-you': 'warning', idle: 'quiet' }

/** What the panel reads and does, without the roster service in the component. */
export interface CrewPanelInjected {
  hooks: {
    members: HostObservable<readonly CrewMemberState[]>
    roster: HostObservable<RosterView>
    /** A member another surface asked to edit; `''` asks for a new member. */
    editRequest: HostObservable<CrewMemberId | undefined>
    /** The Host's schedule catalog; undefined while unreachable, which hides Routines. */
    routines: HostObservable<readonly ScheduleCatalogEntry[] | undefined>
  }
  /** Mark the edit request handled. */
  clearEditRequest: () => void
  /** Face component from `ctx.crewFaces`. */
  Face: ComponentType<CrewFaceProps>
  /**
   * Open the member's own chat, creating it when the member has none.
   * @param id - member id.
   * @returns whether a chat opened.
   */
  openChat: (id: CrewMemberId) => Promise<boolean>
  /** Add a member (empty id) or save one; resolves the saved record or the message to show. */
  saveMember: (member: CrewMember) => Promise<{ readonly saved: CrewMember } | { readonly message: string }>
  /** Remove a member; resolves undefined once removed, or the message to show. */
  removeMember: (id: CrewMemberId) => Promise<string | undefined>
  /** Add a routine to a member; resolves undefined once added, or the message to show. */
  addRoutine: (id: CrewMemberId, draft: RoutineDraft) => Promise<string | undefined>
  /** Delete a routine; resolves undefined once deleted, or the message to show. */
  removeRoutine: (id: string) => Promise<string | undefined>
}

/**
 * Draw the roster as a list, or the editor for one member; the status chip carries text, so colour is never the only signal.
 * @param props - roster hooks, face component, chat and edit actions and the `crew` translator.
 * @returns the panel body.
 */
export function CrewPanel(props: InjectFace<CrewPanelInjected> & PropsLocale<'crew'>) {
  const {
    useMembers, useRoster, useEditRequest, useRoutines, clearEditRequest, openChat, saveMember, removeMember, addRoutine, removeRoutine,
    Face, t,
  } = props
  const catalog = useRoutines(value => value)
  const members = useMembers(value => value)
  const roster = useRoster(value => value)
  const request = useEditRequest(value => value)
  const [editing, setEditing] = useState<CrewMember | undefined>()
  useEffect(() => {
    if (request === undefined || !roster.loaded) return
    setEditing(request === '' ? newMember(roster.records) : roster.records.find(record => record.id === request))
    clearEditRequest()
  }, [request, roster, clearEditRequest])
  const gallery = availableTemplates(roster.records)
  if (editing !== undefined) {
    return (
      <MemberEditor key={editing.id} initial={editing} title={members.find(member => member.id === editing.id)?.name ?? editing.name}
        connections={roster.connections} Face={Face} save={saveMember} remove={removeMember} t={t}
        {...editing.id === '' || catalog === undefined ? {} : {
          routines: routinesIn(catalog, new Set(members.find(member => member.id === editing.id)?.sessions ?? [])),
          addRoutine: (draft: RoutineDraft) => addRoutine(editing.id, draft), removeRoutine,
        }}
        close={() => { setEditing(undefined) }} />
    )
  }
  return (
    <>
      <section className={css.section} aria-label={t('panel.list')}>
        <div className={css.sectionHead}>
          <h2 className={css.sectionTitle}>{t('panel.team')}</h2>
          <span className={css.count}>{t('panel.count', { count: String(members.length) })}</span>
          <span className={css.grow} />
          {roster.loaded && <Button variant="primary" size="sm" icon={<IconPlusOutlineRegular size={14} />}
            onClick={() => { setEditing(newMember(roster.records)) }}>{t('edit.addTitle')}</Button>}
        </div>
        {roster.failed && <p className={css.hint} role="alert">{t('edit.unreachable')}</p>}
        <ul className={css.grid}>
          {members.map((member) => {
            const record = roster.records.find(entry => entry.id === member.id)
            return (
              <li key={member.id} className={css.card} data-status={member.status}>
                <div className={css.cardHead}>
                  <MemberFace Face={Face} member={member} size={40} label={member.name} />
                  <div className={css.text}>
                    <span className={css.name}>{member.name}</span>
                    <span className={css.meta}>
                      {member.sessions.length > 0 && <span>{member.sessions.length === 1
                        ? t('panel.sessionsOne') : t('panel.sessions', { count: String(member.sessions.length) })}</span>}
                      {record?.createdBy !== undefined && <span>{t('panel.addedBy', {
                        name: members.find(entry => entry.id === record.createdBy)?.name ?? t('panel.anAgent'),
                      })}</span>}
                    </span>
                  </div>
                  <Tag tone={TONE[member.status]}>{t(`status.${member.status}`)}</Tag>
                </div>
                {record !== undefined && record.description !== '' && <p className={css.description}>{record.description}</p>}
                <div className={css.cardActions}>
                  {record !== undefined && <Button variant="ghost" size="sm" aria-label={t('edit.editLabel', { name: member.name })}
                    onClick={() => { setEditing(record) }}>{t('edit.edit')}</Button>}
                  <Button variant="outline" size="sm" aria-label={t('panel.startLabel', { name: member.name })} onClick={() => { void openChat(member.id) }}>
                    {t('panel.start')}
                  </Button>
                </div>
              </li>
            )
          })}
        </ul>
      </section>
      {roster.loaded && gallery.length > 0 && (
        <section className={css.section} aria-label={t('gallery.title')}>
          <div className={css.sectionHead}>
            <h2 className={css.sectionTitle}>{t('gallery.title')}</h2>
          </div>
          <p className={css.hint}>{t('gallery.hint')}</p>
          <ul className={css.grid}>
            {gallery.map(template => (
              <li key={template.key} className={css.template}>
                <Face agentId={`crew-gallery-${template.key}`} design={{ body: template.body, color: '#C9CDD6' }} size={32} />
                <div className={css.text}>
                  <span className={css.templateName}>{t(`gallery.${template.key}.name`)}</span>
                  <span className={css.meta}>{t(`gallery.${template.key}.description`)}</span>
                </div>
                <Button variant="outline" size="sm" aria-label={t('gallery.addLabel', { name: t(`gallery.${template.key}.name`) })}
                  onClick={() => { setEditing(fromTemplate(template, roster.records)) }}>{t('gallery.add')}</Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}
