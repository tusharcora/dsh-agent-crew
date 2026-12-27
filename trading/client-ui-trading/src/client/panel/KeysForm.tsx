/** The Alpaca keys form, shared by the setup card and Settings → Trading. */
import { useState } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Translate } from '../chart/model.ts'
import type { KeysState } from '../keys.ts'
import css from './Panel.module.css'

/** Keys form props. */
export interface KeysFormProps {
  readonly state: KeysState
  /** Writes the typed keys; resolves whether both are configured afterwards. */
  readonly save: (keyId: string, secret: string) => Promise<boolean>
  readonly t: Translate
}

/**
 * Shows whether each credential reference holds a value (never the value). After any save the secret field is cleared;
 * the key id field is cleared after a successful save.
 * @param props - reference state, the save callback, and copy.
 * @returns the form.
 */
export function KeysForm({ state, save, t }: KeysFormProps) {
  const [keyId, setKeyId] = useState('')
  const [secret, setSecret] = useState('')
  return (
    <form
      className={css.keys}
      onSubmit={(event) => {
        event.preventDefault()
        void save(keyId, secret).then((ok) => {
          // The secret never stays in the field after a save attempt; the key id stays for a retry after a failure.
          setSecret('')
          if (ok) setKeyId('')
        })
      }}
    >
      <label>
        <span>{t('keys.keyId')}</span>
        <span className={state.configured.keyId ? css.up : css.muted}>
          {t(state.configured.keyId ? 'keys.set' : 'keys.missing', { ref: state.refs.keyId })}
        </span>
        <Input value={keyId} autoComplete="off" disabled={!state.writable} onChange={(event) => { setKeyId(event.target.value) }}
          aria-label={t('keys.keyId')} />
      </label>
      <label>
        <span>{t('keys.secret')}</span>
        <span className={state.configured.secret ? css.up : css.muted}>
          {t(state.configured.secret ? 'keys.set' : 'keys.missing', { ref: state.refs.secret })}
        </span>
        <Input value={secret} type="password" autoComplete="new-password" disabled={!state.writable}
          onChange={(event) => { setSecret(event.target.value) }} aria-label={t('keys.secret')} />
      </label>
      {state.writable ? null : <p className={css.warn}>{t('keys.locked', { ref: state.refs.keyId })}</p>}
      <Button type="submit" variant="primary" size="sm" disabled={state.saving || !state.writable}>
        {t(state.saving ? 'keys.saving' : 'keys.save')}
      </Button>
      {state.failed ? <p role="alert" className={css.warn}>{t('keys.failed')}</p> : null}
    </form>
  )
}
