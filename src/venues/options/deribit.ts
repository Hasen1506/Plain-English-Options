// Deribit options, prices only. Uses the USDC-settled contracts: the coin-settled
// ones pay in the coin itself, so their loss in dollars has no fixed limit.
// One public WebSocket: contracts once, then a ticker per contract of the chosen date.

import type { Instrument, Ticker } from "../../lib/ticker.ts";
import { IDLE_MS, dayKey, dec, list, num, obj, pos, type OptionFeed } from "./types.ts";

export const DERIBIT_WS = "wss://www.deribit.com/ws/api/v2";
/** Trading fee: 0.03% of the coin's price (sent with each contract), never above 12.5% of the option's price. */
const FEE_CAP = 0.125;
/** Taken from options that pay out at the end: 0.015% of the coin's price, same 12.5% ceiling. */
const END_FEE = 0.00015;
const RETRY_MS = 3_000;
const PING_MS = 5_000;

export function parseDeribitInstrument(r: Record<string, unknown>): Instrument | null {
  const name = r.instrument_name, strike = pos(r.strike), ms = pos(r.expiration_timestamp);
  const type = r.option_type === "call" ? "C" : r.option_type === "put" ? "P" : null;
  const tickSize = dec(r.tick_size), amount = dec(r.min_trade_amount);
  if (typeof name !== "string" || typeof r.base_currency !== "string" || !strike || !ms || !type || !tickSize || !amount) return null;
  if (r.instrument_type !== "linear" || r.settlement_currency !== "USDC") return null;
  return {
    name,
    currency: r.base_currency,
    type,
    strike,
    expiry: ms / 1000,
    expiryKey: dayKey(ms),
    isActive: r.is_active === true && r.state === "open",
    deactivation: ms / 1000,
    tickSize,
    minAmount: amount,
    maxAmount: "1000000000",
    amountStep: amount,
    takerFeeRate: num(r.taker_commission) ?? 0.0003,
    baseFee: 0,
    markFeeCap: FEE_CAP,
    assetAddress: "",
    subId: "",
  };
}

export function parseDeribitTicker(r: Record<string, unknown>): Ticker | null {
  const index = pos(r.index_price);
  if (!index || r.state !== "open") return null;
  const iv = pos(r.mark_iv);
  return {
    ts: num(r.timestamp) ?? 0,
    ask: pos(r.best_ask_price) ?? 0,
    askSize: pos(r.best_ask_amount) ?? 0,
    bid: pos(r.best_bid_price) ?? 0,
    bidSize: pos(r.best_bid_amount) ?? 0,
    mark: pos(r.mark_price) ?? 0,
    index,
    iv: iv ? iv / 100 : null,
    forward: pos(r.underlying_price),
    delta: num(obj(r.greeks).delta),
    minPrice: pos(r.min_price),
    maxPrice: pos(r.max_price),
    change24h: null,
  };
}

export function createDeribitFeed(now: () => number, changed: () => void): OptionFeed {
  let ws: WebSocket | null = null;
  let link: "connecting" | "open" | "down" = "connecting";
  let ins: Map<string, Instrument[]> | null = null;
  const index: Record<string, number> = {};
  let want = ""; // coin|date being priced
  let names: string[] = [];
  let tk: Record<string, Ticker> = {};
  const seen = new Set<string>(); // contracts of this date that have sent a first price
  let heard = 0, asked = 0, retryAt = 0, nextId = 1;
  let timer: ReturnType<typeof setInterval> | null = null;
  const reply = new Map<number, (r: unknown) => void>();

  const send = (method: string, params: object, then?: (r: unknown) => void) => {
    if (ws?.readyState !== 1) return;
    const id = nextId++;
    if (then) reply.set(id, then);
    ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  };
  const channels = (l: string[]) => l.map((n) => `ticker.${n}.agg2`);

  function subscribe() {
    const [coin, key] = want.split("|");
    const next = (ins?.get(coin!) ?? []).filter((i) => i.expiryKey === key && i.isActive).map((i) => i.name);
    if (names.length) send("public/unsubscribe", { channels: channels(names) });
    names = next;
    tk = {};
    seen.clear();
    if (next.length) send("public/subscribe", { channels: channels(next) });
  }
  function drop(next: typeof link) {
    const s = ws;
    ws = null;
    link = next;
    names = [];
    tk = {};
    seen.clear();
    reply.clear();
    if (s) {
      s.onopen = s.onmessage = s.onclose = s.onerror = null;
      s.close();
    }
  }
  function open() {
    if (ws || now() < retryAt) return;
    retryAt = now() + RETRY_MS;
    const s = new WebSocket(DERIBIT_WS);
    ws = s;
    heard = now();
    s.onopen = () => {
      link = "open";
      heard = now();
      send("public/get_instruments", { currency: "USDC", kind: "option", expired: false }, (r) => {
        const m = new Map<string, Instrument[]>();
        for (const x of list(r)) {
          const i = parseDeribitInstrument(x);
          if (i) m.set(i.currency, [...(m.get(i.currency) ?? []), i]);
        }
        if (!m.size) return;
        ins = m;
        for (const c of m.keys())
          send("public/get_index_price", { index_name: `${c.toLowerCase()}_usdc` }, (p) => {
            const v = pos(obj(p).index_price);
            if (v) index[c] = v;
          });
        subscribe();
        changed();
      });
    };
    s.onmessage = (ev) => {
      let m: Record<string, unknown>;
      try {
        m = obj(JSON.parse(String(ev.data)));
      } catch {
        return;
      }
      heard = now();
      if (typeof m.id === "number") {
        reply.get(m.id)?.(m.result);
        reply.delete(m.id);
        return;
      }
      const d = obj(obj(m.params).data), n = d.instrument_name;
      if (typeof n !== "string" || !names.includes(n)) return;
      seen.add(n);
      const t = parseDeribitTicker(d);
      if (t) {
        tk[n] = t;
        index[want.split("|")[0]!] = t.index;
      } else delete tk[n];
    };
    s.onclose = s.onerror = () => drop("down");
    timer ??= setInterval(() => {
      if (now() - asked > IDLE_MS) {
        drop("connecting");
        clearInterval(timer!);
        timer = null;
        return;
      }
      if (ws && now() - heard > 3 * PING_MS) drop("down");
      send("public/test", {});
    }, PING_MS);
  }

  return {
    id: "deribit",
    name: "Deribit",
    coins: () => {
      const order = ["ETH", "BTC", "SOL", "HYPE", "XRP"]; // the rest follow
      const at = (c: string) => (order.indexOf(c) + 1 || order.length + 1);
      return [...(ins?.keys() ?? [])].sort((a, b) => at(a) - at(b)).map((id) => ({ id, price: index[id] ?? null }));
    },
    instruments: (c) => (ins ? (ins.get(c) ?? []) : null),
    watch(coin, key) {
      asked = now();
      open();
      const w = key ? `${coin}|${key}` : "";
      if (w === want) return;
      want = w;
      if (ins) subscribe();
    },
    // every price on sale is pushed the moment it changes, so they are as fresh as the connection
    prices: (coin, key) => (want === `${coin}|${key}` && names.length && seen.size === names.length ? { tk, at: heard } : null),
    link: () => link,
    endFee: (x, payout) => Math.min(END_FEE * x, FEE_CAP * payout),
  };
}
