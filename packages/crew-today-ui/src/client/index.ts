/** Mount the crew-today Remote, then the Today section of the Crew hub. */
import type { Context } from '@deepseek-ai/cordis'
import type { TodayEvent, TodayPullRequest, TodayResult } from '@deepseek-ai/dsh-crew-today/types'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-crew-agents-ui/client'
import type {} from '@deepseek-ai/dsh-crew-faces/client'
import type {} from '@deepseek-ai/dsh-crew-stock-chart-ui/client'
import type {} from '@deepseek-ai/dsh-crew-today/remote'
import remote from '@deepseek-ai/dsh-crew-today/remote'
import { TodayPage, type TodayPageInjected } from './TodayPage.tsx'
import { en, zh, type TodayKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap { crewToday: TodayKey }
}


// shortcut: one fixed ticker; make it a setting when someone asks for a watchlist.
const SYMBOL = '^GSPC'

/** Services the page reads before the Remote mounts. */
export const inject = ['slots', 'locale', 'remote', 'crew', 'crewFaces', 'stockChartCards']

async function settle<R>(call: () => Promise<{ readonly ok: true; readonly value: R } | { readonly ok: false }>): Promise<R | undefined> {
  try {
    const result = await call()
    return result.ok ? result.value : undefined
  } catch (_error: unknown) {
    return undefined
  }
}

/**
 * Register the copy, the page and the sidebar entry for the Remote's lifetime.
 * @param ctx - Client plugin context.
 * @returns disposer removing the UI before the Remote contribution.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const unmount = await ctx.remote.$mount(remote)
  const ui = ctx.inject(['remote.crewToday'], (inner) => {
    inner.effect(() => inner.locale.register('crewToday', { en, zh }), 'crew-today-ui: locale')
    const t = inner.locale.bind('crewToday')
    const { crew } = inner
    const injected = (): TodayPageInjected => ({
      hooks: { members: crew.members },
      Face: inner.crewFaces.Face,
      memberName: member => member.name,
      design: member => member.face,
      statusLabel: member => crew.statusLabel(member),
      openChat: (member) => { void crew.openChat(member.id) },
      stock: inner.stockChartCards,
      symbol: SYMBOL,
      calendar: () => settle<TodayResult<TodayEvent>>(() => inner.remote.crewToday.calendar()),
      pullRequests: () => settle<TodayResult<TodayPullRequest>>(() => inner.remote.crewToday.pullRequests()),
    })
    // First in the Crew hub: the page it opens on.
    inner.slots.inject('crew.hub.section', () => inner.slots.register({
      name: 'crew.hub.section', id: 'today', order: 0, locale: 'crewToday', label: () => t('panel'), inject: injected,
    }, TodayPage))
  })
  try { await ui } catch (error: unknown) { await ui.dispose(); await unmount(); throw error }
  return async () => { await ui.dispose(); await unmount() }
}
