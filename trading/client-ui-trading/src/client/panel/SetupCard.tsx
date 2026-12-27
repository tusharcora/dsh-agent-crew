/** The setup card shown while the Alpaca keys are missing; it embeds the keys form. */
import type { Translate } from '../chart/model.ts'
import type { KeysState } from '../keys.ts'
import { KeysForm } from './KeysForm.tsx'
import css from './Panel.module.css'

/** Setup card props. */
export interface SetupCardProps {
  readonly state: KeysState
  /** Writes the typed keys; resolves whether both are configured afterwards. */
  readonly save: (keyId: string, secret: string) => Promise<boolean>
  readonly t: Translate
}

/**
 * @param props - reference state, the save callback, and copy.
 * @returns the card.
 */
export function SetupCard({ state, save, t }: SetupCardProps) {
  return (
    <section className={css.setup} aria-label={t('setup.title')}>
      <h3>{t('setup.title')}</h3>
      <p className={css.muted}>{t('setup.body')}</p>
      <KeysForm state={state} save={save} t={t} />
    </section>
  )
}
