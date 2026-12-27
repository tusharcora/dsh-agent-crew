/**
 * A lightweight-charts series primitive that draws the agent's zones, trend lines, and notes and the extended-hours
 * session bands behind the candles. Labels are drawn as canvas text, never as markup.
 */
import type {
  IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, Logical, SeriesAttachedParameter,
} from 'lightweight-charts'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { Shape } from './model.ts'

/** The canvas members the shapes use. */
export type ShapeCanvas = Pick<CanvasRenderingContext2D,
  'fillStyle' | 'strokeStyle' | 'lineWidth' | 'font' | 'fillRect' | 'beginPath' | 'moveTo' | 'lineTo' | 'stroke' | 'arc'
  | 'fillText' | 'save' | 'restore' | 'setLineDash' | 'globalAlpha'>

/** Converters from chart time (UTC seconds) and price to pane pixels; null when the chart cannot place the value. */
export interface ShapeCoordinates {
  x(time: number): number | null
  y(price: number): number | null
  /** Pixels between adjacent bar centers; `x` returns a bar's center. */
  readonly barSpacing: number
}

/**
 * Colors of the shapes; `trend` also strokes a zone's edges and `note` a note's ring. `zone` is painted at
 * `ZONE_ALPHA`, so an opaque color reads as a tint; `session` is painted as given.
 */
export interface ShapePalette {
  readonly zone: string
  readonly trend: string
  readonly note: string
  readonly session: string
  readonly text: string
}

/** The rendering target the primitive draws into (lightweight-charts passes fancy-canvas's target). */
export interface MediaTarget {
  useMediaCoordinateSpace<T>(draw: (scope: { context: ShapeCanvas; mediaSize: { width: number; height: number } }) => T): T
}

type AgentStyle = Extract<Shape, { kind: 'zone' }>['style']

/** Dash patterns per agent style; order, position, and proposal lines never use them. */
const DASHES: Readonly<Record<AgentStyle, readonly number[]>> = { dotted: [2, 3] }

const SHAPE_FONT = '12px sans-serif'

/** Opacity of a zone's fill. Applied on the canvas, so the zone color can be any opaque CSS color. */
const ZONE_ALPHA = 0.12

/** Stroke one path with the agent's dash pattern, then restore solid strokes. */
function strokeAgent(canvas: ShapeCanvas, style: AgentStyle, path: () => void): void {
  canvas.setLineDash([...DASHES[style]])
  canvas.beginPath()
  path()
  canvas.stroke()
  canvas.setLineDash([])
}

/**
 * Draw shapes; a shape without a coordinate for one of its points is skipped. Agent shapes are stroked with their
 * style's dash pattern; session bands span from the first bar's start to the last bar's end.
 * @param canvas - target context.
 * @param size - pane size in media pixels.
 * @param shapes - shapes in drawing order.
 * @param at - coordinate converters.
 * @param palette - colors.
 */
export function drawShapes(
  canvas: ShapeCanvas, size: { width: number; height: number }, shapes: readonly Shape[], at: ShapeCoordinates, palette: ShapePalette,
): void {
  canvas.save()
  canvas.font = SHAPE_FONT
  for (const shape of shapes) {
    switch (shape.kind) {
      case 'session': {
        const from = at.x(shape.from)
        const to = at.x(shape.to)
        if (from === null || to === null) break
        canvas.fillStyle = palette.session
        canvas.fillRect(from - at.barSpacing / 2, 0, Math.max(1, to - from + at.barSpacing), size.height)
        break
      }
      case 'zone': {
        const top = at.y(shape.high)
        const bottom = at.y(shape.low)
        if (top === null || bottom === null) break
        canvas.save()
        canvas.globalAlpha = ZONE_ALPHA
        canvas.fillStyle = palette.zone
        canvas.fillRect(0, top, size.width, bottom - top)
        canvas.restore()
        canvas.strokeStyle = palette.trend
        canvas.lineWidth = 1
        strokeAgent(canvas, shape.style, () => {
          canvas.moveTo(0, top)
          canvas.lineTo(size.width, top)
          canvas.moveTo(0, bottom)
          canvas.lineTo(size.width, bottom)
        })
        // Keep the label on screen while any part of the zone is.
        if (bottom < 0 || top > size.height) break
        canvas.fillStyle = palette.text
        canvas.fillText(shape.label, 4, Math.min(Math.max(top + 12, 12), size.height))
        break
      }
      case 'trend': {
        const x1 = at.x(shape.from.time)
        const y1 = at.y(shape.from.price)
        const x2 = at.x(shape.to.time)
        const y2 = at.y(shape.to.price)
        if (x1 === null || y1 === null || x2 === null || y2 === null) break
        canvas.strokeStyle = palette.trend
        canvas.lineWidth = 2
        strokeAgent(canvas, shape.style, () => {
          canvas.moveTo(x1, y1)
          canvas.lineTo(x2, y2)
        })
        canvas.fillStyle = palette.text
        canvas.fillText(shape.label, x2 + 4, y2 - 4)
        break
      }
      case 'note': {
        const x = at.x(shape.at.time)
        const y = at.y(shape.at.price)
        if (x === null || y === null) break
        canvas.strokeStyle = palette.note
        canvas.lineWidth = 2
        strokeAgent(canvas, shape.style, () => { canvas.arc(x, y, 4, 0, 2 * Math.PI) })
        canvas.fillStyle = palette.text
        canvas.fillText(shape.label, x + 6, y - 4)
        break
      }
      /* v8 ignore next -- closed-union exhaustiveness guard */
      default: assertNever(shape, 'Shape')
    }
  }
  canvas.restore()
}

