// Delta Exchange India options, prices only, from its public REST API (it allows
// calls from web pages). Contracts are fixed slices of a coin, quoted and settled in dollars.

import type { Instrument, Ticker } from "../../lib/ticker.ts";
import { IDLE_MS, dayKey, dec, list, num, obj, pos, type OptionFeed } from "./types.ts";

export const DELTA_API = "https://api.india.delta.exchange";
const COINS = ["ETH", "BTC"];
/** Indian goods and services tax, added on top of every fee. */
const GST = 1.18;
const REFRESH_MS = 5_000;
const TIMEOUT_MS = 10_000;

export function parseDeltaProduct(r: Record<string, unknown>): Instrument | null {
  const ms = typeof r.settlement_time === "string" ? Date.parse(r.settlement_time) : NaN;
  const coin = obj(r.underlying_asset).symbol, strike = pos(r.strike_price), step = dec(r.contract_value), tickSize = dec(r.tick_size);
  const type = r.contract_type === "call_options" ? "C" : r.contract_type === "put_options" ? "P" : null;
  const rate = num(r.taker_commission_rate), cap = num(obj(r.product_specs).premium_commission_rate);
  if (typeof r.symbol !== "string" || typeof coin !== "string" || !(ms > 0) || !strike || !step || !tickSize || !type || rate === null || cap === null) return null;
  return {
    name: r.symbol,
    currency: coin,
    type,
    strike,
    expiry: ms / 1000,
    expiryKey: dayKey(ms),
    isActive: r.state === "live" && r.trading_status === "operational",
    deactivation: ms / 1000,
    tickSize,
    minAmount: step,
    maxAmount: dec((pos(r.position_size_limit) ?? 1e6) * Number(step))!,
    amountStep: step,
    takerFeeRate: rate * GST,
    baseFee: 0,
    markFeeCap: cap * GST,
    assetAddress: "",
    subId: "",
  };
}

export function parseDeltaTicker(r: Record<string, unknown>): Ticker | null {
  const index = pos(r.spot_price), slice = pos(r.contract_value);
  if (!index || !slice || r.product_trading_status !== "operational") return null;
  const q = obj(r.quotes), band = obj(r.price_band), g = obj(r.greeks);
  return {
    ts: (num(r.timestamp) ?? 0) / 1000,
    ask: pos(q.best_ask) ?? 0,
    askSize: (pos(q.ask_size) ?? 0) * slice,
    bid: pos(q.best_bid) ?? 0,
    bidSize: (pos(q.bid_size) ?? 0) * slice,
    mark: pos(r.mark_price) ?? 0,
    index,
    iv: pos(r.mark_vol) ?? pos(q.mark_iv),
    forward: null,
    delta: num(g.delta),
    minPrice: pos(band.lower_limit),
    maxPrice: pos(band.upper_limit),
    change24h: null,
  };
}

export function createDeltaFeed(now: () => number, changed: () => void): OptionFeed {
  const ins: Record<string, Instrument[]> = {};
  const index: Record<string, number> = {};
  const book: Record<string, { tk: Record<string, Ticker>; at: number }> = {};
  const busy = new Set<string>();
  const next: Record<string, number> = {};
  let link: "connecting" | "open" | "down" = "connecting";
  let asked = 0;

  /** At most one call per `key` at a time, and not again before `every` ms. */
  function get(key: string, path: string, every: number, use: (r: Record<string, unknown>[], at: number) => void) {
    if (busy.has(key) || now() < (next[key] ?? 0)) return;
    busy.add(key);
    const at = now(); // prices are no newer than the moment they were asked for
    fetch(DELTA_API + path, { signal: AbortSignal.timeout(TIMEOUT_MS) })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j) => {
        const l = list(obj(j).result);
        link = "open";
        next[key] = now() + every;
        use(l, at);
      })
      .catch(() => {
        link = "down";
        next[key] = now() + REFRESH_MS;
      })
      .finally(() => {
        busy.delete(key);
        if (now() - asked < IDLE_MS) changed();
      });
  }

  return {
    id: "delta",
    name: "Delta India",
    coins: () => COINS.filter((c) => !ins[c] || ins[c].length).map((id) => ({ id, price: index[id] ?? null })),
    instruments: (c) => ins[c] ?? null,
    watch(coin, key) {
      asked = now();
      for (const c of COINS)
        get(`products ${c}`, `/v2/products?contract_types=call_options,put_options&states=live&page_size=1000&underlying_asset_symbols=${c}`, 600_000, (l) => {
          ins[c] = l.map(parseDeltaProduct).filter((i): i is Instrument => i !== null && i.currency === c);
        });
      if (!key || !COINS.includes(coin)) return;
      const k = `${coin}|${key}`;
      get(k, `/v2/tickers?contract_types=call_options,put_options&underlying_asset_symbols=${coin}&expiry_date=${key.slice(6)}-${key.slice(4, 6)}-${key.slice(0, 4)}`, REFRESH_MS, (l, at) => {
        const tk: Record<string, Ticker> = {};
        for (const r of l) {
          const t = parseDeltaTicker(r);
          if (!t || typeof r.symbol !== "string") continue;
          tk[r.symbol] = t;
          index[coin] = t.index;
        }
        book[k] = { tk, at };
      });
    },
    prices: (coin, key) => book[`${coin}|${key}`] ?? null,
    link: () => link,
    // Delta's help pages confirm a fee at the end but not its rate; assumed equal to the trading fee
    endFee: (x, payout) => {
      const i = Object.values(ins)[0]?.[0];
      return i ? Math.min(i.takerFeeRate * x, i.markFeeCap * payout) : 0;
    },
  };
}
