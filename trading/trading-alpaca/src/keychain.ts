/**
 * Alpaca keys from one macOS Keychain item, read once per process.
 *
 * The item holds `KEYID:SECRET` and trusts no app, so every read asks the user; agents running as the user cannot read
 * it without the same prompt. The first read's answer, keys or none, is kept for the life of the process, so the user is
 * asked once per launch and a refusal does not ask again until dsh restarts.
 * @module
 */
import { execFile } from 'node:child_process'
import type { AlpacaKeys } from './types.ts'

/** Runs `security` and returns its standard output; rejects when it exits non-zero. */
export type SecurityRunner = (args: readonly string[]) => Promise<string>

const runSecurity: SecurityRunner = args => new Promise((resolve, reject) => {
  execFile('/usr/bin/security', [...args], { timeout: 120_000 }, (error, stdout) => {
    if (error) reject(error)
    else resolve(stdout)
  })
})

/**
 * Parse the item's `KEYID:SECRET` text.
 * @param text - the password as `security -w` prints it.
 * @returns the keys, or undefined when the text is not two non-empty parts.
 */
export function parseKeychainKeys(text: string): AlpacaKeys | undefined {
  const value = text.trim()
  const split = value.indexOf(':')
  if (split <= 0 || split === value.length - 1) return undefined
  return { keyId: value.slice(0, split), secret: value.slice(split + 1) }
}

/**
 * A reader for the keys in Keychain item `service` (account `alpaca`), asked at most once per process.
 * @param service - the Keychain item's service name.
 * @param warn - logs why the keys could not be read, without any key material.
 * @param run - runs `security`; the real binary by default.
 * @returns a function resolving the keys, or undefined when the item is missing, unreadable, refused, or malformed.
 */
export function keychainKeys(
  service: string, warn: (message: string) => void, run: SecurityRunner = runSecurity,
): () => Promise<AlpacaKeys | undefined> {
  let read: Promise<AlpacaKeys | undefined> | undefined
  return () => read ??= (async () => {
    if (process.platform !== 'darwin') {
      warn(`trading-alpaca: keychainService "${service}" is set, but the Keychain exists only on macOS`)
      return undefined
    }
    try {
      const keys = parseKeychainKeys(await run(['find-generic-password', '-s', service, '-a', 'alpaca', '-w']))
      if (keys === undefined) warn(`trading-alpaca: Keychain item "${service}" does not hold KEYID:SECRET`)
      return keys
    } catch {
      warn(`trading-alpaca: Keychain item "${service}" was not read (missing, or access refused); restart dsh to ask again`)
      return undefined
    }
  })()
}
