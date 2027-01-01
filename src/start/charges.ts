// "Check my trade": plain arithmetic on numbers the user types, for BUYING one NSE
// index option. No prices are fetched, nothing is predicted and nothing is recommended.

/** NSE index option charges, from Zerodha's published charge list (December 2026). */
export const CHARGES = { exchange: 0.0003553, sebi: 0.000001, stamp: 0.00003, stt: 0.0015, gst: 0.18 } as const;
/** Zerodha's flat fee per order; the user can change it. */
export const DEFAULT_BROKERAGE = 20;

export type IndexId = "nifty" | "bank";
/** Lot sizes: NSE, contracts ending after 30 December 2025. The user can change them. */
export const INDICES: Record<IndexId, { name: string; lot: number; step: number }> = {
  nifty: { name: "Nifty 50", lot: 65, step: 50 },
  bank: { name: "Bank Nifty", lot: 30, step: 100 },
};

export interface TypedTrade {
  call: boolean;
  strike: number;
  price: number; // premium per unit
  lots: number;
  size: number; // units in one lot
  brokerage: number; // per order
}

export interface TradeCheck {
  premium: number;
  /** Everything that can be lost: premium, costs to buy, and the broker's fee at expiry. */
  maxLoss: number;
  /** Index level at expiry where the trade gets its money back. */
  breakeven: number;
  /** Price one unit must reach to cover all costs by selling early. */
  exitPrice: number;
  /** All charges when sold at exitPrice. */
  roundTrip: number;
  profitAt: (level: number) => number;
}

export function checkTrade(t: TypedTrade): TradeCheck | null {
  const { exchange, sebi, stamp, stt, gst } = CHARGES;
  const u = t.lots * t.size, g = t.call ? 1 : -1;
  if (![t.strike, t.price, u].every((v) => Number.isFinite(v) && v > 0) || !(t.brokerage >= 0) || !Number.isFinite(t.brokerage)) return null;
  const premium = t.price * u;
  const buy = (t.brokerage + (exchange + sebi) * premium) * (1 + gst) + stamp * premium;
  const atExpiry = t.brokerage * (1 + gst);
  const maxLoss = premium + buy + atExpiry;
  // the exercise tax comes out of what the option is worth at the end
  const breakeven = t.strike + (g * maxLoss) / (1 - stt) / u;
  if (!(breakeven > 0)) return null; // a put that costs more than it could ever pay
  const exitPrice = maxLoss / (u * (1 - stt - (exchange + sebi) * (1 + gst)));
  return {
    premium,
    maxLoss,
    breakeven,
    exitPrice,
    roundTrip: exitPrice * u - premium,
    profitAt: (level) => Math.max(0, (level - t.strike) * g) * u * (1 - stt) - maxLoss,
  };
}

export type Tip = { ok: true; index: IndexId; call: boolean; strike: number; price: number | null; lots: number; note: string } | { ok: false; note: string };

/** Pull the trade out of a pasted tip such as "BANKNIFTY 58500 CE buy at 320 sl 250". */
export function readTip(raw: string): Tip {
  const t = " " + raw.toLowerCase().replace(/(\d),(?=\d)/g, "$1") + " ";
  const no = (note: string): Tip => ({ ok: false, note });
  if (!raw.trim()) return no("Paste a tip first, or fill in the numbers yourself.");
  if (/\beth\b|ether|\bbtc\b|bitcoin/.test(t)) return no("This only covers Nifty and Bank Nifty options, because crypto costs work differently.");
  if (/sensex|bankex|\b(fin|financial|midcp|mid\s*cap|small\s*cap|next|auto|pharma|metal|realty|energy|infra|psu|fmcg|media|it)\s*(select\s*)?nifty/.test(t)) return no("This only covers Nifty 50 and Bank Nifty so far.");
  const m = t.match(/(\d+(?:\.\d+)?)\s*(ce|pe|calls?|puts?)\b/);
  if (!m) return no("I could not find a strike with CE or PE in that. Fill in the numbers yourself.");
  const lead = t.slice(0, m.index), sells = /\b(sell|selling|sold|short|write)\b/, exits = /\b(exit|close|square|book|avoid)\b/, buys = /\b(buy|buying|long)\b/;
  if (sells.test(lead) || (sells.test(t) && !buys.test(t))) return no("This only covers buying options. Selling them can lose far more than you put in.");
  if (exits.test(lead) || (exits.test(t) && !buys.test(t))) return no("That reads like a tip to close a trade, and this only covers buying an option. Nothing was filled in.");
  if ((t.match(/\d\s*(ce|pe|calls?|puts?)\b/g) ?? []).length > 1) return no("That tip has more than one option in it, and this only covers buying one. Nothing was filled in.");
  // the name right before the strike, past dates and small words: a share's tip must never be read as an index
  const before = t.slice(0, m.index).replace(/nifty\s*bank/g, "banknifty").replace(/bank\s+nifty/g, "banknifty").replace(/[^a-z]+/g, " ").split(" ");
  const names = before.filter((w) => w && !/^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*$|^(st|nd|rd|th|buy|long|above|at|the|of|for|in|on|strike|spot|weekly|monthly|expiry|exp|index|options?|lots?|call|today|now|tomorrow)$/.test(w));
  const name = names.at(-1) ?? (/nifty/.test(t) ? (/bank\s*nifty|nifty\s*bank/.test(t) ? "banknifty" : "nifty") : "");
  if (!/^(bank)?nifty$/.test(name)) return no("This only covers Nifty 50 and Bank Nifty options, and I could not see either name right before the strike. Nothing was filled in.");
  const rest = t
    .slice(m.index! + m[0].length)
    .replace(/\b(sl|stop(?:\s*loss)?|tgts?|targets?)\b.*$/, " ")
    .replace(/\d+\s*(lots?|qty)\b/g, " ")
    .replace(/\b\d{1,2}(?:st|nd|rd|th)?\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*/g, " ");
  const p = rest.match(/(?:@|\bat|\bcmp|\babove|\bnear|\baround|₹|\brs\.?)\s*(?:₹|rs\.?)?\s*(\d+(?:\.\d+)?)/) ?? rest.match(/(\d+(?:\.\d+)?)/);
  const lots = t.match(/(\d+)\s*lots?\b/);
  return {
    ok: true,
    index: name === "banknifty" ? "bank" : "nifty",
    call: m[2]!.startsWith("c"),
    strike: Number(m[1]),
    price: p ? Number(p[1]) : null,
    lots: lots ? Math.max(1, Number(lots[1])) : 1,
    note: /\b(sl|stop|tgts?|targets?)\b/.test(t) ? "The stop loss and target are not used here." : "",
  };
}
