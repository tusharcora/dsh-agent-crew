/** Settings → Trading: Alpaca keys and feed, live risk limits, and the user's trading controls. */
import { useState } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SettingsFieldState, SettingsFormActions, SettingsFormShell } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { DeskSnapshot } from '@deepseek-ai/dsh-experimental-trading-gateway/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { Translate } from '../chart/model.ts'
import { share } from '../format.ts'
import type { KeysState } from '../keys.ts'
import type { NS, TradingKey } from '../locales.ts'
import { FlattenConfirm, type Notice, NoticeLine, outcomeNotice } from '../panel/Confirm.tsx'
import type { ControlOutcome, PanelControls } from '../panel/face.ts'
import { KeysForm } from '../panel/KeysForm.tsx'
import { type AlpacaState, LIMIT_FIELDS, type LimitField, type LimitsState, MAX_DRIFT } from './settings-controller.ts'
import css from './Settings.module.css'

/** The section registration's inject face. */
export interface TradingSettingsInjected {
  /** The two forms, the Alpaca keys, and the account desk (for the effective mode and the venue status). */
  readonly hooks: {
    readonly limits: HostObservable<LimitsState>
    readonly alpaca: HostObservable<AlpacaState>
    readonly keys: HostObservable<KeysState>
    readonly desk: HostObservable<DeskSnapshot | undefined>
  }
  /** The limits form's actions. */
  readonly limitsActions: SettingsFormActions
  /** The Alpaca form's actions. */
  readonly alpacaActions: SettingsFormActions
  /** Write the Alpaca keys through the credentials Remote; resolves whether both are configured afterwards. */
  readonly saveKeys: (keyId: string, secret: string) => Promise<boolean>
  /** Halt, Resume, and Cancel all & flatten through the gateway. */
  readonly controls: PanelControls
}

/** Full props of the section. */
export type TradingSettingsProps = PropsRuntime<'settings.section'> & PropsLocale<typeof NS> & InjectFace<TradingSettingsInjected>

/** Plain inputs of the section view. */
export interface SettingsViewProps {
  readonly t: Translate
  readonly limits: LimitsState
  readonly alpaca: AlpacaState
  readonly keys: KeysState
  /** The account desk; `undefined` until its first snapshot, when the mode and status are not known yet. */
  readonly desk: DeskSnapshot | undefined
  readonly limitsActions: SettingsFormActions
  readonly alpacaActions: SettingsFormActions
  readonly saveKeys: (keyId: string, secret: string) => Promise<boolean>
  readonly controls: PanelControls
}

const LABELS: Readonly<Record<LimitField, TradingKey>> = {
  maxOrderNotional: 'settings.maxOrderNotional', maxPositionPct: 'settings.maxPositionPct', dailyLossPct: 'settings.dailyLossPct',
  maxOrdersPerDay: 'settings.maxOrdersPerDay', driftTolerance: 'settings.driftTolerance', staleQuoteMs: 'settings.staleQuoteSeconds',
  allowlist: 'settings.allowlist', denylist: 'settings.denylist',
}
const LISTS: ReadonlySet<LimitField> = new Set(['allowlist', 'denylist'])

/** What an invalid draft of each field shows: the bound the field's spec (and the executor) enforces. */
function invalidText(name: LimitField, t: Translate): string {
  switch (name) {
    case 'maxOrderNotional':
    case 'staleQuoteMs':
      return t('settings.nonNegative')
    case 'maxOrdersPerDay':
      return t('settings.wholeNumber')
    case 'maxPositionPct':
    case 'dailyLossPct':
      return t('settings.percentRange', { max: share(1) })
    case 'driftTolerance':
      return t('settings.driftMax', { max: share(MAX_DRIFT) })
    case 'allowlist':
    case 'denylist':
      return t('settings.invalid')
    /* v8 ignore next -- closed-union exhaustiveness guard */
    default: return assertNever(name, 'LimitField')
  }
}
const FIXED_OFF = ['settings.allowShort', 'settings.allowMargin'] as const

/**
 * Read the section's hooks and render the view.
 * @param props - the section's runtime, inject face, and copy.
 * @returns the section.
 */
export function TradingSettings(props: TradingSettingsProps) {
  return (
    <SettingsView t={props.t} limits={props.useLimits(value => value)} alpaca={props.useAlpaca(value => value)}
      keys={props.useKeys(value => value)} desk={props.useDesk(value => value)} limitsActions={props.limitsActions}
      alpacaActions={props.alpacaActions} saveKeys={props.saveKeys} controls={props.controls} />
  )
}

function SaveRow({ form, actions, t }: { readonly form: SettingsFormShell; readonly actions: SettingsFormActions; readonly t: Translate }) {
  return (
    <div className={css.actions}>
      {form.failed ? <span role="alert" className={css.invalid}>{t('settings.failed')}</span> : null}
      <Button variant="outline" size="sm" disabled={!form.dirty || form.saving} onClick={actions.discard}>{t('settings.discard')}</Button>
      <Button variant="primary" size="sm" disabled={!form.dirty || form.invalid || form.saving || !form.writable}
        onClick={actions.save}>
        {t(form.saving ? 'settings.saving' : 'settings.save')}
      </Button>
    </div>
  )
}

