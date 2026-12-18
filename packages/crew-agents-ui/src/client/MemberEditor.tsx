/** Add or edit one crew member: name, role, instructions, face, abilities and connections; remove after a confirmation. */
import { useId, useState, type ComponentType } from 'react'
import { Button, Input, SegmentedControl, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { CrewFaceProps } from '@deepseek-ai/dsh-crew-faces/client'
import type { ConnectionChoice, CrewMember, FileAccess, MemberBody } from '@deepseek-ai/dsh-crew-roster/types'
import type {} from './index.ts'
import { RoutinesSection } from './RoutinesSection.tsx'
import type { Routine, RoutineDraft } from './routines.ts'
import css from './MemberEditor.module.css'

/** The Input primitive's layout class; CSS-module lookups are typed `string | undefined`. */
const CONTROL = css.control ?? ''

const BODIES: readonly MemberBody[] = ['orb', 'block', 'drop', 'bean']
const FILES: readonly FileAccess[] = ['none', 'read', 'write']

/** A new member's starting record; the Host assigns its id on save. */
export const NEW_MEMBER: CrewMember = {
  id: '', name: '', description: '', persona: '', order: 0, connections: [],
  face: { body: 'orb', color: '#4D6BFE' }, abilities: { files: 'none', shell: false, web: true, schedule: false },
}

/** Tones offered in the editor, the default first. */
const TONES = ['plain', 'direct', 'witty'] as const

/** Face colours offered to new members, the shipped crew's first. */
const PALETTE = ['#4D6BFE', '#E8B4A0', '#A8C7A1', '#C9B6E4', '#F2D16B', '#0B0B0C', '#F28C6B', '#6BC5D2', '#B58BE0', '#8FBF5A']

/**
 * A new member's starting record, in the first palette colour no member wears yet.
 * @param crew - the current members.
 * @returns the blank record.
 */
export function newMember(crew: readonly Pick<CrewMember, 'face'>[]): CrewMember {
  const used = new Set(crew.map(member => member.face.color.toLowerCase()))
  const color = PALETTE.find(entry => !used.has(entry.toLowerCase())) ?? NEW_MEMBER.face.color
  return { ...NEW_MEMBER, face: { ...NEW_MEMBER.face, color } }
}

/** Props of {@link MemberEditor}. */
export interface MemberEditorProps extends PropsLocale<'crew'> {
  readonly initial: CrewMember
  /** Display name of the member being edited, translated for a shipped member. */
  readonly title: string
  readonly connections: readonly ConnectionChoice[]
  readonly Face: ComponentType<CrewFaceProps>
  readonly save: (member: CrewMember) => Promise<{ readonly saved: CrewMember } | { readonly message: string }>
  readonly remove: (id: string) => Promise<string | undefined>
  readonly close: () => void
  /** A saved member's routines; absent for a new member or without the schedule service. */
  readonly routines?: readonly Routine[]
  readonly addRoutine?: (draft: RoutineDraft) => Promise<string | undefined>
  readonly removeRoutine?: (id: string) => Promise<string | undefined>
}

/**
 * Render the form. The lead's abilities and connections are fixed, so it shows only who it is.
 * @param props - the record, connection choices, face component, actions and copy.
 * @returns the editor.
 */
export function MemberEditor(props: MemberEditorProps) {
  const { initial, title, connections, Face, save, remove, close, routines, addRoutine, removeRoutine, t } = props
  const [draft, setDraft] = useState(initial)
  const [message, setMessage] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const base = useId()
  const isNew = initial.id === ''
  const edit = (patch: Partial<CrewMember>) => { setDraft({ ...draft, ...patch }) }
  const abilities = (patch: Partial<CrewMember['abilities']>) => { edit({ abilities: { ...draft.abilities, ...patch } }) }
  const run = async (action: () => Promise<string | undefined>) => {
    setBusy(true)
    const failure = await action()
    setBusy(false)
    if (failure === undefined) close()
    else setMessage(failure)
  }
  const onSave = () => run(async () => {
    const result = await save(draft)
    return 'message' in result ? result.message : undefined
  })
  return (
    <>
      <form className={css.editor} aria-label={isNew ? t('edit.addTitle') : t('edit.title', { name: title })}
        onSubmit={(event) => { event.preventDefault(); void onSave() }}>
        <div className={css.head}>
          <Button size="sm" variant="ghost" type="button" onClick={close}>{t('edit.back')}</Button>
          <Face agentId={draft.id === '' ? 'crew-new' : draft.id} design={draft.face} size={44} />
          <h3 className={css.title}>{isNew ? t('edit.addTitle') : t('edit.title', { name: title })}</h3>
        </div>
        <label className={css.field}>{t('edit.name')}
          <Input className={CONTROL} value={draft.name} maxLength={40} required
            onChange={(event) => { edit({ name: event.target.value }) }} />
        </label>
        <div className={css.field}>
          <label className={css.field}>{t('edit.description')}
            <Input className={CONTROL} value={draft.description} maxLength={200} aria-describedby={`${base}-description`}
              onChange={(event) => { edit({ description: event.target.value }) }} />
          </label>
          <span id={`${base}-description`} className={css.hint}>{t('edit.descriptionHint')}</span>
        </div>
        <div className={css.field}>
          <label className={css.field}>{t('edit.persona')}
            <textarea className={css.textarea} rows={6} value={draft.persona} required aria-describedby={`${base}-persona`}
              onChange={(event) => { edit({ persona: event.target.value }) }} />
          </label>
          <span id={`${base}-persona`} className={css.hint}>{t('edit.personaHint', { token: '{{model}}' })}</span>
        </div>
        <fieldset className={css.group}>
          <legend className={css.legend}>{t('edit.personality')}</legend>
          <div className={css.bodies} role="radiogroup" aria-label={t('edit.tone')}>
            {TONES.map(tone => (
              <label key={tone} className={css.check}>
                <input type="radio" name={`${base}-tone`} value={tone} checked={(draft.tone ?? 'plain') === tone}
                  onChange={() => {
                    const { tone: _previous, ...rest } = draft
                    setDraft(tone === 'plain' ? rest : { ...rest, tone })
                  }} />
                {t(`edit.tone.${tone}`)}
              </label>
            ))}
          </div>
          <span className={css.hint}>{t(`edit.toneHint.${draft.tone ?? 'plain'}`)}</span>
          <label className={css.field}>{t('edit.backstory')}
            <textarea className={css.textarea} rows={3} value={draft.backstory ?? ''} maxLength={600} aria-describedby={`${base}-backstory`}
              onChange={(event) => {
                const { backstory: _previous, ...rest } = draft
                setDraft(event.target.value === '' ? rest : { ...rest, backstory: event.target.value })
              }} />
          </label>
          <span id={`${base}-backstory`} className={css.hint}>{t('edit.backstoryHint')}</span>
        </fieldset>
        <div className={css.field}>
          <label className={css.field}>{t('edit.budget')}
            <Input className={CONTROL} type="number" min={0} max={1000} step={1} inputMode="numeric" value={draft.maxToolCalls ?? 0}
              aria-describedby={`${base}-budget`}
              onChange={(event) => {
                const { maxToolCalls: _previous, ...rest } = draft
                const value = Math.max(0, Math.trunc(Number(event.target.value) || 0))
                setDraft(value === 0 ? rest : { ...rest, maxToolCalls: value })
              }} />
          </label>
          <span id={`${base}-budget`} className={css.hint}>{t('edit.budgetHint')}</span>
        </div>
        <fieldset className={css.group}>
          <legend className={css.legend}>{t('edit.face')}</legend>
          <div className={css.bodies}>
            {BODIES.map(body => (
              <label key={body} className={css.body}>
                <input type="radio" name={`${base}-body`} value={body} checked={draft.face.body === body}
                  onChange={() => { edit({ face: { ...draft.face, body } }) }} />
                <Face agentId={`${base}-${body}`} design={{ body, color: draft.face.color }} size={28} />
                <span>{t(`edit.body.${body}`)}</span>
              </label>
            ))}
          </div>
          <label className={css.check}>
            <input type="color" className={css.color} value={draft.face.color} onChange={(event) => { edit({ face: { ...draft.face, color: event.target.value } }) }} />
            {t('edit.color')}
          </label>
        </fieldset>
        {draft.lead !== true && <>
          <fieldset className={css.group}>
            <legend className={css.legend}>{t('edit.abilities')}</legend>
            <div className={css.field}>
              <span id={`${base}-files`}>{t('edit.files')}</span>
              <SegmentedControl id={`${base}-files-control`} label={t('edit.files')} value={draft.abilities.files}
                options={FILES.map(value => ({ value, label: t(`edit.files.${value}`) }))}
                onChange={(files) => { abilities({ files }) }} />
            </div>
            {(['shell', 'web', 'schedule'] as const).map(key => (
              <div key={key} className={css.toggle}>
                <span>{t(`edit.${key}`)}</span>
                <Switch label={t(`edit.${key}`)} checked={draft.abilities[key]} onChange={(next) => { abilities({ [key]: next }) }} />
              </div>
            ))}
          </fieldset>
          <fieldset className={css.group}>
            <legend className={css.legend}>{t('edit.connections')}</legend>
            {connections.map((choice) => {
              const label = choice.available ? choice.label : t('edit.connectionOff', { name: choice.label })
              return (
                <div key={choice.id} className={css.toggle} data-disabled={!choice.available}>
                  <span>{label}</span>
                  <Switch label={label} checked={draft.connections.includes(choice.id)} disabled={!choice.available}
                    onChange={(next) => {
                      const others = draft.connections.filter(id => id !== choice.id)
                      edit({ connections: next ? [...others, choice.id] : others })
                    }} />
                </div>
              )
            })}
          </fieldset>
        </>}
        <div className={css.actions}>
          {!isNew && draft.lead !== true && !confirming
          && <Button size="sm" variant="ghost" type="button" onClick={() => { setConfirming(true) }}>{t('edit.remove')}</Button>}
          <span className={css.grow} />
          <Button size="sm" variant="outline" type="button" onClick={close}>{t('edit.cancel')}</Button>
          <Button size="sm" variant="primary" type="submit" disabled={busy}>{isNew ? t('edit.add') : t('edit.save')}</Button>
        </div>
        {confirming && (
          <div className={css.confirm} role="group" aria-label={t('edit.removeAsk', { name: title })}>
            <span>{t('edit.removeAsk', { name: title })}</span>
            <Button size="sm" variant="primary" type="button" disabled={busy} onClick={() => { void run(() => remove(initial.id)) }}>
              {t('edit.removeConfirm')}
            </Button>
            <Button size="sm" variant="ghost" type="button" onClick={() => { setConfirming(false) }}>{t('edit.keep')}</Button>
          </div>
        )}
        <p className={css.message} role="status">{message}</p>
      </form>
      {routines !== undefined && addRoutine !== undefined && removeRoutine !== undefined
      && <RoutinesSection routines={routines} add={addRoutine} remove={removeRoutine} t={t} />}
    </>
  )
}
