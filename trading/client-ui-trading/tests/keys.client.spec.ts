import { describe, expect, it, vi } from 'vitest'
import { KeysController } from '../src/client/keys.ts'

function scope(value: { apiKeyEnv?: string; secretKeyEnv?: string } | undefined,
  status: 'loading' | 'ready' | 'unavailable' = 'ready') {
  const listeners = new Set<() => void>()
  let snapshot = { status, value, base: {}, user: {}, writable: true, revision: 1 }
  return {
    listeners,
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    mutate: vi.fn(async () => true),
    change(next: typeof value, ready: typeof status = 'ready') {
      snapshot = { ...snapshot, value: next, status: ready }
      for (const listener of listeners) listener()
    },
  }
}

describe('KeysController', () => {
  it('reads both references, writes both keys, and reports the configured state the Host returns', async () => {
    const configured = new Map<string, boolean>([['ALPACA_API_KEY', false], ['ALPACA_SECRET_KEY', false]])
    const credentials = {
      describe: vi.fn(async (refs: string[]) => ({ ok: true as const,
        value: Object.fromEntries(refs.map(ref => [ref, { configured: configured.get(ref) ?? false, writable: true }])) })),
      set: vi.fn(async (ref: string) => { configured.set(ref, true); return { ok: true as const, value: undefined } }),
    }
    const form = scope(undefined)
    const keys = new KeysController(form, credentials)
    await keys.refresh()
    expect(keys.state.getSnapshot()).toEqual({ refs: { keyId: 'ALPACA_API_KEY', secret: 'ALPACA_SECRET_KEY' },
      configured: { keyId: false, secret: false }, writable: true, saving: false, failed: false })
    expect(await keys.save('id', 'secret')).toBe(true)
    expect(credentials.set.mock.calls).toEqual([['ALPACA_API_KEY', 'id'], ['ALPACA_SECRET_KEY', 'secret']])
    expect(keys.state.getSnapshot().configured).toEqual({ keyId: true, secret: true })
    expect(await keys.save('id-2', '')).toBe(true)
    expect(credentials.set.mock.calls.at(-1)).toEqual(['ALPACA_API_KEY', 'id-2'])
    keys.dispose()
    expect(form.listeners.size).toBe(0)
  })

  it('follows renamed references, refreshes on a reference update, and reports a refused write', async () => {
    const form = scope({ apiKeyEnv: 'MY_KEY', secretKeyEnv: 'MY_SECRET' })
    const credentials = {
      describe: vi.fn(async (refs: string[]) => ({ ok: true as const,
        value: Object.fromEntries(refs.map(ref => [ref, { configured: false, writable: ref !== 'LOCKED' }])) })),
      set: vi.fn(async () => ({ ok: false as const, error: new Error('refused') })),
    }
    const keys = new KeysController(form, credentials as never)
    await keys.refresh()
    expect(keys.state.getSnapshot().refs).toEqual({ keyId: 'MY_KEY', secret: 'MY_SECRET' })
    form.change({ apiKeyEnv: 'LOCKED', secretKeyEnv: 'MY_SECRET' })
    await vi.waitFor(() => { expect(keys.state.getSnapshot().writable).toBe(false) })
    keys.refreshRef('OTHER')
    keys.refreshRef('MY_SECRET')
    await vi.waitFor(() => { expect(credentials.describe.mock.calls.length).toBeGreaterThanOrEqual(3) })
    expect(await keys.save('', 'secret')).toBe(false)
    expect(credentials.set.mock.calls).toEqual([['MY_SECRET', 'secret']])
    expect(keys.state.getSnapshot()).toMatchObject({ failed: true, saving: false })
    keys.dispose()
  })

  it('keeps the last answer when the Host refuses the read, and treats unreported references as missing', async () => {
    const form = scope({ apiKeyEnv: '', secretKeyEnv: '' })
    const describe = vi.fn()
      .mockResolvedValue({ ok: true, value: {} })
      .mockResolvedValueOnce({ ok: true, value: {} })
      .mockResolvedValueOnce({ ok: false, error: new Error('down') })
    const keys = new KeysController(form, { describe, set: vi.fn() })
    await keys.refresh()
    expect(describe).toHaveBeenCalledWith(['ALPACA_API_KEY', 'ALPACA_SECRET_KEY'])
    const answered = keys.state.getSnapshot()
    expect(answered).toMatchObject({ configured: { keyId: false, secret: false }, writable: true })
    await keys.refresh()
    expect(keys.state.getSnapshot()).toBe(answered)
    keys.refreshRef('ALPACA_API_KEY')
    await vi.waitFor(() => { expect(describe).toHaveBeenCalledTimes(3) })
    keys.dispose()
  })

  it('neither reads nor writes the keys until the settings scope is ready', async () => {
    const form = scope(undefined, 'loading')
    const describe = vi.fn().mockResolvedValue({ ok: true, value: { MY_KEY: { configured: true, writable: true } } })
    const set = vi.fn()
    const keys = new KeysController(form, { describe, set })
    await keys.refresh()
    expect(await keys.save('id', 'secret')).toBe(false)
    expect(describe).not.toHaveBeenCalled()
    expect(set).not.toHaveBeenCalled()
    expect(keys.state.getSnapshot()).toMatchObject({ failed: true, saving: false })
    form.change({ apiKeyEnv: 'MY_KEY' })
    await vi.waitFor(() => { expect(describe).toHaveBeenCalledWith(['MY_KEY', 'ALPACA_SECRET_KEY']) })
    keys.dispose()
  })

  it('reports a write lost with the connection as not saved and keeps the last answer when the read fails', async () => {
    const describe = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: { ALPACA_API_KEY: { configured: true, writable: true } } })
      .mockRejectedValue(new Error('connection lost'))
    const set = vi.fn().mockRejectedValue(new Error('connection lost'))
    const keys = new KeysController(scope(undefined), { describe, set })
    await keys.refresh()
    expect(await keys.save('id', 'secret')).toBe(false)
    expect(keys.state.getSnapshot()).toMatchObject({ configured: { keyId: true, secret: false }, saving: false, failed: true })
    keys.dispose()
  })
})
