/** A small static candle chart drawn as SVG from the get_bars metadata rows. */
import css from './ToolView.module.css'

/** Horizontal room per candle, viewBox units. */
const STEP = 6
/** Drawing height inside a 4-unit margin, viewBox units. */
const HEIGHT = 64

/**
 * The candles of the get_bars rows, scaled to the rows' range.
 * @param props - rows `[t, open, high, low, close, volume]`, oldest first (at least one), and the accessible name.
 * @returns the SVG chart.
 */
export function MiniCandles({ rows, label }: { readonly rows: readonly (readonly number[])[]; readonly label: string }) {
  const top = Math.max(...rows.map(row => row[2] ?? 0))
  const bottom = Math.min(...rows.map(row => row[3] ?? 0))
  const span = top - bottom || 1
  const y = (value: number): number => ((top - value) / span) * HEIGHT + 4
  return (
    <svg className={css.mini} viewBox={`0 0 ${String(rows.length * STEP)} ${String(HEIGHT + 8)}`} preserveAspectRatio="none" role="img"
      aria-label={label}>
      {rows.map((row, index) => {
        const [, open = 0, high = 0, low = 0, close = 0] = row
        const x = index * STEP
        return (
          <g key={index} className={close >= open ? css.up : css.down}>
            <line x1={x + 3} x2={x + 3} y1={y(high)} y2={y(low)} stroke="currentColor" strokeWidth={1} />
            <rect x={x + 1} y={y(Math.max(open, close))} width={4} height={Math.max(1, Math.abs(y(open) - y(close)))} />
          </g>
        )
      })}
    </svg>
  )
}
