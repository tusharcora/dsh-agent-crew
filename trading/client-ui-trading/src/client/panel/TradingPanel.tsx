/** The Trading tab body: a hook-reading wrapper over the panel view, which composes every section. */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { SidebarRightTabNavigation } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { type AssetClass, isTimeframe, parseSymbol, type Timeframe } from '@deepseek-ai/dsh-experimental-trading'
import type { ChartAnnotation, FillMark, TradingSessionView } from '@deepseek-ai/dsh-experimental-tool-trading/types'
import type { WatchRow } from '@deepseek-ai/dsh-experimental-trading-gateway/types'
import { annotationShapes, askText, fillMarkers, type Legend, overlayLines, sessionShapes, type Translate } from '../chart/model.ts'
import { PriceChart } from '../chart/PriceChart.tsx'
import type { ChartSurfaceFactory } from '../chart/surface.ts'
import type { KeysState } from '../keys.ts'
import { barKey, type BarsState, type DeskView, EMPTY_BARS } from '../sources.ts'
import type { TradingViewState, TradingViewStore } from '../view-store.ts'
import { AccountBar } from './AccountBar.tsx'
import { AnnotationList } from './AnnotationList.tsx'
import { BottomTabs } from './BottomTabs.tsx'
import { ChartToolbar } from './ChartToolbar.tsx'
import { FlattenConfirm, type Notice, NoticeLine, outcomeNotice } from './Confirm.tsx'
import type { ControlOutcome, PanelControls, TradingPanelProps, WatchlistActions } from './face.ts'
import { SetupCard } from './SetupCard.tsx'
import { Watchlist } from './Watchlist.tsx'
import css from './Panel.module.css'

/** Plain inputs of the panel view. */
export interface PanelViewProps {
  readonly t: Translate
  readonly view: TradingViewState
  readonly actions: ReturnType<TradingViewStore['create']>['actions']
  /** The desk; undefined until the first snapshot. */
  readonly desk: DeskView | undefined
  readonly rows: readonly WatchRow[]
  /** Changes after a new theme's colors apply; the chart re-reads its palette. */
  readonly themeKey: string
  readonly keys: KeysState
  /** The charted symbol's bars. */
  readonly bars: BarsState
  /** The Session's trading projection; undefined while absent. */
  readonly session: TradingSessionView | undefined
  readonly navigation: SidebarRightTabNavigation
  /** @returns false when the composer refused the text. */
  readonly insertText: (text: string) => boolean
  readonly loadOlder: (key: string) => void
  readonly controls: PanelControls
  readonly watchlist: WatchlistActions
  readonly saveKeys: (keyId: string, secret: string) => Promise<boolean>
  readonly openTrade: TradingPanelProps['openTrade']
  readonly createSurface: ChartSurfaceFactory
}

const NO_ANNOTATIONS: readonly ChartAnnotation[] = []
const NO_FILLS: readonly FillMark[] = []

/** The canonical ticker of a typed or sent symbol, or undefined when it does not parse. */
function canonical(text: string): string | undefined {
  try {
    return parseSymbol(text).ticker
  } catch (_invalid) {
    return undefined // An unparseable symbol is refused by the caller; the chart keeps its symbol.
  }
}

function assetClassOf(symbol: string): AssetClass {
  try {
    return parseSymbol(symbol).assetClass
  } catch (_unparsed) {
    return 'equity' // The view store holds parsed symbols; an older persisted value falls back to the stock feed label.
  }
}

/** The chart target a navigation carries: `SidebarRightTabParamsMap['trading']`, read from the merged params union. */
function navigationTarget(params: SidebarRightTabNavigation['params']): { symbol?: string; timeframe?: Timeframe } {
  if (typeof params !== 'object') return {}
  const symbol = 'symbol' in params && typeof params.symbol === 'string' ? canonical(params.symbol) : undefined
  const timeframe = 'timeframe' in params && typeof params.timeframe === 'string' && isTimeframe(params.timeframe)
    ? params.timeframe
    : undefined
  return { ...(symbol === undefined ? {} : { symbol }), ...(timeframe === undefined ? {} : { timeframe }) }
}

/**
 * Read the tab's hooks and render the panel.
 * @param props - the tab's runtime, store, inject face, and copy.
 * @returns the Trading tab.
 */
export function TradingPanel(props: TradingPanelProps) {
  const { t, useStore, actions, useDesk, useWatch, useTheme, useKeys, useBars, useProjection, useTabInfo, inputActions } = props
  const view = useStore(state => state)
  const bars = useBars(barKey(view.symbol, view.timeframe), value => value ?? EMPTY_BARS)
  return (
    <PanelView t={t} view={view} actions={actions} desk={useDesk(value => value)} rows={useWatch(value => value)}
      themeKey={useTheme(value => `${value.active.id}:${String(value.revision)}`)} keys={useKeys(value => value)} bars={bars}
      session={useProjection('trading')} navigation={useTabInfo().tab.navigation}
      insertText={text => inputActions.insertText(text, inputActions.captureInsertion())}
      loadOlder={props.loadOlder} controls={props.controls} watchlist={props.watchlist} saveKeys={props.saveKeys}
      openTrade={props.openTrade} createSurface={props.createSurface} />
  )
}

