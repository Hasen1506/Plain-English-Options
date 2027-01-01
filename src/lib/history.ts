// Order and trade history, and realised P&L per closed spread.
// A leg is closed when its traded amounts net to zero; its P&L is the cash it
// produced (sells − buys) minus every fee. Two closed legs of the same
// currency, expiry and type, one opened long and one opened short with the same
// total size, form a closed spread; its P&L is the sum of the two legs.
// Settlement at expiry is not a trade: settledAsTrades turns what the exchange paid
// out at the end into the closing trade it stands for.

export interface TradeRow {
  tradeId: string;
  orderId: string;
  instrument: string;
  direction: "buy" | "sell";
  price: number;
  amount: number;
  fee: number;
  timestamp: number;
  realizedPnl: number | null;
}

export interface OrderRow {
  orderId: string;
  instrument: string;
  direction: "buy" | "sell";
  amount: number;
  filled: number;
  limitPrice: number;
  avgPrice: number;
  status: string;
  timestamp: number;
  label: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown, d = 0) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : d;
};

export function parseTrades(raw: unknown): TradeRow[] {
  const list = isObj(raw) && Array.isArray(raw.trades) ? raw.trades : Array.isArray(raw) ? raw : [];
  const out: TradeRow[] = [];
  for (const t of list) {
    if (!isObj(t) || typeof t.instrument_name !== "string") continue;
    const amount = num(t.trade_amount, NaN);
    if (!(amount > 0)) continue;
    out.push({
      tradeId: String(t.trade_id ?? ""),
      orderId: String(t.order_id ?? ""),
      instrument: t.instrument_name,
      direction: t.direction === "sell" ? "sell" : "buy",
      price: num(t.trade_price),
      amount,
      fee: num(t.trade_fee),
      timestamp: num(t.timestamp),
      realizedPnl: t.realized_pnl !== undefined && t.realized_pnl !== null ? num(t.realized_pnl) : null,
    });
  }
  return out.sort((a, b) => b.timestamp - a.timestamp || a.tradeId.localeCompare(b.tradeId));
}

export function parseOrders(raw: unknown): OrderRow[] {
  const list = isObj(raw) && Array.isArray(raw.orders) ? raw.orders : Array.isArray(raw) ? raw : [];
  const out: OrderRow[] = [];
  for (const o of list) {
    if (!isObj(o) || typeof o.order_id !== "string" || typeof o.instrument_name !== "string") continue;
    out.push({
      orderId: o.order_id,
      instrument: o.instrument_name,
      direction: o.direction === "sell" ? "sell" : "buy",
      amount: num(o.amount),
      filled: num(o.filled_amount),
      limitPrice: num(o.limit_price),
      avgPrice: num(o.average_price),
      status: typeof o.order_status === "string" ? o.order_status : "unknown",
      timestamp: num(o.creation_timestamp ?? o.last_update_timestamp ?? o.timestamp),
      label: typeof o.label === "string" ? o.label : "",
    });
  }
  return out.sort((a, b) => b.timestamp - a.timestamp);
}

export interface LegSummary {
  instrument: string;
  bought: number;
  sold: number;
  net: number; // bought − sold
  cash: number; // sell proceeds − buy cost, before fees
  fees: number;
  pnl: number; // cash − fees (meaningful once net = 0)
  firstSide: "buy" | "sell";
  openedAt: number;
  closedAt: number;
}

const EPS = 1e-9;

/** One row per round trip: once a contract is fully closed, the next trade in it starts a new row. */
export function summariseLegs(trades: TradeRow[]): LegSummary[] {
  const m = new Map<string, LegSummary>(), out: LegSummary[] = [];
  for (const t of [...trades].sort((a, b) => a.timestamp - b.timestamp || a.tradeId.localeCompare(b.tradeId))) {
    let s = m.get(t.instrument);
    if (!s || Math.abs(s.net) < EPS) {
      s = { instrument: t.instrument, bought: 0, sold: 0, net: 0, cash: 0, fees: 0, pnl: 0, firstSide: t.direction, openedAt: t.timestamp, closedAt: t.timestamp };
      m.set(t.instrument, s);
      out.push(s);
    }
    if (t.direction === "buy") {
      s.bought += t.amount;
      s.cash -= t.price * t.amount;
    } else {
      s.sold += t.amount;
      s.cash += t.price * t.amount;
    }
    s.fees += t.fee;
    s.net = s.bought - s.sold;
    s.pnl = s.cash - s.fees;
    s.closedAt = t.timestamp;
  }
  return out;
}

