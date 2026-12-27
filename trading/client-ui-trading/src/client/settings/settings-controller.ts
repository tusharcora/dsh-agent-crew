/** Settings → Trading forms: live risk limits on `trading-executor`, the equity feed on `trading-alpaca`. */
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  SettingsFormModel, type SettingsFieldSpec, type SettingsFieldState, type SettingsFormActions,
  type SettingsFormScope, type SettingsFormShell,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { parseSymbol } from '@deepseek-ai/dsh-experimental-trading'
import type { AlpacaSettings } from '../keys.ts'

/** The executor's live fields the section edits; shorting and margin are absent because the broker enforces them off. */
export const LIMIT_FIELDS = [
  'maxOrderNotional', 'maxPositionPct', 'dailyLossPct', 'maxOrdersPerDay', 'driftTolerance', 'staleQuoteMs', 'allowlist', 'denylist',
] as const

/** One limit field. */
export type LimitField = typeof LIMIT_FIELDS[number]

/** The largest price drift tolerance, as a fraction; the executor refuses a larger one too. */
export const MAX_DRIFT = 0.05

/** A plain non-negative decimal: no sign, exponent, hex, or other `Number()` spelling. */
const DECIMAL = /^(?:\d+(?:\.\d*)?|\.\d+)$/u

const numberText = (value: unknown, scale: number): string => (typeof value === 'number' ? String(Number((value * scale).toFixed(6))) : '')
const scaled = (text: string, scale: number, max: number, whole = false): ReturnType<SettingsFieldSpec['parse']> => {
  const trimmed = text.trim()
  if (trimmed === '') return { kind: 'clear' }
  if (!DECIMAL.test(trimmed)) return undefined
  // Rounded so a typed 1.1 % stores 0.011, not the division's float residue.
  const value = Number((Number(trimmed) / scale).toFixed(10))
  return Number.isFinite(value) && value <= max && (!whole || Number.isInteger(value)) ? { kind: 'set', value } : undefined
}

/**
 * A non-negative amount field; an empty draft clears it, a negative or non-decimal one blocks the save.
 * @param field - an amount field.
 * @returns the field's spec.
 */
export function amountField(field: string): SettingsFieldSpec {
  return { field, format: value => numberText(value, 1), parse: text => scaled(text, 1, Number.POSITIVE_INFINITY) }
}

/**
 * A whole-number count field; an empty draft clears it, a negative or fractional one blocks the save.
 * @param field - a count field.
 * @returns the field's spec.
 */
export function countField(field: string): SettingsFieldSpec {
  return { field, format: value => numberText(value, 1), parse: text => scaled(text, 1, Number.POSITIVE_INFINITY, true) }
}

/**
 * A fraction field edited as a percent; a negative value or one above `max` blocks the save.
 * @param field - a fraction field.
 * @param max - the largest fraction accepted; 1 (100 %) unless the Host bounds the field tighter.
 * @returns the field's spec.
 */
export function percentField(field: string, max = 1): SettingsFieldSpec {
  return { field, format: value => numberText(value, 100), parse: text => scaled(text, 100, max) }
}

/**
 * A milliseconds field edited in seconds; a negative value blocks the save.
 * @param field - a milliseconds field.
 * @returns the field's spec.
 */
export function secondsField(field: string): SettingsFieldSpec {
  return { field, format: value => numberText(value, 0.001), parse: text => scaled(text, 0.001, Number.POSITIVE_INFINITY) }
}

/**
 * A ticker-list field edited as comma-separated symbols, canonicalized on save; an unknown symbol blocks the save.
 * @param field - a ticker-list field.
 * @returns the field's spec.
 */
export function symbolListField(field: string): SettingsFieldSpec {
  return {
    field,
    format: value => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').join(', ') : ''),
    parse: (text) => {
      const items = text.split(',').map(item => item.trim()).filter(item => item !== '')
      try {
        return { kind: 'set', value: items.map(item => parseSymbol(item).ticker) }
      } catch (_unknown) {
        return undefined // An unknown symbol blocks the save; the field shows as invalid.
      }
    },
  }
}

/**
 * A closed-choice field; any other text blocks the save.
 * @param field - a closed-choice field.
 * @param choices - accepted values.
 * @returns the field's spec.
 */
