/** The Crew hub's plumbing: the two slots other crew packages fill, and the observable lists and selection the hub reads. */
import type { HostObservable, SlotLabel } from '@deepseek-ai/dsh-client-ui-slots'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    /** One section of the Crew hub page (Overview, Members, Errands, Workflows, Connections), in ascending `order`. */
    'crew.hub.section': { kind: 'list'; scope: 'root' }
    /** One view of the right panel's Crew tab for the chat on screen (Board, Handoffs, Tools, Desktop), in ascending `order`. */
    'crew.activity.view': { kind: 'list'; scope: 'session' }
  }
}

/** Main-panel key and sidebar entry id of the Crew hub. */
export const CREW_HUB_ID = '@deepseek-ai/dsh-crew-agents-ui/hub'

/** One registered section or view: its id and label, in display order. */
export interface HubEntry {
  readonly id: string
  readonly label: string
}

/** The two list slots the hub reads. */
export type CrewSlot = 'crew.hub.section' | 'crew.activity.view'

/** The slot registry surface the lists read. */
export interface SlotLedger {
  entriesOfSlot: (name: CrewSlot) => readonly { readonly options: { id?: string; order?: number; label?: SlotLabel } }[]
  subscribe: (name: CrewSlot, listener: () => void) => () => void
}

/**
 * The entries of one list slot as an observable, re-read when the slot changes.
 * @param slots - the slot registry.
 * @param name - slot name.
 * @returns entries sorted by order, the same array until something changes.
 */
export function slotEntries(slots: SlotLedger, name: CrewSlot): HostObservable<readonly HubEntry[]> {
  let snapshot: readonly HubEntry[] = []
  const read = (): readonly HubEntry[] => {
    const next = slots.entriesOfSlot(name)
      .flatMap(({ options }) => options.id === undefined ? [] : [{
        id: options.id, order: options.order ?? 0, label: resolveSlotLabel(options.label) ?? options.id,
      }])
      .sort((a, b) => a.order - b.order)
      .map(({ id, label }) => ({ id, label }))
    const same = next.length === snapshot.length
      && next.every((entry, index) => entry.id === snapshot[index]?.id && entry.label === snapshot[index].label)
    if (!same) snapshot = next
    return snapshot
  }
  read()
  return {
    getSnapshot: read,
    subscribe: listener => slots.subscribe(name, () => { read(); listener() }),
  }
}

/** A small value store: the selected section of a surface, shared by everything that opens it. */
export class Selection {
  private value: string | undefined
  private readonly listeners = new Set<() => void>()

  /** The observable selection; undefined means the first entry. */
  readonly source: HostObservable<string | undefined> = {
    getSnapshot: () => this.value,
    subscribe: (listener) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } },
  }

  /**
   * Select a section.
   * @param id - section id.
   */
  set(id: string | undefined): void {
    if (id === this.value) return
    this.value = id
    for (const listener of this.listeners) listener()
  }
}

/**
 * The id to show: the selection when it is registered, otherwise the first entry.
 * @param entries - registered entries in order.
 * @param selected - the stored selection.
 * @returns the active id, or undefined when nothing is registered.
 */
export function activeId(entries: readonly HubEntry[], selected: string | undefined): string | undefined {
  return entries.some(entry => entry.id === selected) ? selected : entries[0]?.id
}