function LimitRow({ name, state, edit, disabled, t }: {
  readonly name: LimitField
  readonly state: SettingsFieldState
  readonly edit: SettingsFormActions['edit']
  readonly disabled: boolean
  readonly t: Translate
}) {
  const label = t(LABELS[name])
  const list = LISTS.has(name)
  return (
    <label className={css.field}>
      <span>{label}</span>
      <Input value={state.text} aria-label={label} aria-invalid={state.invalid} inputMode={list ? 'text' : 'decimal'}
        placeholder={list ? t('settings.listPlaceholder') : undefined} disabled={disabled}
        onChange={(event) => { edit(name, event.target.value) }} />
      {state.invalid ? <span className={css.invalid}>{invalidText(name, t)}</span> : null}
    </label>
  )
}

function AlpacaGroup({ alpaca, keys, desk, actions, saveKeys, t }: {
  readonly alpaca: AlpacaState
  readonly keys: KeysState
  readonly desk: DeskSnapshot | undefined
  readonly actions: SettingsFormActions
  readonly saveKeys: SettingsViewProps['saveKeys']
  readonly t: Translate
}) {
  return (
    <section className={css.group} aria-label={t('settings.alpaca')}>
      <h3>{t('settings.alpaca')}</h3>
      {/* The venue's effective mode; the configured one can differ, so nothing shows until the desk reports it. */}
      {desk === undefined ? null : <p>{t('settings.mode', { mode: t(desk.mode === 'live' ? 'mode.live' : 'mode.paper') })}</p>}
      <p className={css.muted}>{t('settings.liveNote')}</p>
      <KeysForm state={keys} save={saveKeys} t={t} />
      <label className={css.field}>
        <span>{t('settings.feed')}</span>
        <select aria-label={t('settings.feed')} value={alpaca.feed.text} disabled={!alpaca.writable}
          onChange={(event) => { actions.edit('feed', event.target.value) }}>
          <option value="iex">{t('settings.feedIex')}</option>
          <option value="sip">{t('settings.feedSip')}</option>
        </select>
      </label>
      <SaveRow form={alpaca} actions={actions} t={t} />
    </section>
  )
}

function LimitsGroup({ limits, actions, t }: {
  readonly limits: LimitsState
  readonly actions: SettingsFormActions
  readonly t: Translate
}) {
  return (
    <section className={css.group} aria-label={t('settings.limits')}>
      <h3>{t('settings.limits')}</h3>
      {LIMIT_FIELDS.map(name => (
        <LimitRow key={name} name={name} state={limits.fields[name]} edit={actions.edit} disabled={!limits.writable} t={t} />
      ))}
      {/* trading-alpaca refuses short sales and margin at the broker; these rows state that and offer no control. */}
      {FIXED_OFF.map(key => (
        <div key={key} className={css.field}><span>{t(key)}</span><span className={css.muted}>{t('settings.enforcedOff')}</span></div>
      ))}
      <SaveRow form={limits} actions={actions} t={t} />
      <p className={css.muted}>{t('settings.reduceNote')}</p>
    </section>
  )
}

/**
 * Each form shows once the Host serves it; the controls show always and report the gateway's refusals.
 * @param props - both forms, the keys, the desk, actions, controls, and copy.
 * @returns the section body.
 */
export function SettingsView(props: SettingsViewProps) {
  const { t, limits, alpaca, desk, controls } = props
  const [confirming, setConfirming] = useState(false)
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState<Notice | undefined>(undefined)
  const run = (control: () => Promise<ControlOutcome>): void => {
    setPending(true)
    void control().then((outcome) => {
      setPending(false)
      setNotice(outcomeNotice(outcome))
    })
  }
  return (
    <div className={css.section}>
      {alpaca.available
        ? <AlpacaGroup alpaca={alpaca} keys={props.keys} desk={desk} actions={props.alpacaActions} saveKeys={props.saveKeys} t={t} />
        : null}
      {limits.available ? <LimitsGroup limits={limits} actions={props.limitsActions} t={t} /> : null}
      <section className={css.group} aria-label={t('settings.control')}>
        <h3>{t('settings.control')}</h3>
        {desk === undefined ? null : <p>{t('settings.status', { status: t(`venueStatus.${desk.status}`) })}</p>}
        <div className={css.actions}>
          {desk?.status === 'halted'
            ? <Button variant="primary" size="sm" disabled={pending} onClick={() => { run(() => controls.resume()) }}>
              {t('action.resume')}</Button>
            : <Button variant="outline" size="sm" disabled={pending} onClick={() => { run(() => controls.halt()) }}>
              {t('action.halt')}</Button>}
          <Button variant="outline" size="sm" onClick={() => { setConfirming(true) }}>{t('action.flatten')}</Button>
        </div>
        <NoticeLine notice={notice} />
      </section>
      {confirming ? (
        <FlattenConfirm flatten={() => controls.flatten()} t={t} onCancel={() => { setConfirming(false) }}
          onDone={(next) => { setConfirming(false); setNotice(next) }} />
      ) : null}
    </div>
  )
}
