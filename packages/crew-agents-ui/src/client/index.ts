/**
 * Browser half of the crew: roster, own chats, the sidebar section, the chat-header badge, the Crew hub page with its
 * Members, Errands and Connections sections, and the right panel's Crew tab that hosts the views of the chat on screen.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { ScheduleId } from '@deepseek-ai/dsh-schedule/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-crew-faces/client'
import type {} from '@deepseek-ai/dsh-crew-connections/remote'
import type {} from '@deepseek-ai/dsh-crew-improve/remote'
import type {} from '@deepseek-ai/dsh-crew-roster/remote'
import type {} from '@deepseek-ai/dsh-crew-slack/remote'
import connectionsRemote from '@deepseek-ai/dsh-crew-connections/remote'
import improveRemote from '@deepseek-ai/dsh-crew-improve/remote'
import rosterRemote from '@deepseek-ai/dsh-crew-roster/remote'
import slackRemote from '@deepseek-ai/dsh-crew-slack/remote'
import { CrewRoster, latestWorkspace } from './crew-roster.ts'
import { memberChats, type CrewMemberId } from '../roster.ts'
import { RoutinesStore, routineRequest } from './routines.ts'
import { errandsSource, startErrand } from './errands.ts'
import { ErrandsPage, type ErrandsPageInjected } from './ErrandsPage.tsx'
import type {} from '@deepseek-ai/dsh-goal/client'
import { CrewHub, CrewHubIcon, type CrewHubInjected } from './CrewHub.tsx'
import { CrewActivity, type CrewActivityInjected } from './CrewActivity.tsx'
import { ConnectionsSection, MembersSection, type ConnectionsSectionInjected, type MembersSectionInjected } from './HubSections.tsx'
import { CREW_HUB_ID, Selection, slotEntries } from './hub.ts'
import { CrewSection, type CrewSectionInjected } from './CrewSection.tsx'
import { CrewHeader, type CrewHeaderInjected } from './CrewHeader.tsx'
import { ChatsView, type ChatsViewInjected } from './ChatsView.tsx'
import { ConnectionsStore, type CrewSecretRef } from './connections.ts'
import { LearningStore } from './learning.ts'
import { en, zh, type CrewKey } from './locales.ts'

export { crewRoster, type CrewMemberId, type CrewMemberState, type CrewStatus, type RosterEntry } from '../roster.ts'
export { CrewRoster, type CrewActions, type RosterHost, type RosterView } from './crew-roster.ts'
export { CREW_HUB_ID, type HubEntry } from './hub.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap { crew: CrewKey }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Crew members, their live status and their chats. */
    crew: CrewRoster
  }
}

/** Services the roster, its surfaces and the connections and learning Remotes read. */
export const inject = ['locale', 'sessions', 'workspaces', 'uiSession', 'uiWorkspace', 'slots', 'sidebarRightTabs', 'crewFaces', 'remote', 'layout']

/** Crew tab implementation identity and keyed Slot dispatch key. */
export const CREW_TAB_ID = '@deepseek-ai/dsh-crew-agents-ui'
/** The "Chats" conversation view. */
export const CHATS_VIEW_ID = 'crew-chats'
/** Hub section ids this package registers; other crew packages register `overview` and `workflows`. */
export const HUB_SECTIONS = { members: 'members', errands: 'errands', connections: 'connections' } as const

/**
 * Run one Remote call, mapping a lost reply or a refusal to undefined.
 * @param call - the call.
 * @returns its value, or undefined.
 */
async function settle<T>(call: () => Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false }>): Promise<T | undefined> {
  try {
    const result = await call()
    return result.ok ? result.value : undefined
  } catch (_error: unknown) {
    // A rejected call leaves the outcome unknown; callers show their own retry notice.
    return undefined
  }
}

