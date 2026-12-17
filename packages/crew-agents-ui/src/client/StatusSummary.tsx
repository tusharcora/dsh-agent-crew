/** "2 working · 1 needs you" with a coloured dot per state; the text carries the meaning, the dot only echoes it. */
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { CrewMemberState } from '../roster.ts'
import type {} from './index.ts'
import css from './CrewHub.module.css'

/**
 * Count working and waiting members; say the crew is quiet when nobody is either.
 * @param props - members and the `crew` translator.
 * @returns the summary.
 */
export function StatusSummary({ members, t }: { readonly members: readonly CrewMemberState[] } & PropsLocale<'crew'>) {
  const working = members.filter(member => member.status === 'working').length
  const waiting = members.filter(member => member.status === 'needs-you').length
  return (
    <span className={css.summary} role="status">
      {working === 0 && waiting === 0 && <span className={css.stat}><StateDot state="idle" size={6} />{t('hub.quiet')}</span>}
      {working > 0 && <span className={css.stat}><StateDot state="ongoing" size={6} />{t('hub.working', { count: String(working) })}</span>}
      {waiting > 0 && <span className={css.stat}><StateDot state="warning" size={6} />{t('hub.waiting', { count: String(waiting) })}</span>}
    </span>
  )
}
