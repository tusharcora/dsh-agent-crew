/** The shared states of a trading tool view: running, and denied or failed with every reason. */
import type { ReactNode } from 'react'
import type { ToolResultNode } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { Translate } from '../chart/model.ts'
import { deniedReasons } from './meta.ts'
import css from './ToolView.module.css'

/**
 * A denied or failed call.
 * @param props - the tool name, the failed result, what the call was about when known (the order line), and copy.
 * @returns the denial card with one line per reason.
 */
export function Denied({ toolName, block, detail, t }: {
  readonly toolName: string
  readonly block: ToolResultNode
  readonly detail?: ReactNode
  readonly t: Translate
}) {
  return (
    <div className={`${css.card} ${css.denied}`} data-trading-tool={toolName} data-state="denied">
      <span className={css.deniedTitle}>{t('tool.deniedTitle', { tool: toolName })}</span>
      {detail}
      <ul className={css.reasons}>{deniedReasons(block).map((reason, index) => <li key={index}>{reason}</li>)}</ul>
    </div>
  )
}

/**
 * A call without its result yet.
 * @param props - the tool name and copy.
 * @returns the card a call shows before its result.
 */
export function Running({ toolName, t }: { readonly toolName: string; readonly t: Translate }) {
  return (
    <div className={css.card} data-trading-tool={toolName} data-state="running"><span className={css.muted}>{t('tool.running')}</span></div>
  )
}