export function choiceField(field: string, choices: readonly string[]): SettingsFieldSpec {
  return {
    field,
    format: value => (typeof value === 'string' ? value : ''),
    parse: text => (choices.includes(text) ? { kind: 'set', value: text } : undefined),
  }
}

// Bounds mirror the `trading-executor` schema and `liveSettings` (tool-trading config.ts); the executor enforces them too.
const LIMIT_SPECS: readonly SettingsFieldSpec[] = [
  amountField('maxOrderNotional'), percentField('maxPositionPct'), percentField('dailyLossPct'),
  countField('maxOrdersPerDay'), percentField('driftTolerance', MAX_DRIFT), secondsField('staleQuoteMs'),
  symbolListField('allowlist'), symbolListField('denylist'),
]

/** The limits form's snapshot. */
export interface LimitsState extends SettingsFormShell {
  /** Every limit field's draft. */
  readonly fields: Readonly<Record<LimitField, SettingsFieldState>>
}

/**
 * The Alpaca form's snapshot. The account mode is not here: the section shows the venue's effective mode from the desk
 * snapshot, which can differ from the configured one.
 */
export interface AlpacaState extends SettingsFormShell {
  /** The stock market-data feed's draft. */
  readonly feed: SettingsFieldState
}

/**
 * The form's actions, refusing edits and saves until the scope is ready: a draft staged before the stored values
 * arrive would be saved without a revision fence and overwrite them.
 */
function readyActions<T>(form: SettingsFormModel<T>, scope: SettingsFormScope<T>): SettingsFormActions {
  const actions = form.actions()
  const ready = (): boolean => scope.getSnapshot().status === 'ready'
  return {
    edit: (field, text) => { if (ready()) actions.edit(field, text) },
    resetField: (field) => { if (ready()) actions.resetField(field) },
    save: () => { if (ready()) actions.save() },
    discard: actions.discard,
  }
}

/** Both settings forms of the section. */
export class TradingSettingsController {
  private readonly limitsForm: SettingsFormModel<unknown>
  private readonly alpacaForm: SettingsFormModel<AlpacaSettings>
  private readonly limitsFace: SettingsFormActions
  private readonly alpacaFace: SettingsFormActions
  /** Limits form snapshot. */
  readonly limits: SnapshotStore<LimitsState>
  /** Alpaca form snapshot. */
  readonly alpaca: SnapshotStore<AlpacaState>

  /**
   * @param executor - the `trading-executor` settings scope.
   * @param alpaca - the `trading-alpaca` settings scope.
   */
  constructor(executor: SettingsFormScope<unknown>, alpaca: SettingsFormScope<AlpacaSettings>) {
    this.limitsForm = new SettingsFormModel(executor, [...LIMIT_SPECS], [])
    this.alpacaForm = new SettingsFormModel(alpaca, [choiceField('feed', ['iex', 'sip'])], [])
    this.limitsFace = readyActions(this.limitsForm, executor)
    this.alpacaFace = readyActions(this.alpacaForm, alpaca)
    // Built from LIMIT_FIELDS itself, so every key of the record is present.
    const fields = (): Record<LimitField, SettingsFieldState> =>
      Object.fromEntries(LIMIT_FIELDS.map(field => [field, this.limitsForm.field(field)])) as Record<LimitField, SettingsFieldState>
    this.limits = this.limitsForm.bind(() => ({ ...this.limitsForm.shell(), fields: fields() }))
    this.alpaca = this.alpacaForm.bind(() => ({ ...this.alpacaForm.shell(), feed: this.alpacaForm.field('feed') }))
  }

  /**
   * The limits form's edit, reset, save, and discard actions; edits and saves are refused until the form is ready.
   * @returns the actions.
   */
  limitsActions(): SettingsFormActions { return this.limitsFace }

  /**
   * The Alpaca form's actions; edits and saves are refused until the form is ready.
   * @returns the actions.
   */
  alpacaActions(): SettingsFormActions { return this.alpacaFace }

  /** Release both forms' subscriptions. */
  dispose(): void {
    this.limitsForm.dispose()
    this.alpacaForm.dispose()
  }
}
