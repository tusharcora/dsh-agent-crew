/** Charts and flow diagrams as plain SVG. */
import type { UiNode } from '@deepseek-ai/dsh-crew-cards/types'
import css from './ui.module.css'

type ChartNode = Extract<UiNode, { type: 'chart' }>
type CanvasNode = Extract<UiNode, { type: 'canvas' }>

const WIDTH = 600
const HEIGHT = 200
const format = (value: number): string => value.toLocaleString(undefined, { maximumFractionDigits: 2, notation: Math.abs(value) >= 100_000 ? 'compact' : 'standard' })

/**
 * Draw a bar or line chart whose vertical range always includes zero for bars.
 * @param props - the chart component.
 * @returns the chart.
 */
export function Chart({ kind, label, data }: ChartNode) {
  const values = data.map(point => point.value)
  const low = Math.min(...values, ...kind === 'bar' ? [0] : [])
  const high = Math.max(...values, ...kind === 'bar' ? [0] : [])
  const span = high - low || 1
  const y = (value: number): number => 12 + (high - value) / span * (HEIGHT - 24)
  const slot = WIDTH / data.length
  const every = Math.ceil(data.length / 8)
  const points = data.map((point, index) => `${String(slot * (index + 0.5))},${String(y(point.value))}`).join(' ')
  return (
    <figure className={css.chart}>
      <figcaption className={css.chartTitle}>{label}</figcaption>
      <svg viewBox={`0 0 ${String(WIDTH)} ${String(HEIGHT + 24)}`} role="img" aria-label={`${label}: ${data.map(point => `${point.label} ${format(point.value)}`).join(', ')}`}>
        {[high, (high + low) / 2, low].map((value, index) => (
          <g key={index}>
            <line className={css.chartGrid} x1="0" x2={WIDTH} y1={y(value)} y2={y(value)} />
            <text className={css.chartLabel} x="0" y={y(value) - 4}>{format(value)}</text>
          </g>
        ))}
        {kind === 'line' && <polyline className={css.chartLine} points={points} />}
        {data.map((point, index) => (
          <g key={index}>
            {kind === 'bar'
              ? <rect className={css.chartBar} x={slot * (index + 0.5) - Math.min(slot * 0.3, 28)} width={Math.min(slot * 0.6, 56)}
                y={Math.min(y(point.value), y(0))} height={Math.max(Math.abs(y(point.value) - y(0)), 1)} rx="4" />
              : <circle className={css.chartDot} cx={slot * (index + 0.5)} cy={y(point.value)} r={data.length > 40 ? 0 : 3.5} />}
            {index % every === 0 && <text className={css.chartLabel} x={slot * (index + 0.5)} y={HEIGHT + 18} textAnchor="middle">{point.label.slice(0, 12)}</text>}
            <title>{`${point.label}: ${format(point.value)}`}</title>
          </g>
        ))}
      </svg>
    </figure>
  )
}

const STEP_W = 184
const GAP_X = 44
const GAP_Y = 24

/** Steps share one height: enough for a few lines of text when any step has some. */
const stepHeight = (steps: CanvasNode['steps']): number => steps.some(step => step.text !== undefined) ? 132 : 88

/**
 * Place steps in columns by their longest path from a start; a cycle stops at the number of steps.
 * @param node - the steps and links.
 * @param node.steps - the steps.
 * @param node.links - the links.
 * @returns each step's top-left corner and the drawing's size.
 */
export function layout({ steps, links }: Pick<CanvasNode, 'steps' | 'links'>) {
  const tall = stepHeight(steps)
  const column = new Map(steps.map(step => [step.id, 0]))
  for (let round = 1; round < steps.length; round += 1) {
    for (const { from, to } of links) {
      const next = (column.get(from) ?? 0) + 1
      if (from !== to && next < steps.length && next > (column.get(to) ?? 0)) column.set(to, next)
    }
  }
  const used = [...new Set(column.values())].sort((a, b) => a - b)
  const rows = new Map<number, number>()
  const at = new Map(steps.map((step) => {
    const x = used.indexOf(column.get(step.id) ?? 0)
    const row = rows.get(x) ?? 0
    rows.set(x, row + 1)
    return [step.id, { x: x * (STEP_W + GAP_X), y: row * (tall + GAP_Y) }] as const
  }))
  return { at, width: used.length * (STEP_W + GAP_X) - GAP_X, height: Math.max(...rows.values()) * (tall + GAP_Y) - GAP_Y, tall }
}

/**
 * Draw a flow of steps; wide ones scroll sideways.
 * @param props - the canvas component.
 * @returns the diagram.
 */
export function Canvas(props: CanvasNode) {
  const { at, width, height, tall } = layout(props)
  return (
    <div className={css.canvas} tabIndex={0} role="group" aria-label={props.steps.map(step => step.title).join(', ')}>
      <div className={css.canvasInner} style={{ width, height }}>
        <svg width={width} height={height} aria-hidden="true">
          {props.links.map((link, index) => {
            const from = at.get(link.from)
            const to = at.get(link.to)
            if (from === undefined || to === undefined) return null
            const [x1, y1, x2, y2] = [from.x + STEP_W, from.y + tall / 2, to.x, to.y + tall / 2]
            const bend = Math.max(Math.abs(x2 - x1) / 2, 28)
            return <path key={index} className={css.canvasEdge} data-dashed={link.dashed || undefined}
              d={`M${String(x1)},${String(y1)} C${String(x1 + bend)},${String(y1)} ${String(x2 - bend)},${String(y2)} ${String(x2)},${String(y2)}`} />
          })}
        </svg>
        {props.steps.map((step) => {
          const place = at.get(step.id)
          return (
            <div key={step.id} className={css.canvasStep} style={{ left: place?.x, top: place?.y, width: STEP_W, height: tall }}>
              <p className={css.canvasTitle}>{step.title}</p>
              {step.description !== undefined && <p className={css.muted}>{step.description}</p>}
              {step.text !== undefined && <p className={css.canvasText}>{step.text}</p>}
              {step.footer !== undefined && <p className={css.canvasFooter}>{step.footer}</p>}
            </div>
          )
        })}
      </div>
    </div>
  )
}
