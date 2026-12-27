// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PriceChart, type PriceChartProps } from '../src/client/chart/PriceChart.tsx'
import type { ChartSurface } from '../src/client/chart/surface.ts'
import { en } from '../src/client/locales.ts'
import { EMPTY_BARS } from '../src/client/sources.ts'

afterEach(cleanup)
const t = makeTranslate(en)
const bars = Array.from({ length: 3 }, (_, i) => ({ t: Date.UTC(2026, 9, 6, 14 + i), o: 100, h: 102, l: 99, c: 101 + i, v: 5 }))

function fakeSurface() {
  const calls: string[] = []
  let crosshair: (time: number | undefined) => void = () => {}
  let edge: () => void = () => {}
  const surface: ChartSurface = {
    setPalette: () => { calls.push('palette') },
    setSeries: (_series, shift) => { calls.push(`series:${String(shift)}`) },
    setLines: (lines) => { calls.push(`lines:${String(lines.length)}`) },
    setMarkers: (markers) => { calls.push(`markers:${String(markers.length)}`) },
    setShapes: (shapes) => { calls.push(`shapes:${String(shapes.length)}`) },
    onCrosshair: (listener) => { crosshair = listener; return () => { calls.push('crosshair-off') } },
    onReachLeft: (listener) => { edge = listener; return () => { calls.push('edge-off') } },
    remove: () => { calls.push('remove') },
  }
  return { surface, calls, hover: (time: number | undefined) => { crosshair(time) }, reachLeft: () => { edge() } }
}

function baseProps(surface: ChartSurface): Omit<PriceChartProps, 'bars'> {
  return { indicators: [], lines: [], markers: [], shapes: [], themeKey: 'light', symbol: 'AAPL', timeframe: '1h',
    createSurface: () => surface, onReachLeft: () => {}, onAsk: () => {}, t }
}

