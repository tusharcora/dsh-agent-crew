import { describe, expect, it, vi } from 'vitest'
import { keychainKeys, parseKeychainKeys } from '../src/keychain.ts'

describe('keychain keys', () => {
  it('parses KEYID:SECRET and refuses anything else', () => {
    expect(parseKeychainKeys('PKID:sec:ret\n')).toEqual({ keyId: 'PKID', secret: 'sec:ret' })
    expect(parseKeychainKeys('')).toBeUndefined()
    expect(parseKeychainKeys('only')).toBeUndefined()
    expect(parseKeychainKeys(':secret')).toBeUndefined()
    expect(parseKeychainKeys('id:')).toBeUndefined()
  })

  it.runIf(process.platform === 'darwin')('asks the Keychain once per process, keeping keys or a refusal', async () => {
    const run = vi.fn(async () => 'PKID:SECRET\n')
    const warn = vi.fn()
    const keys = keychainKeys('dsh-alpaca', warn, run)
    const [first, second] = await Promise.all([keys(), keys()])
    expect(first).toEqual({ keyId: 'PKID', secret: 'SECRET' })
    expect(second).toBe(first)
    await keys()
    expect(run).toHaveBeenCalledOnce()
    expect(run).toHaveBeenCalledWith(['find-generic-password', '-s', 'dsh-alpaca', '-a', 'alpaca', '-w'])

    const refused = vi.fn(async () => { throw new Error('User canceled') })
    const none = keychainKeys('dsh-alpaca', warn, refused)
    expect(await none()).toBeUndefined()
    expect(await none()).toBeUndefined()
    expect(refused).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('restart dsh'))
    expect(warn.mock.calls.flat().join(' ')).not.toContain('SECRET')
  })
})
