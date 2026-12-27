/** The agent's annotations for the charted symbol, listed as text under the agent heading, with a show/hide toggle. */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ChartAnnotation } from '@deepseek-ai/dsh-experimental-tool-trading/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { Translate } from '../chart/model.ts'
import { price } from '../format.ts'
import css from './Panel.module.css'

/** Annotation list props. */
export interface AnnotationListProps {
  readonly symbol: string
  readonly annotations: readonly ChartAnnotation[]
  /** Whether the chart hides the annotations; the list always shows them. */
  readonly hidden: boolean
  readonly onToggle: () => void
  readonly t: Translate
}

function where(annotation: ChartAnnotation, t: Translate): string {
  switch (annotation.kind) {
    case 'level': return price(annotation.price)
    case 'zone': return t('annotations.zone', { low: price(annotation.low), high: price(annotation.high) })
    case 'trend': return t('annotations.trend', { from: price(annotation.from.price), to: price(annotation.to.price) })
    case 'note': return price(annotation.at.price)
    /* v8 ignore next -- closed-union exhaustiveness guard */
    default: return assertNever(annotation, 'ChartAnnotation')
  }
}

/**
 * Labels render as text nodes only.
 * @param props - annotations, visibility, and copy.
 * @returns the list.
 */
export function AnnotationList({ symbol, annotations, hidden, onToggle, t }: AnnotationListProps) {
  return (
    <section className={css.annotations} aria-label={t('annotations.title')}>
      <div className={css.sectionHead}>
        <h3>{t('annotations.title')}</h3>
        <Button variant="ghost" size="sm" onClick={onToggle}>{t(hidden ? 'annotations.show' : 'annotations.hide')}</Button>
      </div>
      {annotations.length === 0 ? <p className={css.muted}>{t('annotations.empty', { symbol })}</p> : (
        <ul className={css.annotationRows}>
          {annotations.map((annotation, index) => (
            <li key={`${annotation.kind}:${String(index)}`} className={css.annotation}>
              <span>{annotation.label}</span>
              <span className={css.muted}>{where(annotation, t)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
