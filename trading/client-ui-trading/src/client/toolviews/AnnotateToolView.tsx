/** The annotate_chart tool view: what was drawn or cleared, each drawn label marked as the agent's, and Show on chart. */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ToolViewInjected, ToolViewInput } from './BarsToolView.tsx'
import { Denied, Running } from './Denied.tsx'
import { annotationOf, argsOf } from './meta.ts'
import css from './ToolView.module.css'

/** Longest label the host keeps, in Unicode code points (`annotate_chart` stores labels cut to this length). */
const MAX_LABEL_CHARS = 80
/** Control and bidirectional formatting characters, which the host removes from labels. */
const UNSAFE = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu

/**
 * The labels of the call's annotations as the host stores them. Neither the result (a count) nor the `trading` projection
 * (annotations per ticker, without their call) names one call's labels, so they are read from the call's arguments and
 * cleaned the way the host cleans them: one line, no control or bidirectional formatting characters, at most 80 code points.
 * @param raw - the call's argument JSON.
 * @returns every non-empty label, in call order.
 */
function labelsOf(raw: string | undefined): string[] {
  const { annotations } = argsOf(raw)
  if (!Array.isArray(annotations)) return []
  return annotations.flatMap((item: unknown) => {
    if (typeof item !== 'object' || item === null || !('label' in item) || typeof item.label !== 'string') return []
    const text = item.label.replace(UNSAFE, ' ').replace(/\s+/gu, ' ').trim()
    return text === '' ? [] : [Array.from(text).slice(0, MAX_LABEL_CHARS).join('').trimEnd()]
  })
}

/**
 * The annotate_chart view.
 * @param props - the call, its block, openChart, and copy.
 * @returns the view, or nothing when the result carries no readable report.
 */
export function AnnotateToolView({ toolName, block, openChart, t }: ToolViewInput & ToolViewInjected) {
  if (!('kind' in block)) return <Running toolName={toolName} t={t} />
  if (block.isError) return <Denied toolName={toolName} block={block} t={t} />
  const report = annotationOf(block.meta)
  if (report === undefined) return null
  if (report.action === 'clear') {
    return (
      <div className={css.card} data-trading-tool={toolName} data-state="ok">
        <span>{t('tool.annotateClear', { symbol: report.ticker })}</span>
      </div>
    )
  }
  return (
    <div className={css.card} data-trading-tool={toolName} data-state="ok">
      <div className={css.row}>
        <span>
          {t(report.count === 1 ? 'tool.annotateDraw.one' : 'tool.annotateDraw.other', { symbol: report.ticker, count: report.count })}
        </span>
        <Button size="sm" variant="ghost" onClick={() => { openChart(report.ticker) }}>{t('tool.annotateOpen')}</Button>
      </div>
      <ul className={css.reasons}>
        {labelsOf(block.call?.argsRaw).map((label, index) => (
          <li key={index} className={css.agent}>{t('annotation.label', { label })}</li>
        ))}
      </ul>
    </div>
  )
}