/**
 * The prices the agent's shapes ask the price scale to show: both edges of a zone, both ends of a trend line, and a note's
 * point. The chart adapter covers only those near the candles.
 * @param shapes - shapes in drawing order; session bands carry no price.
 * @returns the prices, in shape order.
 */
export function shapePrices(shapes: readonly Shape[]): number[] {
  return shapes.flatMap((shape) => {
    switch (shape.kind) {
      case 'zone': return [shape.low, shape.high]
      case 'trend': return [shape.from.price, shape.to.price]
      case 'note': return [shape.at.price]
      case 'session': return []
      /* v8 ignore next -- closed-union exhaustiveness guard */
      default: return assertNever(shape, 'Shape')
    }
  })
}

/**
 * The fractional logical index of a time among the candle times: interpolated between the surrounding candles, and
 * extrapolated past either end by the nearest bar interval, so a point between bars, before the oldest bar, or after
 * the newest bar still has a position.
 */
function logicalAt(times: readonly number[], time: number): number | null {
  const last = times.length - 1
  const lastTime = times[last]
  if (lastTime === undefined) return null
  if (last === 0) return time === lastTime ? 0 : null
  // Every index read below lies in [0, last].
  const timeAt = (index: number): number => times[index] as number
  let low = 0
  let high = last
  // Largest index whose time is at or before `time`, clamped to a segment [low, low + 1] inside the candles.
  while (high - low > 1) {
    const middle = (low + high) >> 1
    if (timeAt(middle) <= time) low = middle
    else high = middle
  }
  const from = timeAt(low)
  return low + (time - from) / (timeAt(high) - from)
}

/** The series primitive the chart adapter attaches to the candle series. */
export class ShapesPrimitive implements ISeriesPrimitive {
  private shapes: readonly Shape[] = []
  private times: readonly number[] = []
  private param: SeriesAttachedParameter | undefined
  private readonly renderer: IPrimitivePaneRenderer = { draw: (target: MediaTarget) => { this.drawInto(target) } }
  private readonly views: readonly IPrimitivePaneView[] = [{ zOrder: () => 'bottom', renderer: () => this.renderer }]

  /** @param palette - shape colors. */
  constructor(private palette: ShapePalette) {}

  /** @param param - the chart, series, and redraw request lightweight-charts attaches with. */
  attached(param: SeriesAttachedParameter): void { this.param = param }

  /** Forget the chart; drawing does nothing until attached again. */
  detached(): void { this.param = undefined }

  /** @returns the one pane view, drawn below the candles. */
  paneViews(): readonly IPrimitivePaneView[] { return this.views }

  /**
   * Replace the drawn shapes and request a redraw.
   * @param shapes - shapes in drawing order.
   */
  set(shapes: readonly Shape[]): void {
    this.shapes = shapes
    this.param?.requestUpdate()
  }

  /**
   * Replace the candle times shapes are placed against and request a redraw.
   * @param times - candle times in UTC seconds, oldest first; the candle series' logical indices.
   */
  setTimes(times: readonly number[]): void {
    this.times = times
    this.param?.requestUpdate()
  }

  /**
   * Replace the colors and request a redraw.
   * @param palette - shape colors.
   */
  setPalette(palette: ShapePalette): void {
    this.palette = palette
    this.param?.requestUpdate()
  }

  /**
   * Draw the shapes in media pixels; does nothing while detached.
   * @param target - the pane's rendering target.
   */
  drawInto(target: MediaTarget): void {
    const param = this.param
    if (param === undefined) return
    const time = param.chart.timeScale()
    // lightweight-charts places integer logical indices only (a fractional index reads as 0); bars are evenly spaced,
    // so a fractional index is placed from bar 0 by the bar spacing.
    const first = time.logicalToCoordinate(0 as Logical)
    const second = time.logicalToCoordinate(1 as Logical)
    const barSpacing = first === null || second === null ? 0 : second - first
    const at: ShapeCoordinates = {
      x: (value) => {
        const logical = logicalAt(this.times, value)
        return logical === null || first === null ? null : first + logical * barSpacing
      },
      y: value => param.series.priceToCoordinate(value),
      barSpacing,
    }
    target.useMediaCoordinateSpace(({ context, mediaSize }) => { drawShapes(context, mediaSize, this.shapes, at, this.palette) })
  }
}
