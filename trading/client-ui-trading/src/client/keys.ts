/** The Alpaca keys behind the setup card and Settings → Trading: references from the provider's settings, writes through credentials. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SettingsFormScope } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MarketFeed } from '@deepseek-ai/dsh-experimental-trading'

/**
 * The `trading-alpaca` settings fields the trading UI reads. The account mode is not among them: the panel shows the
 * venue's effective mode from the desk snapshot, which can differ from the configured one.
 */
export interface AlpacaSettings {
  /** Credential reference holding the API key id. */
  apiKeyEnv?: string
  /** Credential reference holding the secret key. */
  secretKeyEnv?: string
  /** Stock market-data feed. */
  feed?: MarketFeed
}

/** The credentials Remote members the keys use. */
export type CredentialsRemote = Pick<Context['remote']['credentials'], 'describe' | 'set'>

/** What the keys form shows. */
export interface KeysState {
  /** The credential reference names of the key id and the secret. */
  readonly refs: { readonly keyId: string; readonly secret: string }
  /** Whether the Host holds a value for each reference. */
  readonly configured: { readonly keyId: boolean; readonly secret: boolean }
  /** Whether the credentials store accepts writes to both references. */
  readonly writable: boolean
  /** Whether a save is in flight. */
  readonly saving: boolean
  /** Whether the last save left a key unsaved. */
  readonly failed: boolean
}

const DEFAULT_REFS = { keyId: 'ALPACA_API_KEY', secret: 'ALPACA_SECRET_KEY' } as const

/** Reads and writes the two Alpaca key references. */
export class KeysController {
  /** The form's snapshot. */
  readonly state: SnapshotStore<KeysState>
  private readonly unsubscribe: () => void

  /**
   * @param scope - the `trading-alpaca` settings scope (names the credential references).
   * @param credentials - the credentials Remote.
   */
  constructor(private readonly scope: SettingsFormScope<AlpacaSettings>, private readonly credentials: CredentialsRemote) {
    this.state = createSnapshotStore<KeysState>({
      refs: this.refs(), configured: { keyId: false, secret: false }, writable: true, saving: false, failed: false,
    })
    this.unsubscribe = scope.subscribe(() => { void this.refresh() })
  }

  private patch(change: Partial<KeysState>): void {
    this.state.set({ ...this.state.getSnapshot(), ...change })
  }

  private ready(): boolean {
    return this.scope.getSnapshot().status === 'ready'
  }

  private refs(): KeysState['refs'] {
    const value = this.scope.getSnapshot().value
    return {
      keyId: value?.apiKeyEnv !== undefined && value.apiKeyEnv !== '' ? value.apiKeyEnv : DEFAULT_REFS.keyId,
      secret: value?.secretKeyEnv !== undefined && value.secretKeyEnv !== '' ? value.secretKeyEnv : DEFAULT_REFS.secret,
    }
  }

  /**
   * Ask the Host whether each referenced key is configured and writable; a refused or failed read keeps the last answer.
   * Nothing is read until the settings scope is ready: before that the reference names are unknown.
   * @returns when the answer is in the snapshot; never rejects.
   */
  async refresh(): Promise<void> {
    if (!this.ready()) return
    const refs = this.refs()
    let response: Awaited<ReturnType<CredentialsRemote['describe']>>
    try {
      response = await this.credentials.describe([refs.keyId, refs.secret])
    } catch (_offline) {
      return // The connection dropped; the reconnect's reference update or the next settings change reads again.
    }
    if (!response.ok) return
    const keyId = response.value[refs.keyId]
    const secret = response.value[refs.secret]
    this.patch({
      refs,
      configured: { keyId: keyId?.configured ?? false, secret: secret?.configured ?? false },
      writable: (keyId?.writable ?? true) && (secret?.writable ?? true),
    })
  }

  /**
   * Re-read the keys when the Host reports a change to one of their references.
   * @param ref - the changed credential reference.
   */
  refreshRef(ref: string): void {
    const refs = this.state.getSnapshot().refs
    if (ref === refs.keyId || ref === refs.secret) void this.refresh()
  }

  /**
   * Write the non-empty keys, then re-read whether the Host holds both. Refused without a write until the settings scope
   * is ready, because the reference names are not known before.
   * @param keyId - API key id; empty leaves the stored one.
   * @param secret - secret key; empty leaves the stored one.
   * @returns whether every write succeeded and both keys are configured afterwards; never rejects.
   */
  async save(keyId: string, secret: string): Promise<boolean> {
    if (!this.ready()) {
      this.patch({ failed: true })
      return false
    }
    const refs = this.refs()
    this.patch({ saving: true, failed: false })
    const results = await Promise.all([this.write(refs.keyId, keyId), this.write(refs.secret, secret)])
    await this.refresh()
    const configured = this.state.getSnapshot().configured
    const ok = results.every(Boolean) && configured.keyId && configured.secret
    this.patch({ saving: false, failed: !ok })
    return ok
  }

  /** Whether one key was written: an empty value is left as stored; a refused or failed write is not. */
  private async write(ref: string, value: string): Promise<boolean> {
    if (value === '') return true
    try {
      return (await this.credentials.set(ref, value)).ok
    } catch (_offline) {
      return false // The connection dropped mid-write; the form reports the keys as not saved.
    }
  }

  /** Release the settings subscription. */
  dispose(): void { this.unsubscribe() }
}
