/** The confirmation modal for the panel's exits, the Cancel all & flatten flow, and the line that reports a control's outcome. */
import { useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Translate } from '../chart/model.ts'
import type { ControlOutcome } from './face.ts'
import css from './Panel.module.css'

/** Confirmation props. */
export interface ConfirmProps {
  readonly title: string
  readonly body: string
  /** While the confirmed action runs, Confirm, Keep, and dismissal are all refused. */
  readonly busy: boolean
  readonly onConfirm: () => void
  readonly onCancel: () => void
  readonly t: Translate
}

/**
 * @param props - copy, busy flag, and the two decisions.
 * @returns the modal.
 */
export function Confirm({ title, body, busy, onConfirm, onCancel, t }: ConfirmProps) {
  return (
    <Modal open title={title} closeLabel={t('confirm.dismiss')} onClose={() => { if (!busy) onCancel() }} description={body}
      footer={(
        <>
          <Button variant="outline" disabled={busy} onClick={onCancel}>{t('confirm.keep')}</Button>
          <Button variant="primary" disabled={busy} onClick={onConfirm} data-modal-autofocus="">{t('confirm.confirm')}</Button>
        </>
      )}
    />
  )
}

/** A control's outcome as the panel states it: a polite status or an alert. */
export interface Notice { readonly kind: 'status' | 'alert'; readonly text: string }

/**
 * The notice for a control's outcome.
 * @param outcome - what the control returned.
 * @param success - the line to show on success; without one a success clears the notice.
 * @returns the notice, or undefined for nothing to show.
 */
export function outcomeNotice(outcome: ControlOutcome, success?: string): Notice | undefined {
  if (!outcome.ok) return { kind: 'alert', text: outcome.message }
  return success === undefined ? undefined : { kind: 'status', text: success }
}

/**
 * @param props - the notice to show, if any.
 * @returns the notice line, or nothing.
 */
export function NoticeLine({ notice }: { readonly notice: Notice | undefined }) {
  return notice === undefined ? null : <p role={notice.kind} className={css.notice}>{notice.text}</p>
}

/** Cancel all & flatten confirmation props. */
export interface FlattenConfirmProps {
  /** Sends Cancel all & flatten; called once per confirmation. */
  readonly flatten: () => Promise<ControlOutcome>
  /** Receives the notice for the outcome after the dialog closes. */
  readonly onDone: (notice: Notice | undefined) => void
  readonly onCancel: () => void
  readonly t: Translate
}

/**
 * Confirm Cancel all & flatten, send it once, and report the closing-order count or the refusal. The dialog cannot be
 * dismissed while the send is in flight, so a second Cancel all & flatten cannot start before the first settles.
 * @param props - the control, the outcome receiver, the dismissal, and copy.
 * @returns the modal.
 */
export function FlattenConfirm({ flatten, onDone, onCancel, t }: FlattenConfirmProps) {
  const [busy, setBusy] = useState(false)
  return (
    <Confirm title={t('confirm.flattenTitle')} body={t('confirm.flattenBody')} busy={busy} t={t} onCancel={onCancel}
      onConfirm={() => {
        setBusy(true)
        void flatten().then((outcome) => {
          onDone(outcomeNotice(outcome, outcome.ok ? t('notice.flattened', { count: outcome.count ?? 0 }) : undefined))
        })
      }} />
  )
}
