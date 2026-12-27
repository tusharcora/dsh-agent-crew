import { describe, expect, it, vi } from 'vitest'
import type { Shape } from '../src/client/chart/model.ts'
import { drawShapes, type MediaTarget, type ShapeCanvas, ShapesPrimitive, shapePrices } from '../src/client/chart/shapes.ts'

function canvas(): ShapeCanvas & { calls: string[] } {
  const calls: string[] = []
  const record = (name: string) => (...args: unknown[]): void => { calls.push(`${name}(${args.join(',')})`) }
  let alpha = 1
  return {
    calls, fillStyle: '', strokeStyle: '', lineWidth: 1, font: '',
    get globalAlpha() { return alpha },
    set globalAlpha(value: number) { alpha = value; calls.push(`globalAlpha=${String(value)}`) },
    fillRect: record('fillRect'), beginPath: record('beginPath'), moveTo: record('moveTo'), lineTo: record('lineTo'),
    stroke: record('stroke'), arc: record('arc'), fillText: record('fillText'), save: record('save'),
    restore: record('restore'), setLineDash: record('setLineDash'),
  }
}
const palette = { zone: 'z', trend: 't', note: 'n', session: 's', text: 'x' }
const at = {
  x: (time: number) => (time > 1000 ? null : time), y: (price: number) => (price > 1000 ? null : 200 - price), barSpacing: 4,
}
const size = { width: 300, height: 200 }
const session: Shape = { kind: 'session', id: 's', from: 10, to: 20 }
const zone: Shape = { kind: 'zone', id: 'z', low: 50, high: 80, label: '<b>Demand</b>', style: 'dotted' }
const trend: Shape = {
  kind: 'trend', id: 't', from: { time: 10, price: 50 }, to: { time: 90, price: 70 }, label: 'Higher lows', style: 'dotted',
}
const note: Shape = { kind: 'note', id: 'n', at: { time: 40, price: 60 }, label: '‮gnp.exe', style: 'dotted' }

function draw(shapes: readonly Shape[]): string[] {
  const target = canvas()
  drawShapes(target, size, shapes, at, palette)
  return target.calls
}

describe('drawShapes', () => {
  it('draws session bands, zones, trend lines, and notes, with labels as canvas text', () => {
    const calls = draw([session, zone, trend, note])
    expect(calls).toContain('fillRect(0,120,300,30)')
    expect(calls).toContain('fillText(<b>Demand</b>,4,132)')
    expect(calls).toContain('moveTo(10,150)')
    expect(calls).toContain('lineTo(90,130)')
    expect(calls).toContain('fillText(Higher lows,94,126)')
    expect(calls).toContain('fillText(‮gnp.exe,46,136)')
  })

  it('covers a session band from the first bar\'s start to the last bar\'s end, without a dash', () => {
    const calls = draw([session])
    expect(calls).toContain('fillRect(8,0,14,200)')
    expect(calls.filter(call => call.startsWith('setLineDash'))).toEqual([])
  })

  it('strokes a zone\'s top and bottom edges dotted', () => {
    const calls = draw([zone])
    const dash = calls.indexOf('setLineDash(2,3)')
    expect(dash).toBeGreaterThanOrEqual(0)
    const edges = ['moveTo(0,120)', 'lineTo(300,120)', 'moveTo(0,150)', 'lineTo(300,150)', 'stroke()']
    expect(calls.slice(dash)).toEqual(expect.arrayContaining(edges))
    expect(calls.at(-3)).toBe('setLineDash()')
  })

  it('tints a zone at 12% opacity and restores full opacity before its edges and label', () => {
    const calls = draw([zone])
    const fill = calls.indexOf('fillRect(0,120,300,30)')
    expect(calls.slice(fill - 2, fill + 2)).toEqual(['save()', 'globalAlpha=0.12', 'fillRect(0,120,300,30)', 'restore()'])
    expect(calls.indexOf('restore()')).toBeLessThan(calls.indexOf('setLineDash(2,3)'))
    expect(draw([session, trend, note]).some(call => call.startsWith('globalAlpha'))).toBe(false)
  })

  it('strokes a trend line dotted', () => {
    const calls = draw([trend])
    expect(calls.indexOf('setLineDash(2,3)')).toBeLessThan(calls.indexOf('moveTo(10,150)'))
    expect(calls.indexOf('stroke()')).toBeLessThan(calls.indexOf('setLineDash()'))
  })

  it('draws a note as a dotted ring, not a filled dot', () => {
    const calls = draw([note])
    expect(calls.indexOf('setLineDash(2,3)')).toBeLessThan(calls.indexOf(`arc(40,140,4,0,${String(2 * Math.PI)})`))
    expect(calls).toContain('stroke()')
    expect(calls.some(call => call.startsWith('fill('))).toBe(false)
  })

  it('draws shapes off-range without throwing and skips what has no coordinate', () => {
    const target = canvas()
    expect(() => { drawShapes(target, size, [
      { kind: 'session', id: 's', from: 5000, to: 6000 },
      { kind: 'zone', id: 'z', low: 5000, high: 9000, label: 'far', style: 'dotted' },
      { kind: 'trend', id: 't', from: { time: 5000, price: 1 }, to: { time: 10, price: 1 }, label: 'gone', style: 'dotted' },
      { kind: 'note', id: 'n', at: { time: 10, price: 5000 }, label: 'gone', style: 'dotted' },
    ], at, palette) }).not.toThrow()
    expect(target.calls.filter(call => call.startsWith('fillText') || call.startsWith('fillRect'))).toEqual([])
  })
})