/** An option that reached its end: what the exchange paid (or took) for it. */
export interface Settlement {
  instrument: string;
  amount: number; // + held, − sold
  value: number; // cash, same sign as amount
  expiry: number; // ms
}

/** private/get_option_settlement_history */
export function parseSettlements(raw: unknown): Settlement[] {
  const list = isObj(raw) && Array.isArray(raw.settlements) ? raw.settlements : [];
  const out: Settlement[] = [];
  for (const s of list) {
    if (!isObj(s) || typeof s.instrument_name !== "string") continue;
    const amount = num(s.amount, NaN), value = num(s.settlement_value, NaN), expiry = num(s.expiry, NaN);
    if (!Number.isFinite(value) || !Number.isFinite(expiry) || !amount || !Number.isFinite(amount)) continue;
    out.push({ instrument: s.instrument_name, amount, value, expiry: expiry * 1000 });
  }
  return out;
}

const SETTLED = "settled:";

/**
 * Settlements as closing trades at the price paid out, without a fee. Only where the known
 * trades add up to the amount that was settled: otherwise the cost is unknown, and so is the result.
 */
export function settledAsTrades(trades: TradeRow[], settlements: Settlement[]): { closing: TradeRow[]; unknown: string[] } {
  const net = new Map(summariseLegs(trades).map((l) => [l.instrument, l.net]));
  const closing: TradeRow[] = [], unknown: string[] = [];
  for (const s of settlements) {
    if (Math.abs((net.get(s.instrument) ?? 0) - s.amount) > EPS) unknown.push(s.instrument);
    else closing.push({ tradeId: SETTLED + s.instrument, orderId: "", instrument: s.instrument, direction: s.amount > 0 ? "sell" : "buy", price: s.value / s.amount, amount: Math.abs(s.amount), fee: 0, timestamp: s.expiry, realizedPnl: null });
  }
  return { closing, unknown };
}

export interface ClosedSpread {
  long: LegSummary;
  short: LegSummary;
  size: number;
  pnl: number;
  fees: number;
  openedAt: number;
  closedAt: number;
  heldToEnd: boolean; // at least one option was paid out at expiry instead of being sold
}

const family = (name: string) => name.replace(/-[\d_.]+-([CP])$/, "-$1");

export function closedSpreads(trades: TradeRow[]): { spreads: ClosedSpread[]; closedSingles: LegSummary[]; open: LegSummary[] } {
  const legs = summariseLegs(trades);
  const closed = legs.filter((l) => Math.abs(l.net) < EPS);
  const open = legs.filter((l) => Math.abs(l.net) >= EPS);
  const longs = closed.filter((l) => l.firstSide === "buy").sort((a, b) => a.openedAt - b.openedAt);
  const shorts = closed.filter((l) => l.firstSide === "sell").sort((a, b) => a.openedAt - b.openedAt);
  const spreads: ClosedSpread[] = [];
  const used = new Set<LegSummary>();
  const ends = trades.filter((t) => t.tradeId.startsWith(SETTLED));
  const ended = (l: LegSummary) => ends.some((t) => t.instrument === l.instrument && t.timestamp === l.closedAt);
  for (const L of longs) {
    const S = shorts.find((s) => !used.has(s) && family(s.instrument) === family(L.instrument) && Math.abs(s.sold - L.bought) < EPS);
    if (!S) continue;
    used.add(S);
    used.add(L);
    spreads.push({ long: L, short: S, size: L.bought, pnl: L.pnl + S.pnl, fees: L.fees + S.fees, openedAt: Math.min(L.openedAt, S.openedAt), closedAt: Math.max(L.closedAt, S.closedAt), heldToEnd: ended(L) || ended(S) });
  }
  return { spreads: spreads.sort((a, b) => b.closedAt - a.closedAt), closedSingles: closed.filter((l) => !used.has(l)), open };
}
