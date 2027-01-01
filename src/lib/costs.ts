// What a trade costs to get into, and when that is too much.

import type { SpreadQuote } from "./spread.ts";

/**
 * Above this share of the money at risk, the app says there is no good trade here.
 * On live prices (2027-01-01, 285 ideas) ETH and BTC sat near 4%, most SOL and LIT ideas above 10%.
 */
export const MAX_COST_SHARE = 0.1;

export interface EntryCost {
  cost: number; // fees, plus what is paid above the exchange's own fair price
  share: number; // of the most the trade can lose
  tooMuch: boolean;
}

/** Fees and the price gap. If the prices are fair, this is what the trade loses on average. */
export function entryCost(q: SpreadQuote, endFee = 0): EntryCost {
  const { long, short } = q.legs;
  const fair = q.n * (long.ticker.mark - short.ticker.mark);
  const gap = long.ticker.mark > 0 && short.ticker.mark > 0 ? Math.max(0, q.cost - fair) : 0;
  const cost = gap + q.fees + endFee;
  const share = q.maxLoss > 0 ? cost / q.maxLoss : 1;
  return { cost, share, tooMuch: share > MAX_COST_SHARE };
}

/** What buying and selling straight back would lose: the whole gap on both options, and fees twice. Null when nobody would take the other side. */
export function closeNowCost(q: SpreadQuote): number | null {
  const bid = q.legs.long.ticker.bid, ask = q.legs.short.ticker.ask;
  return bid > 0 && ask > 0 ? q.maxLoss - q.n * (bid - ask) + q.fees : null;
}