/**
 * Provide `ctx.crew` and register the Crew tab type, then mount the connections and learning Remotes and the surfaces that use them.
 * @param ctx - Client plugin context.
 * @returns disposer removing the surfaces before the Remotes.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  ctx.effect(() => ctx.locale.register('crew', { en, zh }), 'crew-agents-ui: locale')
  const t = ctx.locale.bind('crew')
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: CREW_TAB_ID, kind: 'crew', title: () => t('panel.title'),
    guide: [{ id: 'crew', order: 60, title: () => t('panel.title'), description: () => t('panel.description') }],
  }), 'crew-agents-ui: tab type')
  const unmountConnections = await ctx.remote.$mount(connectionsRemote)
  const unmountImprove = await ctx.remote.$mount(improveRemote)
  const unmountRoster = await ctx.remote.$mount(rosterRemote)
  const unmountSlack = await ctx.remote.$mount(slackRemote)
  const unmount = async (): Promise<void> => {
    for (const step of [unmountSlack, unmountRoster, unmountImprove, unmountConnections]) await step()
  }
  const ui = ctx.inject(['remote.crewConnections', 'remote.crewImprove', 'remote.crewRoster', 'remote.crewSlack', 'remote.credentials'], (inner) => {
    const remote = inner.remote
    // Set while core declares `sidebar.sections`. Only the dsh that has it also lets a chat outside any workspace
    // take input; elsewhere a member's chat opens in the latest workspace instead.
    // shortcut: the slot stands in for the composer fix; check the dsh version once both ship upstream.
    let ownChats = false
    const roster = new CrewRoster(inner.sessions.list, inner.uiSession.sessionStatus, inner.workspaces.list, t, {
      openSession: (sessionId) => { inner.uiWorkspace.openSession(sessionId) },
      startInWorkspace: (agentPreset, workspaceId) => { inner.uiWorkspace.startSession(workspaceId, { agentPreset }) },
      createChat: async (agentPreset) => {
        const workspaceId = ownChats ? undefined : latestWorkspace(inner.workspaces.list.getSnapshot())
        if (workspaceId !== undefined) {
          try {
            return await inner.uiWorkspace.connectWorkspace(workspaceId, { agentPreset })
          } catch (_error: unknown) {
            // The workspace notice already reports a refused creation.
            return undefined
          }
        }
        const directory = await settle(() => remote.crewConnections.memberDirectory(agentPreset))
        if (directory === undefined || !directory.ok) return undefined
        try {
          return await inner.sessions.create({ cwd: directory.path, agentPreset })
        } catch (_error: unknown) {
          // The Host refused or the reply was lost; the surface reports that the chat could not open.
          return undefined
        }
      },
    }, {
      state: () => settle(() => remote.crewRoster.state()),
      save: member => settle(() => remote.crewRoster.saveMember(member)),
      remove: id => settle(() => remote.crewRoster.deleteMember(id)),
    })
    inner.reflect.provide('crew', roster)
    void roster.refresh()
    // Another window or the phone may have changed the crew; read it again when this window comes back.
    const onFocus = () => { void roster.refresh() }
    inner.effect(() => { window.addEventListener('focus', onFocus); return () => { window.removeEventListener('focus', onFocus) } }, 'crew-agents-ui: roster focus')
    const store = new ConnectionsStore({
      googleStatus: () => settle(() => remote.crewConnections.googleStatus()),
      describe: refs => settle(() => remote.credentials.describe([...refs])),
      set: async (ref: CrewSecretRef, value: string) => await settle(async () => {
        const result = await remote.credentials.set(ref, value)
        return result.ok ? { ok: true, value: true } : result
      }) === true,
      unset: async (ref: CrewSecretRef) => await settle(async () => {
        const result = await remote.credentials.unset(ref)
        return result.ok ? { ok: true, value: true } : result
      }) === true,
      connectGoogle: () => settle(() => remote.crewConnections.connectGoogle()),
      disconnectGoogle: async () => await settle(async () => {
        const result = await remote.crewConnections.disconnectGoogle()
        return result.ok ? { ok: true, value: true } : result
      }) === true,
    })
    const learning = new LearningStore({
      learning: () => settle(() => remote.crewImprove.learning()),
      approve: id => settle(() => remote.crewImprove.approve(id)),
      reject: id => settle(() => remote.crewImprove.reject(id)),
      forget: id => settle(() => remote.crewImprove.forget(id)),
    })
    // Optional: a dsh without the schedule service keeps the catalog undefined and the editor hides Routines.
    // Not in the inject list, so read through `get`, which answers undefined instead of throwing.
    const schedule = () => inner.get('remote.schedule') as Context['remote']['schedule'] | undefined
    const routines = new RoutinesStore({
      catalog: async () => {
        const service = schedule()
        return service === undefined ? undefined : await settle(() => service.catalog())
      },
      create: async request => await settle(async () => {
        const service = schedule()
        if (service === undefined) return { ok: false } as const
        const result = await service.create(request)
        return result.ok ? { ok: true, value: true } : result
      }) === true,
      remove: async id => await settle(async () => {
        const service = schedule()
        if (service === undefined) return { ok: false } as const
        const result = await service.edit({ id: id as ScheduleId, action: 'delete' })
        return result.ok ? { ok: true, value: true } : result
      }) === true,
    })
    void routines.refresh()
    inner.effect(() => remote.$on('schedule/changed', () => { void routines.refresh() }), 'crew-agents-ui: routines')
    const Face = inner.crewFaces.Face
    const hubSelection = new Selection()
    const viewSelection = new Selection()
    const openHub = (section?: string): void => {
      if (section !== undefined) hubSelection.set(section)
      inner.layout.selectPanel(CREW_HUB_ID as MainPanelId)
    }
    inner.slots.inject('main', () => inner.slots.register({
      name: 'main', key: CREW_HUB_ID, locale: 'crew',
      children: { 'crew.hub.section': { kind: 'list', scope: 'root' } },
      inject: (): CrewHubInjected => ({
        hooks: { sections: slotEntries(inner.slots, 'crew.hub.section'), selected: hubSelection.source, members: roster.members },
        Face, select: (id) => { hubSelection.set(id) },
      }),
    }, CrewHub))
    inner.slots.inject('sidebar.panellist', () => inner.slots.register({
      name: 'sidebar.panellist', id: CREW_HUB_ID, order: 5, locale: 'crew', label: () => t('hub.title'),
    }, CrewHubIcon))
    inner.slots.inject('sidebar.right.pane.tab', () => inner.slots.register({
      name: 'sidebar.right.pane.tab', key: CREW_TAB_ID, locale: 'crew',
      children: { 'crew.activity.view': { kind: 'list', scope: 'session' } },
      inject: (): CrewActivityInjected => ({
        hooks: { views: slotEntries(inner.slots, 'crew.activity.view'), selected: viewSelection.source, members: roster.members },
        Face, select: (id) => { viewSelection.set(id) }, openChat: id => roster.openHome(id), openHub: () => { openHub() },
      }),
    }, CrewActivity))
    inner.slots.inject('crew.hub.section', () => inner.slots.register({
      name: 'crew.hub.section', id: HUB_SECTIONS.members, order: 10, locale: 'crew', label: () => t('hub.members'),
      inject: (): MembersSectionInjected => ({
        hooks: {
          members: roster.members, roster: roster.roster, editRequest: roster.editRequest,
          routines: routines.source, learning: learning.source,
        },
        Face, clearEditRequest: () => { roster.requestEdit(undefined) },
        openChat: id => roster.openHome(id), saveMember: member => roster.save(member), removeMember: id => roster.remove(id),
        addRoutine: async (id, draft) => {
          const home = await roster.homeFor(id)
          if (home === undefined) return t('routine.noChat')
          return await routines.add(routineRequest(draft, home, Intl.DateTimeFormat().resolvedOptions().timeZone))
            ? undefined : t('routine.saveFailed')
        },
        removeRoutine: async id => await routines.remove(id) ? undefined : t('routine.deleteFailed'),
        nameOf: id => roster.name(id), refreshLearning: () => learning.refresh(), decide: (decision, id) => learning.decide(decision, id),
      }),
    }, MembersSection))
    inner.slots.inject('crew.hub.section', () => inner.slots.register({
      name: 'crew.hub.section', id: HUB_SECTIONS.connections, order: 40, locale: 'crew', label: () => t('hub.connections'),
      inject: (): ConnectionsSectionInjected => ({
        hooks: { connections: store.source },
        nameOf: id => roster.name(id),
        slackStatus: () => settle(() => remote.crewSlack.status()),
        slackReconnect: async () => { await settle(() => remote.crewSlack.reconnect()) },
        slackDecide: async (id, action, text) => {
          const result = await settle(() => remote.crewSlack.decide(id, action, text))
          return result === undefined ? t('edit.unreachable') : result.ok ? undefined : result.message
        },
        refresh: () => store.refresh(), save: (ref, value) => store.save(ref, value), remove: ref => store.remove(ref),
        connectGoogle: () => store.connectGoogle(), disconnectGoogle: () => store.disconnectGoogle(),
        openUrl: (url) => { window.open(url, '_blank', 'noopener') },
      }),
    }, ConnectionsSection))
    inner.slots.inject('sidebar.sections', () => {
      ownChats = true
      const off = inner.slots.register({
        name: 'sidebar.sections', id: 'crew', order: 10, locale: 'crew',
        inject: (): CrewSectionInjected => ({
          hooks: { members: roster.members, workspaces: inner.workspaces.list }, Face,
          openChat: id => roster.openChat(id), startInWorkspace: (id, workspaceId) => { roster.startInWorkspace(id, workspaceId) },
          edit: (id) => {
            roster.requestEdit(id)
            openHub(HUB_SECTIONS.members)
          },
        }),
      }, CrewSection)
      return () => { ownChats = false; off() }
    })
    // Member chats live in the Crew tab, not the sidebar's Ungrouped bucket. Stock dsh has no hideUngrouped.
    if (typeof inner.uiWorkspace.hideUngrouped === 'function') {
      inner.effect(() => {
        let release = (): void => {}
        const publish = (): void => {
          const inWorkspace = new Set(inner.workspaces.list.getSnapshot().items.flatMap(item => item.sessionIds))
          const members = new Set(roster.members.getSnapshot().map(member => member.id))
          const next = inner.uiWorkspace.hideUngrouped('crew', memberChats(inner.sessions.list.getSnapshot(), inWorkspace, members))
          release()
          release = next
        }
        const off = [inner.sessions.list, inner.workspaces.list, roster.members].map(source => source.subscribe(publish))
        publish()
        return () => { for (const stop of off) stop(); release() }
      }, 'crew-agents-ui: hide member chats')
    }
    // Errands need the goal service; read it through `get`, which answers undefined on a dsh without one.
    const goals = () => inner.get('remote.goals') as Context['remote']['goals'] | undefined
    const goalOk = async (call: () => Promise<{ readonly ok: boolean }>): Promise<boolean> => {
      try { return (await call()).ok } catch (_error: unknown) { return false }
    }
    const errandsInjected = (): ErrandsPageInjected => ({
      hooks: {
        errands: errandsSource(inner.sessions.list, inner.uiSession.sessionStatus),
        available: { getSnapshot: () => goals() !== undefined, subscribe: () => () => {} },
      },
      open: (sessionId) => { inner.uiWorkspace.openSession(sessionId) },
      start: async (objective, rounds) => {
        const lead = roster.roster.getSnapshot().records.find(record => record.lead === true)?.id ?? 'crew-chief'
        const result = await startErrand({
          directory: async () => {
            const folder = await settle(() => remote.crewConnections.errandDirectory())
            return folder?.ok === true ? folder.path : undefined
          },
          create: async (cwd) => {
            try { return await inner.sessions.create({ cwd, agentPreset: lead }) } catch (_error: unknown) { return undefined }
          },
          open: (sessionId) => { inner.uiWorkspace.openSession(sessionId) },
          setGoal: async (sessionId, text, maxGoalRounds) => {
            const service = goals()
            return service !== undefined && await goalOk(() => service.create(sessionId, { objective: text, maxGoalRounds }))
          },
          sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
        }, objective, rounds)
        return 'failure' in result ? t(result.failure) : undefined
      },
      act: async (errand, action) => {
        const service = goals()
        if (service === undefined || errand.goal === undefined) return t('errand.actFailed')
        const ref = errand.goal
        const ok = await goalOk(() => action === 'pause' ? service.pause(errand.sessionId, ref)
          : action === 'resume' ? service.resume(errand.sessionId, ref) : service.clear(errand.sessionId, ref))
        return ok ? undefined : t('errand.actFailed')
      },
    })
    inner.slots.inject('crew.hub.section', () => inner.slots.register({
      name: 'crew.hub.section', id: HUB_SECTIONS.errands, order: 20, locale: 'crew', label: () => t('hub.errands'), inject: errandsInjected,
    }, ErrandsPage))
    // A new chat opens first, then gets the first message once its binding exists.
    const startChat = async (id: CrewMemberId, text: string): Promise<boolean> => {
      const created = await roster.openNew(id)
      if (created === undefined) return false
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const session = inner.sessions.binding(created)?.session
        if (session !== undefined) {
          const result = await session.prompt([{ type: 'text', text }], 'queue').catch(() => undefined)
          return result?.ok === true
        }
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      return false
    }
    // A "Chats" tab beside Chat: pick a member, start a new chat with them, and reopen their earlier chats.
    inner.slots.inject('conversation.view', () => inner.slots.register({
      name: 'conversation.view', id: CHATS_VIEW_ID, order: 5, locale: 'crew', label: () => t('chats.tab'),
      inject: (): ChatsViewInjected => ({
        hooks: { members: roster.members, sessions: inner.sessions.list }, Face,
        startChat: (id, text) => startChat(id, text),
        openSession: (sessionId) => { inner.uiWorkspace.openSession(sessionId) },
      }),
    }, ChatsView))
    inner.slots.inject('conversation.session.header.actions', () => inner.slots.register({
      name: 'conversation.session.header.actions', id: 'crew-member', order: -20, locale: 'crew',
      inject: (): CrewHeaderInjected => ({ hooks: { members: roster.members }, Face }),
    }, CrewHeader))
  })
  try { await ui } catch (error: unknown) { await ui.dispose(); await unmount(); throw error }
  return async () => { await ui.dispose(); await unmount() }
}
