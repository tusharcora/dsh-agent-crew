import { describe, expect, it, vi } from 'vitest'
import { activeId, Selection, slotEntries, type CrewSlot } from '../src/client/hub.ts'

/** A slot ledger holding list entries for one slot, with a way to change them. */
function ledger(initial: { id: string; order?: number; label?: string | (() => string) }[]) {
  let entries = initial
  const listeners = new Set<() => void>()
  return {
    slots: {
      entriesOfSlot: (_name: CrewSlot) => entries.map(options => ({ options })),
      subscribe: (_name: CrewSlot, listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    },
    set: (next: typeof initial) => { entries = next; for (const listener of listeners) listener() },
  }
}

describe('crew hub', () => {
  it('lists sections by order with resolved labels and keeps the snapshot stable until they change', () => {
    const { slots, set } = ledger([{ id: 'members', order: 10, label: () => 'Members' }, { id: 'today', order: 0, label: 'Today' }])
    const source = slotEntries(slots, 'crew.hub.section')
    const first = source.getSnapshot()
    expect(first).toEqual([{ id: 'today', label: 'Today' }, { id: 'members', label: 'Members' }])
    expect(source.getSnapshot()).toBe(first)
    const listener = vi.fn()
    source.subscribe(listener)
    set([{ id: 'today', order: 0, label: 'Today' }])
    expect(listener).toHaveBeenCalledOnce()
    expect(source.getSnapshot()).toEqual([{ id: 'today', label: 'Today' }])
  })

  it('shows the selection when registered, else the first section', () => {
    const entries = [{ id: 'today', label: 'Today' }, { id: 'members', label: 'Members' }]
    expect(activeId(entries, 'members')).toBe('members')
    expect(activeId(entries, 'gone')).toBe('today')
    expect(activeId(entries, undefined)).toBe('today')
    expect(activeId([], 'members')).toBeUndefined()
  })

  it('notifies on a changed selection only', () => {
    const selection = new Selection()
    const listener = vi.fn()
    selection.source.subscribe(listener)
    selection.set('members')
    selection.set('members')
    expect(listener).toHaveBeenCalledOnce()
    expect(selection.source.getSnapshot()).toBe('members')
  })
})