describe('drawShapes zone labels', () => {
  const label = (low: number, high: number) =>
    draw([{ kind: 'zone', id: 'z', low, high, label: 'Z', style: 'dotted' }]).filter(call => call.startsWith('fillText'))

  it('keeps a zone label inside the pane while any part of the zone is visible', () => {
    expect(label(150, 250)).toEqual(['fillText(Z,4,12)'])
    expect(label(-50, 5)).toEqual(['fillText(Z,4,200)'])
    expect(label(100, 150)).toEqual(['fillText(Z,4,62)'])
  })

  it('draws no label for a zone wholly above or below the pane', () => {
    expect(label(210, 300)).toEqual([])
    expect(label(-50, -10)).toEqual([])
  })
})

describe('shapePrices', () => {
  it('lists zone edges, trend ends, and note points, and ignores session bands', () => {
    expect(shapePrices([session, zone, trend, note])).toEqual([50, 80, 50, 70, 60])
    expect(shapePrices([session])).toEqual([])
  })
})

describe('ShapesPrimitive', () => {
  const media = (target: ShapeCanvas): MediaTarget => ({ useMediaCoordinateSpace: paint => paint({ context: target, mediaSize: size }) })
  /**
   * A chart whose bar centers sit at 100 + 6 * logical. Like lightweight-charts 5.2.1, `timeToCoordinate` knows only bar
   * times and `logicalToCoordinate` returns 0 for a non-integer index.
   */
  const barCenter = (index: number): number => (Number.isInteger(index) ? 100 + index * 6 : 0)
  const attach = (primitive: ShapesPrimitive, logical: (index: number) => number | null = barCenter) => {
    const requestUpdate = vi.fn()
    primitive.attached({
      chart: { timeScale: () => ({
        timeToCoordinate: (time: number) => ([10, 20, 30].includes(time) ? 100 + (time / 10 - 1) * 6 : null),
        logicalToCoordinate: logical,
      }) },
      series: { priceToCoordinate: (price: number) => 200 - price },
      requestUpdate,
    } as never)
    return requestUpdate
  }
  const drawn = (primitive: ShapesPrimitive): string[] => {
    const target = canvas()
    primitive.drawInto(media(target))
    return target.calls
  }

  it('requests a redraw when shapes, times, or colors change and draws through the attached chart and series', () => {
    const primitive = new ShapesPrimitive(palette)
    const requestUpdate = attach(primitive)
    primitive.set([zone, session])
    primitive.setTimes([10, 20, 30])
    primitive.setPalette({ ...palette, zone: 'q' })
    expect(requestUpdate).toHaveBeenCalledTimes(3)
    const calls = drawn(primitive)
    expect(calls).toContain('fillRect(0,120,300,30)')
    expect(calls).toContain('fillRect(97,0,12,200)')
    expect(primitive.paneViews()[0]?.zOrder?.()).toBe('bottom')
    // The candle series' autoscale provider decides which shape prices to cover; the primitive adds none of its own.
    expect('autoscaleInfo' in primitive).toBe(false)
    const viaRenderer = canvas()
    primitive.paneViews()[0]?.renderer()?.draw(media(viaRenderer) as never)
    expect(viaRenderer.calls).toEqual(calls)
    primitive.detached()
    expect(drawn(primitive)).toEqual([])
  })

  it('places points between bars, after the newest bar, and before the oldest bar by interpolating the bar times', () => {
    const primitive = new ShapesPrimitive(palette)
    attach(primitive)
    primitive.setTimes([10, 20, 30])
    primitive.set([
      { kind: 'trend', id: 't', from: { time: 15, price: 50 }, to: { time: 50, price: 70 }, label: 'L', style: 'dotted' },
      { kind: 'note', id: 'n', at: { time: 0, price: 60 }, label: 'N', style: 'dotted' },
      { kind: 'note', id: 'm', at: { time: 30, price: 60 }, label: 'M', style: 'dotted' },
      { kind: 'note', id: 'f', at: { time: 45, price: 60 }, label: 'F', style: 'dotted' },
      { kind: 'note', id: 'e', at: { time: 5, price: 60 }, label: 'E', style: 'dotted' },
    ])
    const calls = drawn(primitive)
    expect(calls).toContain('moveTo(103,150)')
    expect(calls).toContain('lineTo(124,130)')
    expect(calls).toContain(`arc(94,140,4,0,${String(2 * Math.PI)})`)
    expect(calls).toContain(`arc(112,140,4,0,${String(2 * Math.PI)})`)
    expect(calls).toContain(`arc(121,140,4,0,${String(2 * Math.PI)})`)
    expect(calls).toContain(`arc(97,140,4,0,${String(2 * Math.PI)})`)
  })

  it('places only the bar\'s own time when one bar is loaded, and nothing without bars or coordinates', () => {
    const primitive = new ShapesPrimitive(palette)
    attach(primitive)
    const notes: Shape[] = [
      { kind: 'note', id: 'a', at: { time: 10, price: 60 }, label: 'A', style: 'dotted' },
      { kind: 'note', id: 'b', at: { time: 20, price: 60 }, label: 'B', style: 'dotted' },
    ]
    primitive.set(notes)
    expect(drawn(primitive).filter(call => call.startsWith('fillText'))).toEqual([])
    primitive.setTimes([10])
    expect(drawn(primitive).filter(call => call.startsWith('fillText'))).toEqual(['fillText(A,106,136)'])
    const empty = new ShapesPrimitive(palette)
    attach(empty, () => null)
    empty.setTimes([10, 20])
    empty.set([session, ...notes])
    expect(drawn(empty).filter(call => call.startsWith('fill'))).toEqual([])
  })
})