/**
 * Compose the panel from plain values. Follow agent switches the chart to the agent's latest call; a tab navigation
 * (Open in panel from a tool view) switches it once per navigation revision this body has not applied yet.
 * @param props - values and callbacks.
 * @returns the panel.
 */
export function PanelView(props: PanelViewProps) {
  const { t, view, actions, desk, rows, themeKey, keys, bars, session, navigation } = props
  const [notice, setNotice] = useState<Notice | undefined>(undefined)
  const [confirmFlatten, setConfirmFlatten] = useState(false)
  // Sidebar revisions restart with each tab occurrence, so the applied one lives with this body, not in the store.
  const appliedNavigation = useRef(0)
  const key = barKey(view.symbol, view.timeframe)

  const focus = session?.focus ?? null
  useEffect(() => {
    if (view.follow && focus !== null && focus.callId !== view.followedCallId) actions.followed(focus.callId, focus.ticker, focus.timeframe)
  }, [focus, view.follow, view.followedCallId, actions])

  useEffect(() => {
    if (navigation.revision === appliedNavigation.current) return
    appliedNavigation.current = navigation.revision
    const target = navigationTarget(navigation.params)
    actions.navigated(target.symbol, target.timeframe)
  }, [navigation, actions])

  const assetClass = assetClassOf(view.symbol)
  const annotations = session?.annotations[view.symbol] ?? NO_ANNOTATIONS
  const fills = session?.fills[view.symbol] ?? NO_FILLS
  const lines = useMemo(() => overlayLines({
    ticker: view.symbol, positions: desk?.positions ?? [], orders: desk?.orders ?? [], proposals: session?.proposals ?? [],
    annotations, hidden: view.annotationsHidden, t,
  }), [view.symbol, desk?.positions, desk?.orders, session?.proposals, annotations, view.annotationsHidden, t])
  const markers = useMemo(() => fillMarkers(fills, bars.bars, view.timeframe, t), [fills, bars.bars, view.timeframe, t])
  const shapes = useMemo(() => [
    ...sessionShapes(bars.bars, view.timeframe, assetClass), ...annotationShapes(annotations, view.annotationsHidden, t),
  ], [bars.bars, view.timeframe, assetClass, annotations, view.annotationsHidden, t])

  const report = (outcome: ControlOutcome): void => { setNotice(outcomeNotice(outcome)) }
  const ask = (legend: Legend): void => {
    // The draft goes into the composer for the user to edit and send; the panel never sends it.
    const inserted = props.insertText(askText(t, view.symbol, view.timeframe, legend))
    setNotice(inserted ? undefined : { kind: 'alert', text: t('chart.askBlocked') })
  }
  const showSymbol = (text: string): string | undefined => {
    const ticker = canonical(text)
    if (ticker === undefined) return t('chart.invalidSymbol', { symbol: text })
    actions.show(ticker)
    return undefined
  }
  const reachLeft = (): void => {
    // The chart reports the left edge on every range change near it; one page at a time, none after the first bar.
    if (bars.loaded && !bars.loadingOlder && !bars.complete) props.loadOlder(key)
  }

  return (
    <div className={css.panel} data-trading-panel="">
      <AccountBar desk={desk} t={t}
        onHalt={() => { void props.controls.halt().then(report) }}
        onResume={() => { void props.controls.resume().then(report) }}
        onFlatten={() => { setConfirmFlatten(true) }} />
      {desk?.status === 'unconfigured' ? <SetupCard state={keys} save={props.saveKeys} t={t} /> : null}
      <Watchlist rows={rows} usage={desk?.usage} collapsed={view.watchCollapsed} selected={view.symbol} t={t}
        onToggle={() => { actions.toggleWatch() }} onSelect={(symbol) => { actions.show(symbol) }}
        onAdd={text => props.watchlist.add(text)} onRemove={symbol => props.watchlist.remove(symbol)} />
      <ChartToolbar symbol={view.symbol} timeframe={view.timeframe} indicators={view.indicators} follow={view.follow}
        assetClass={assetClass} feed={desk?.feed ?? 'iex'} marketOpen={bars.marketOpen} t={t}
        onSymbol={showSymbol} onTimeframe={(timeframe) => { actions.setTimeframe(timeframe) }}
        onToggleIndicator={(name) => { actions.toggleIndicator(name) }} onFollow={(follow) => { actions.setFollow(follow) }} />
      <PriceChart bars={bars} indicators={view.indicators} lines={lines} markers={markers} shapes={shapes} themeKey={themeKey}
        symbol={view.symbol} timeframe={view.timeframe} createSurface={props.createSurface} t={t}
        onReachLeft={reachLeft} onAsk={ask} />
      <AnnotationList symbol={view.symbol} annotations={annotations} hidden={view.annotationsHidden} t={t}
        onToggle={() => { actions.toggleAnnotations() }} />
      <BottomTabs tab={view.tab} onTab={(tab) => { actions.setTab(tab) }} desk={desk} controls={props.controls}
        openTrade={props.openTrade} onNotice={report} t={t} />
      <NoticeLine notice={notice} />
      {confirmFlatten ? (
        <FlattenConfirm flatten={() => props.controls.flatten()} t={t} onCancel={() => { setConfirmFlatten(false) }}
          onDone={(next) => { setConfirmFlatten(false); setNotice(next) }} />
      ) : null}
    </div>
  )
}