describe('PriceChart', () => {
  it('shows loading, then draws the series and overlays, follows the crosshair in the legend, and asks about the pinned bar', () => {
    const fake = fakeSurface()
    const onAsk = vi.fn()
    const onReachLeft = vi.fn()
    const props = { ...baseProps(fake.surface), onReachLeft, onAsk }
    const { rerender, unmount } = render(<PriceChart {...props} bars={EMPTY_BARS} />)
    expect(screen.getByText('Loading bars…')).toBeTruthy()
    rerender(<PriceChart {...props} bars={{ ...EMPTY_BARS, loaded: true, bars }} />)
    expect(fake.calls).toEqual(expect.arrayContaining(['palette', 'series:0', 'lines:0', 'markers:0', 'shapes:0']))
    expect(screen.getByText('O 100.00 H 102.00 L 99.00 C 103.00 +3.00%')).toBeTruthy()
    act(() => { fake.hover(Date.UTC(2026, 9, 6, 14) / 1000) })
    expect(screen.getByText('O 100.00 H 102.00 L 99.00 C 101.00 +1.00%')).toBeTruthy()
    fireEvent.contextMenu(screen.getByRole('img', { name: 'Price chart for AAPL' }))
    act(() => { fake.hover(undefined) })
    expect(screen.getByText('O 100.00 H 102.00 L 99.00 C 101.00 +1.00%')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Ask about this bar' }))
    expect(onAsk).toHaveBeenCalledWith(expect.objectContaining({ c: 101 }))
    act(() => { fake.reachLeft() })
    expect(onReachLeft).toHaveBeenCalledTimes(1)
    unmount()
    expect(fake.calls).toEqual(expect.arrayContaining(['crosshair-off', 'edge-off', 'remove']))
  })

  it('shows indicator values in the legend and re-reads the palette when the theme changes', () => {
    const fake = fakeSurface()
    const many = Array.from({ length: 30 }, (_, i) => ({
      t: Date.UTC(2026, 9, 6) + i * 3_600_000, o: 100, h: 102, l: 99, c: 100 + i, v: 5,
    }))
    const props = { ...baseProps(fake.surface), bars: { ...EMPTY_BARS, loaded: true, bars: many } }
    const { rerender } = render(<PriceChart {...props} indicators={['sma']} />)
    expect(screen.getByText('SMA 20 119.50')).toBeTruthy()
    const before = fake.calls.filter(call => call === 'palette').length
    rerender(<PriceChart {...props} indicators={['sma']} themeKey="dark" />)
    expect(fake.calls.filter(call => call === 'palette')).toHaveLength(before + 1)
  })

  it('moves the visible range once per prepended page, not again when an indicator is toggled', () => {
    const fake = fakeSurface()
    const props = baseProps(fake.surface)
    const { rerender } = render(<PriceChart {...props} bars={{ ...EMPTY_BARS, loaded: true, bars: bars.slice(1) }} />)
    rerender(<PriceChart {...props} bars={{ ...EMPTY_BARS, loaded: true, bars, prepended: 1 }} />)
    expect(fake.calls.filter(call => call.startsWith('series:'))).toEqual(['series:0', 'series:1'])
    rerender(<PriceChart {...props} indicators={['ema']} bars={{ ...EMPTY_BARS, loaded: true, bars, prepended: 1 }} />)
    expect(fake.calls.filter(call => call.startsWith('series:'))).toEqual(['series:0', 'series:1', 'series:0'])
  })

  it('replaces the chart when the factory changes and draws the new one without a range shift', () => {
    const first = fakeSurface()
    const second = fakeSurface()
    const loaded = { ...EMPTY_BARS, loaded: true, bars: bars.slice(1) }
    const { rerender } = render(<PriceChart {...baseProps(first.surface)} bars={loaded} />)
    rerender(<PriceChart {...baseProps(second.surface)} bars={{ ...loaded, bars, prepended: 1 }} />)
    expect(first.calls).toContain('remove')
    expect(second.calls).toEqual(expect.arrayContaining(['palette', 'series:0', 'lines:0', 'markers:0', 'shapes:0']))
    expect(second.calls).not.toContain('series:1')
  })

  it('drops the pinned and hovered bar when the symbol or timeframe changes', () => {
    const fake = fakeSurface()
    const onAsk = vi.fn()
    const props = { ...baseProps(fake.surface), onAsk, bars: { ...EMPTY_BARS, loaded: true, bars } }
    const { rerender } = render(<PriceChart {...props} />)
    const pinFirst = (): void => {
      act(() => { fake.hover(Date.UTC(2026, 9, 6, 14) / 1000) })
      fireEvent.contextMenu(screen.getByRole('img', { name: /^Price chart for / }))
    }
    pinFirst()
    rerender(<PriceChart {...props} symbol="MSFT" />)
    expect(screen.getByText('O 100.00 H 102.00 L 99.00 C 103.00 +3.00%')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Ask about this bar' }))
    expect(onAsk).toHaveBeenLastCalledWith(expect.objectContaining({ c: 103 }))
    pinFirst()
    rerender(<PriceChart {...props} symbol="MSFT" timeframe="1D" />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask about this bar' }))
    expect(onAsk).toHaveBeenLastCalledWith(expect.objectContaining({ c: 103 }))
  })

  it('shows the empty state and the stale reason', () => {
    const fake = fakeSurface()
    render(<PriceChart {...baseProps(fake.surface)} themeKey="dark"
      bars={{ ...EMPTY_BARS, loaded: true, stale: 'reconnected', loadingOlder: true }} />)
    expect(screen.getByText('No bars for this symbol and timeframe')).toBeTruthy()
    expect(screen.getByText('Stale: reconnected')).toBeTruthy()
    expect(screen.getByText('Loading older bars…')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Ask about this bar' })).toBeNull()
  })

  it('shows a lost connection as the stale reason until the stream recovers', () => {
    const fake = fakeSurface()
    render(<PriceChart {...baseProps(fake.surface)} themeKey="dark"
      bars={{ ...EMPTY_BARS, loaded: true, stale: 'reconnected', disconnected: true }} />)
    expect(screen.getByText('Stale: Connection to the desk lost — reconnecting…')).toBeTruthy()
    expect(screen.queryByText('Stale: reconnected')).toBeNull()
  })
})
