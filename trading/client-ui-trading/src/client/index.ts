/** Browser entry: mounts the trading gateway's Remote and registers the Trading panel, approval card, tool views, and settings. */
import type { Context } from '@deepseek-ai/cordis'
import tradingRemote from '@deepseek-ai/dsh-experimental-trading-gateway/remote'
import { mountTradingUi } from './mount.ts'

export { inject } from './mount.ts'
export type { TradingKey } from './locales.ts'

/**
 * Register the trading UI on the Client Context.
 * @param ctx - Client Context with the declared `inject` services.
 * @returns the disposer that withdraws the UI and the Remote mount.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountTradingUi(ctx, tradingRemote)
}
