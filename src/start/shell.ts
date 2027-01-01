// The start screen: one app, two modes, four looks.
//   Find me a trade  live prices through FindMarket (Derive); hands over to the order screen
//   Check my trade   arithmetic on typed numbers only (charges.ts)
// The public page (check.html) passes no market, so find mode does not exist there.
// This file must never import network or wallet code: tests/unit/start.test.ts checks.

import { escapeHtml as h, localTime, money, pct, price, usd2, type ExpiryLabel } from "../lib/format.ts";
import type { Direction } from "../lib/pricing.ts";
import type { SpreadQuote } from "../lib/spread.ts";
import type { Odds } from "../lib/market.ts";
import { MAX_COST_SHARE, closeNowCost, entryCost } from "../lib/costs.ts";
import type { Comparison } from "../venues/options/compare.ts";
import { CHARGES, DEFAULT_BROKERAGE, INDICES, checkTrade, readTip, type IndexId } from "./charges.ts";
import { createNav } from "./nav.ts";
import { patch } from "./patch.ts";

export const LOOKS = [
  { id: "questions", name: "Questions" }, // what a new user gets
  { id: "sentence", name: "Sentence" },
  { id: "ladder", name: "Ladder" },
  { id: "bill", name: "Receipt" },
] as const;
export type Look = (typeof LOOKS)[number]["id"];
export const LOOK_KEY = "peo.look";
export const parseLook = (v: string | null | undefined): Look => LOOKS.find((l) => l.id === v)?.id ?? LOOKS[0].id;

export interface Want {
  coin: string;
  dir: Direction;
  target: number | null;
  expiryKey: string | null;
  risk: number;
}

export interface FindAnswer {
  quote: SpreadQuote | null;
  fail: string | null;
  smallest?: number;
  bookLimited?: boolean;
  /** What the exchange takes if the trade wins outright; already inside the quote. */
  endFee?: number;
  profitAt: ((x: number) => number) | null;
  /** What option prices say about its chances. */
  odds?: Odds;
  /** The same trade on the other exchanges. Real prices only. */
  compare?: Comparison | null;
}

/** What find mode needs from the live app. */
export interface FindMarket {
  /** Where prices can come from. Only the first can take orders, on its practice network. */
  exchanges(): { id: string; name: string }[];
  exchange(): { id: string; name: string };
  setExchange(id: string): void;
  /** Coins with options on this exchange, and their price if it is known yet. */
  coins(): { id: string; price: number | null }[];
  /** Find mode was opened: start on real prices when that costs the user nothing. */
  enter(): void;
  real(): boolean; // true: the real market, look only. false: Derive's practice network
  setReal(real: boolean): void;
  status(): { ok: boolean; text: string; down?: boolean };
  spot(): number | null;
  expiries(): ExpiryLabel[];
  /** Every listed price a trade can aim at, nearest first. */
  targets(dir: Direction, expiryKey: string): number[];
  /** Up to three of them: a little, a fair bit, a lot. */
  picks(dir: Direction, expiryKey: string): number[];
  want(w: Want): void;
  answer(): FindAnswer;
  review(): void;
}

export interface ShellOptions {
  root: HTMLElement;
  market: FindMarket | null;
  storage: Storage | null;
  /** A switch under the looks, for things a new user should not meet by accident. */
  advanced?: { on(): boolean; set(on: boolean): void };
  /** Back was pressed. True when that closed a sheet, and the screen should stay. */
  onBack?: () => boolean;
  /** Back landed on this screen of the app. */
  go?: (view: string) => void;
}
/** Everything Back and refresh need to bring a step back. */
interface Step {
  view: string;
  mode: Mode;
  A: Partial<Record<Key, string>>;
  open: Key | null;
  size: string;
  brok: string;
  real: boolean;
  exchange: string;
}

type Mode = "" | "find" | "check";
type Key = "coin" | "dir" | "when" | "far" | "risk" | "idx" | "now" | "strike" | "price" | "lots";
interface Opt {
  t: string;
  v: string;
  sub?: string;
  on?: boolean;
}
interface Question {
  k: Key;
  title: string;
  help: string;
  opts: Opt[];
  num?: { prefix: string; steps: number[] };
}
interface Result {
  head: string;
  /** The bad side, said as loudly as the good one. */
  risk: string;
  lose: string;
  second: string;
  secondLabel: string;
  be: string;
  zones: { tone: "good" | "mid" | "bad"; where: string; what: string }[];
  lines: { l: string; v: string }[];
  more: { l: string; v: string }[];
  small: string; // the finer points, folded away with the rest of the numbers
  foot: string;
  pnl: (x: number) => number;
  compare?: Comparison | null;
}
/** Why there is no result, and the ways out. */
interface Trouble {
  title?: string;
  note: string;
  fixes?: { do: string; v: string; t: string }[];
  compare?: Comparison | null;
}

/** Names a newcomer may have heard. */
const COINS: Record<string, string> = { ETH: "Ethereum", BTC: "Bitcoin", SOL: "Solana", HYPE: "Hyperliquid", ADA: "Cardano", LIT: "Lighter", CC: "Canton" };

const FIND: Key[] = ["coin", "dir", "when", "far", "risk"];
const CHECK: Key[] = ["idx", "now", "dir", "strike", "price", "lots"];
export const RISKS = [50, 100, 250, 500, 1000];
const ICON = { up: "M3 17l6-6 4 4 8-8M15 7h6v6", down: "M3 7l6 6 4-4 8 8M15 17h6v-6", level: "M4 12h15M14 7l5 5-5 5", back: "M15 5l-7 7 7 7" };
const svg = (d: string) => `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"></path></svg>`;
const toNum = (s: string) => {
  const t = s.replace(/[,\s₹$]/g, "");
  return /^\d*\.?\d+\.?$/.test(t) ? Number(t) : NaN;
};
const inr = (v: number, d = 0) => (v < 0 ? "−₹" : "₹") + Math.abs(v).toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
const lvl = (v: number) => v.toLocaleString("en-IN", { maximumFractionDigits: 2 });
/** A limit the user chose: "$50", not "$50.00". */
const whole = (v: number) => (Number.isInteger(v) ? "$" + v.toLocaleString("en-US") : usd2(v));
/** The price of one option. Cheap coins need every decimal: "$0.0052", not "$0.01". */
const unit = (v: string) => (Number(v) >= 1 || Number(v) === 0 ? usd2(Number(v)) : "$" + v);
const near = (list: number[], v: number) => list.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));
const signed = (d: number) => (d > 0 ? "+" : "−") + Math.abs(d);

export function createShell(o: ShellOptions) {
  const M = o.market;
  let look = parseLook(o.storage?.getItem(LOOK_KEY));
  let mode: Mode = M ? "" : "check";
  let open: Key | null = null; // the question being edited; otherwise the first unanswered one
  let A: Partial<Record<Key, string>> = {};
  let anyway = false; // the user asked to see a trade the app advised against
  let looksOpen = false;
  let tipOpen = false, tip = "", note = "", size = "", brok = String(DEFAULT_BROKERAGE);

  const allAtOnce = () => look === "ladder" || look === "bill"; // these looks show every answer on one page
  const keys = () => (mode === "find" ? FIND : CHECK);

  // ---------- answers ----------
  const coin = (): string | null => A.coin ?? (allAtOnce() ? "ETH" : null);
  /** The expiry in use: the one picked if it is still listed, else the closest to it; the one-page looks start about a month out. */
  function expiry(): ExpiryLabel | null {
    const ex = coin() ? (M?.expiries() ?? []) : [];
    if (!ex.length || (!A.when && !allAtOnce())) return null;
    const ms = A.when ? Date.UTC(+A.when.slice(0, 4), +A.when.slice(4, 6) - 1, +A.when.slice(6, 8), 8) : 0;
    const off = (e: ExpiryLabel) => (ms ? Math.abs(e.expiryMs - ms) : Math.abs(e.days - 30));
    return ex.reduce((a, b) => (off(b) < off(a) ? b : a));
  }
  const dir = (): Direction | null => (A.dir === "up" || A.dir === "down" ? A.dir : look === "bill" ? "up" : null);
  /** The listed price the trade aims at. Snapped, because other dates list other prices. */
  function target(): number | null {
    const d = dir(), e = expiry();
    if (!M || !d || !e) return null;
    const all = M.targets(d, e.key);
    if (!all.length) return null;
    const v = toNum(A.far ?? "");
    if (v > 0) return near(all, v);
    const p = M.picks(d, e.key);
    return look === "bill" ? (p[1] ?? p[0] ?? null) : null;
  }
  const risk = (): number | null => {
    const v = toNum(A.risk ?? (allAtOnce() ? "250" : ""));
    return v > 0 ? v : null;
  };
  const idx = (): IndexId | null => (A.idx === "nifty" || A.idx === "bank" ? A.idx : allAtOnce() ? "nifty" : null);
  const typed = (k: "now" | "strike" | "price" | "lots"): number | null => {
    const v = toNum(A[k] ?? (k === "lots" && allAtOnce() ? "1" : ""));
    return v > 0 ? (k === "lots" ? Math.max(1, Math.round(v)) : v) : null;
  };
  const lotSize = () => {
    const v = toNum(size);
    return v > 0 ? v : INDICES[idx() ?? "nifty"].lot;
  };
  const callSide = (): Direction | null => (A.dir === "up" || A.dir === "down" ? A.dir : allAtOnce() ? "up" : null);

  function has(k: Key): boolean {
    if (k === "coin") return coin() !== null;
    if (k === "dir") return (mode === "find" ? dir() : callSide()) !== null;
    if (k === "when") return expiry() !== null;
    if (k === "far") return target() !== null;
    if (k === "risk") return risk() !== null;
    if (k === "idx") return idx() !== null;
    return typed(k) !== null;
  }
  const current = (): Key | null => open ?? keys().find((k) => !has(k)) ?? null;
  const complete = () => mode !== "" && keys().every(has);

  /** Tell the app what is being priced, as soon as a direction and date are known. */
  function push() {
    if (M && mode === "find" && A.coin) {
      const sold = M.coins();
      if (sold.length && !sold.some((c) => c.id === A.coin)) A = { ...A, coin: undefined, far: undefined }; // not on this exchange
    }
    if (M && mode === "find") M.want({ coin: coin() ?? "ETH", dir: dir() ?? "up", target: target(), expiryKey: expiry()?.key ?? null, risk: risk() ?? RISKS[0]! });
  }

  function said(k: Key): string {
    if (!has(k)) return { coin: "which coin", dir: mode === "find" ? "goes up or down" : "CE or PE", when: "when", far: "what price", risk: "how much", idx: "which index", now: "what level", strike: "which strike", price: "what price", lots: "how many lots" }[k];
    switch (k) {
      case "coin":
        return coin()!;
      case "dir":
        return mode === "find" ? (dir() === "up" ? "goes up" : "goes down") : callSide() === "up" ? "goes up (CE)" : "goes down (PE)";
      case "when":
        return expiry()!.short;
      case "far":
        return price(target());
      case "risk":
        return whole(risk()!);
      case "idx":
        return INDICES[idx()!].name;
      case "price":
        return inr(typed("price")!, typed("price")! % 1 ? 2 : 0);
      case "lots":
        return typed("lots") + (typed("lots") === 1 ? " lot" : " lots");
      default:
        return lvl(typed(k)!);
    }
  }

  function ask(k: Key): Question {
    const name = mode === "find" ? (coin() ?? "it") : INDICES[idx() ?? "nifty"].name;
    const opt = (t: string, v: string, sub = "", on = false): Opt => ({ t, v, sub, on });
    const q = (title: string, help: string, opts: Opt[], num?: Question["num"]): Question => ({ k, title, help, opts, num });
    switch (k) {
      case "coin":
        return q("Which coin?", M!.coins().length ? "These are cryptocurrencies. Their prices move fast." : M!.status().text, M!.coins().map((c) => opt(c.id, c.id, [COINS[c.id], c.price ? price(c.price) : ""].filter(Boolean).join(" "), c.id === A.coin)));
      case "dir":
        return mode === "find"
          ? q(`Where will ${name} go?`, M!.spot() ? `It is ${price(M!.spot())} right now.` : "Getting the price…", [opt("Up", "up", "", A.dir === "up"), opt("Down", "down", "", A.dir === "down")])
          : q("Is it a CE or a PE?", "", [opt("CE (call)", "up", "You want it to go up", A.dir === "up"), opt("PE (put)", "down", "You want it to go down", A.dir === "down")]);
      case "when": {
        const ex = M!.expiries();
        return q("By when?", ex.length ? "These are the dates on sale right now." : "Getting the dates on sale…", ex.map((e) => opt(e.short, e.key, `${e.days} days`, e.key === A.when)));
      }
      case "far": {
        const d = dir(), e = expiry(), sp = M!.spot();
        const list = d && e ? M!.picks(d, e.key) : [];
        const names = ["A little", "A fair bit", "A lot"];
        const loading = e && !M!.status().ok;
        return q(`How far ${d === "down" ? "down" : "up"}?`, list.length ? "These are prices you can actually trade." : loading ? "Getting the prices on sale…" : "Nothing is on sale that way for this date. Pick another date.", list.map((v, i) => opt(names[i]!, String(v), `to ${price(v)}${sp ? ` (${Math.abs(Math.round((v / sp - 1) * 100))}% away)` : ""}`, v === target())));
      }
      case "risk":
        return q("How much can you lose and be fine?", "Fees are included. Once you own the whole trade, it can never lose more than this.", RISKS.map((r) => opt(whole(r), String(r), "", r === toNum(A.risk ?? ""))), { prefix: "$", steps: [] });
      case "idx":
        return q("Which index is your trade on?", "", (Object.keys(INDICES) as IndexId[]).map((i) => opt(INDICES[i].name, i, "", A.idx === i)));
      case "now":
        return q(`Where is ${name} now?`, "Copy the number from your broker’s app.", [], { prefix: "", steps: [-100, -10, 10, 100] });
      case "strike": {
        const st = INDICES[idx() ?? "nifty"].step, at = typed("now");
        const c = at ? Math.round(at / st) * st : 0;
        return q("Which strike?", "The number next to CE or PE.", at ? [-4, -3, -2, -1, 0, 1, 2, 3, 4].map((i) => c + i * st).filter((v) => v > 0).map((v) => opt(lvl(v), String(v), "", v === typed("strike"))) : [], { prefix: "", steps: [] });
      }
      case "price":
        return q("What does one unit cost?", "Your broker’s app calls it LTP or premium.", [], { prefix: "₹", steps: [-10, -1, 1, 10] });
      case "lots":
        return q("How many lots?", `One lot is ${lotSize()} units. You can change that later.`, [1, 2, 3, 4, 5].map((n) => opt(String(n), String(n), "", n === typed("lots"))), { prefix: "", steps: [] });
    }
  }

  // ---------- results ----------
  function result(): Result | Trouble | null {
    if (!complete()) return null;
    return mode === "find" ? findResult() : checkResult();
  }
  function findResult(): Result | Trouble {
    const a = M!.answer(), q = a.quote, e = expiry()!, name = coin()!;
    if (!q) {
      if (a.fail === "risk-too-small" && a.smallest) {
        const up = Math.ceil(a.smallest);
        return { note: `The smallest trade like this can cost ${whole(up)}, which is more than your ${whole(risk()!)} limit.`, fixes: [{ do: "pick", v: `risk:${up}`, t: `Use ${whole(up)} instead` }] };
      }
      if (a.fail === "no-book") return { note: "Nobody is offering this trade right now. Try another price or date." };
      if (a.fail === "no-data" || a.fail === "no-instruments" || a.fail === "no-price") return { note: "Getting live prices…" };
      return { note: "There is no sensible price for this trade right now. Try another price or date." };
    }
    const c = entryCost(q, a.endFee);
    if (c.tooMuch && !anyway) {
      const dates = M!.expiries(), later = dates[dates.findIndex((x) => x.key === e.key) + 1];
      return {
        title: "No good trade here",
        note: `You could lose ${money(q.maxLoss)}, and ${money(c.cost)} of that is fees and the gap between buying and selling prices. Costs are eating this idea before the price even moves.${later ? " They usually take less from trades with more time left." : ""}`,
        fixes: [...(later ? [{ do: "pick", v: `when:${later.key}`, t: `Try ${later.short}` }] : []), { do: "anyway", v: "", t: "Show it anyway" }],
        compare: a.compare,
      };
    }
    const quit = closeNowCost(q), spot = M!.spot(), flat = spot ? a.profitAt!(spot) : null, odds = a.odds;
    const up = q.legs.dir === "up", past = up ? "above" : "below", other = up ? "below" : "above", T = up ? "call" : "put";
    return {
      head: `Pay ${money(q.maxLoss)}. Get up to ${money(q.maxLoss + q.maxProfit)} back.`,
      risk: odds && odds.any !== null ? `${pct(1 - odds.any)} chance you lose money.` : `You could lose all ${money(q.maxLoss)}.`,
      lose: money(q.maxLoss),
      second: money(q.maxProfit),
      secondLabel: "Most you can make",
      be: `${name} must end ${past} ${price(q.breakeven)} on ${e.short} for you to make money`,
      zones: [
        { tone: "good", where: `Ends ${past} ${price(q.legs.K2)}`, what: `You make ${money(q.maxProfit)}` },
        { tone: "mid", where: `Ends at ${price(q.breakeven)}`, what: "You get your money back" },
        { tone: "bad", where: `Ends ${other} ${price(q.legs.K1)}`, what: `You lose ${money(q.maxLoss)}` },
      ],
      compare: a.compare,
      lines: [
        ...(odds && odds.any !== null && odds.full !== null ? [{ l: "Chance of making any money", v: `About ${pct(odds.any)}` }, { l: "Chance of making the most", v: `About ${pct(odds.full)}` }] : []),
        ...(flat === null ? [] : [{ l: `If ${name} ends where it is now`, v: `You ${flat < 0 ? "lose" : "make"} ${money(Math.abs(flat))}` }]),
        { l: "Ends", v: localTime(e.expiryMs) },
      ],
      more: [
        { l: "Costs to get in, already counted", v: `${usd2(c.cost)} (${Math.round(c.share * 100)}%)` },
        { l: "If you closed right away, you would lose about", v: quit === null ? "Nobody is buying it back" : usd2(quit) },
        { l: "Buy", v: `${price(q.legs.K1)} ${T} at ${unit(q.longPrice)}` },
        { l: "Sell", v: `${price(q.legs.K2)} ${T} at ${unit(q.shortPrice)}` },
        { l: "Size", v: `${Number(q.amount)} ${name}` },
        { l: `${M!.exchange().name}’s fees, included`, v: usd2(q.fees) },
        ...(a.endFee ? [{ l: "Fee at the end if you win, included", v: usd2(a.endFee) }] : []),
        { l: "If prices move first, it never costs more than", v: usd2(q.worstLoss) },
      ],
      foot: (c.tooMuch ? `Costs take more than ${Math.round(MAX_COST_SHARE * 100)}% of what you could lose, which is a lot. ` : "") + (a.bookLimited ? "This is smaller than your limit because that is all that is for sale right now. " : "") + "This is arithmetic on live prices. It does not say the trade is a good idea.",
      small: "The most you can make is only paid at the end: if the price gets there early, selling then pays less. " + (flat !== null && flat < 0 ? `Waiting costs money too: if ${name} stays where it is, this trade loses value as the end gets closer. ` : "") + (odds && odds.any !== null ? "The chances are what option prices suggest, not a forecast." : ""),
      pnl: a.profitAt!,
    };
  }
  function checkResult(): Result | { note: string } {
    const call = callSide() === "up", now = typed("now")!, K = typed("strike")!;
    const c = checkTrade({ call, strike: K, price: typed("price")!, lots: typed("lots")!, size: lotSize(), brokerage: Number.isFinite(toNum(brok)) ? toNum(brok) : 0 });
    if (!c) return { note: "That price is more than this option could ever pay back. Check the strike and the price." };
    const be = call ? Math.ceil(c.breakeven) : Math.floor(c.breakeven), past = call ? "above" : "below";
    const d = (c.breakeven / now - 1) * 100;
    return {
      head: `${INDICES[idx()!].name} must end ${past} ${lvl(be)} to break even.`,
      risk: `You can lose all ${inr(c.maxLoss)}.`,
      lose: inr(c.maxLoss),
      second: inr(c.roundTrip),
      secondLabel: "Costs to buy and sell",
      be: d * (call ? 1 : -1) > 0 ? `${lvl(be)} is ${Math.abs(d).toFixed(1)}% ${call ? "higher" : "lower"} than now` : `It is already past ${lvl(be)}`,
      zones: [
        { tone: "good", where: `Ends ${past} ${lvl(be)}`, what: "You make money" },
        { tone: "mid", where: `Ends between ${lvl(Math.min(K, be))} and ${lvl(Math.max(K, be))}`, what: "You lose part of it" },
        { tone: "bad", where: `Ends ${call ? "below" : "above"} ${lvl(K)}`, what: `You lose ${inr(c.maxLoss)}` },
      ],
      lines: [
        { l: "You pay for the option", v: inr(c.premium) },
        { l: "Costs if held to the end", v: inr(c.maxLoss - c.premium) },
        { l: "To cover costs by selling early, one unit must reach", v: inr(Math.ceil(c.exitPrice * 20 - 1e-9) / 20, 2) },
      ],
      more: [],
      small: "",
      foot: `An option loses a little value every day, even when the index does not move. This is arithmetic on the numbers you typed, with NSE charges from Zerodha’s December 2026 list (tax on selling ${CHARGES.stt * 100}%). Not advice.`,
      pnl: c.profitAt,
    };
  }

  // ---------- shared pieces ----------
  const btn = (act: string, v: string, inner: string, cls = "", extra = "") => `<button type="button" class="${cls}" data-do="${act}" data-v="${h(v)}"${extra}>${inner}</button>`;
  const optBtns = (q: Question, cls = "s-opt") => q.opts.map((x) => btn("pick", `${q.k}:${x.v}`, `<b>${h(x.t)}</b>${x.sub ? `<span>${h(x.sub)}</span>` : ""}`, cls, x.on === undefined ? "" : ` aria-pressed="${x.on}"`)).join("");
  /** A typed number, with taps to nudge it once there is one. */
  function field(q: Question, label: string, next: boolean): string {
    if (!q.num) return "";
    const v = A[q.k] ?? "", ok = toNum(v) > 0;
    const steps = ok && q.num.steps.length ? `<div class="s-steps">${q.num.steps.map((d) => btn("step", `${q.k}:${d}`, signed(d), "s-step", ` aria-label="${label} ${signed(d)}"`)).join("")}</div>` : "";
    return (
      `<label class="s-field" for="in-${q.k}"><span>${h(label)}</span><i>${q.num.prefix}</i><input id="in-${q.k}" data-in="${q.k}" inputmode="decimal" autocomplete="off" enterkeyhint="done" placeholder="type it" value="${h(v)}"></label>${steps}` +
      (next ? `<button type="button" class="s-go" data-do="next" data-v=""${ok ? "" : " disabled"}>Next</button>` : "")
    );
  }
  const FIELD: Partial<Record<Key, string>> = { risk: "Or type it", now: "Level now", strike: "Strike", price: "Price of one unit", lots: "Lots" };
  const card = (q: Question, next = true) => `<div class="s-ask" id="ask-${q.k}"><h2>${h(q.title)}</h2>${q.help ? `<p>${h(q.help)}</p>` : ""}${q.opts.length ? `<div class="s-opts${q.opts.length > 5 ? " is-many" : ""}">${optBtns(q)}</div>` : ""}${field(q, FIELD[q.k] ?? "", next)}</div>`;
  const zones = (r: Result) => `<div class="s-zones">${r.zones.map((z) => `<div class="s-zone is-${z.tone}">${svg(z.tone === "mid" ? ICON.level : (z.tone === "good") === ((mode === "find" ? dir() : callSide()) === "up") ? ICON.up : ICON.down)}<div><b>${h(z.what)}</b><span>${h(z.where)}</span></div></div>`).join("")}</div>`;
  const list = (l: Result["lines"]) => `<dl class="s-lines">${l.map((n) => `<div><dt>${h(n.l)}</dt><dd>${h(n.v)}</dd></div>`).join("")}</dl>`;
  const lines = (r: Result) => `${list(r.lines)}${cheapest(r.compare)}${r.more.length ? `<details class="s-more"><summary>More details</summary>${list(r.more)}<p class="s-small">${h(r.small)}</p></details>` : ""}`;
  function cheapest(c: Comparison | null | undefined): string {
    if (!c) return "";
    const here = M!.exchange(), best = c.rows.find((x) => x.id === c.best), waiting = c.rows.some((x) => x.total === null && x.why.endsWith("…"));
    const only = c.rows.filter((x) => x.total !== null).length < 2;
    const head = only ? (waiting ? "Checking other exchanges…" : "No price for this exact trade elsewhere") : !best ? "The same price elsewhere" : best.id === here.id ? `${here.name} is cheapest` : `${money(c.saving)} cheaper on ${best.name}`;
    const off = c.rows.filter((x) => x.total !== null && x.endsLater !== 0);
    return (
      `<div class="s-cmp" id="compare"><b>${h(head)}</b><dl class="s-lines">${c.rows.map((x) => `<div${x.id === c.best ? ' class="is-best"' : ""}><dt>${h(x.name)}</dt><dd>${x.total === null ? `<small>${h(x.why)}</small>` : h(usd2(x.total))}</dd></div>`).join("")}</dl>` +
      `<p class="s-small">Total to pay for the same trade (${h(String(Number(c.size)))} ${h(coin()!)}), every fee included.${off.map((x) => ` ${h(x.name)}’s ends ${Math.abs(x.endsLater)} hours ${x.endsLater > 0 ? "later" : "earlier"} that day.`).join("")} This app can only order on Derive.</p></div>`
    );
  }

  function trouble(r: Trouble): string {
    return `<div class="s-note" role="status">${r.title ? `<b class="s-stop">${h(r.title)}</b>` : ""}${h(r.note)}</div>${(r.fixes ?? []).map((f) => btn(f.do, f.v, h(f.t), f.do === "anyway" ? "s-link" : "s-go")).join("")}${cheapest(r.compare)}`;
  }
  function place(): string {
    if (mode !== "find") return "";
    return M!.real()
      ? `${M!.exchange().id === M!.exchanges()[0]!.id ? "" : `<p class="s-small">${h(M!.exchange().name)} may also hold extra money while a trade like this is open. You can’t order there from this app.</p>`}${btn("net", "practice", "Try it with practice money", "s-go s-place")}<p class="s-small">These are real market prices, for looking only. The button tries the same idea with free practice money. Nothing real is spent.</p>`
      : `${btn("review", "", "Go to the practice order", "s-go s-place")}<p class="s-small">Practice prices and practice money. You approve the order with your wallet on the next screen.</p>`;
  }
  /** The two numbers the check assumes, so nothing is baked in that the user cannot see and change. */
  const assumptions = () =>
    mode !== "check"
      ? ""
      : `<div class="s-assume"><label class="s-field" for="in-size"><span>Units in one lot</span><i></i><input id="in-size" data-in="size" inputmode="decimal" autocomplete="off" value="${h(size || String(lotSize()))}"></label><label class="s-field" for="in-brok"><span>Broker’s fee per order</span><i>₹</i><input id="in-brok" data-in="brok" inputmode="decimal" autocomplete="off" value="${h(brok)}"></label></div>`;
  const said2 = () => (note ? `<div class="s-note" role="status">${h(note)}</div>` : "");
  const tipBox = () =>
    mode !== "check"
      ? ""
      : (tipOpen
          ? `<form class="s-tip" data-form="tip"><label for="in-tip">Paste the tip</label><input id="in-tip" data-in="tip" autocomplete="off" placeholder="NIFTY 25500 CE, buy at 250" value="${h(tip)}"><button type="submit" class="s-go">Fill in the numbers</button></form>`
          : btn("tip", "", "I have a tip to paste", Object.keys(A).length ? "s-link" : "s-go")) + (note ? `<div class="s-note" role="status">${h(note)}</div>` : "");
  /** How fresh the prices are. Every screen of find mode has it; the switches wait for the answer. */
  function live(): string {
    if (mode !== "find") return "";
    const st = M!.status();
    return `<p class="s-status${st.ok ? " is-ok" : ""}" id="findStatus">${h(st.text)}</p>${st.down || allAtOnce() ? sources() : ""}`;
  }
  const sourcesBelow = () => (mode === "find" && !M!.status().down ? `<p class="s-lab">Where the prices come from</p>${sources()}` : "");
  function sources(): string {
    const real = M!.real();
    return (
      `<div class="s-live"><div class="s-seg" role="group" aria-label="Which exchange">${M!.exchanges().map((x) => btn("exch", x.id, h(x.name), "", ` aria-pressed="${x.id === M!.exchange().id}"`)).join("")}</div>` +
      `<div class="s-seg" role="group" aria-label="Which prices">${btn("net", "real", "Real prices", "", ` aria-pressed="${real}"`)}${btn("net", "practice", "Practice", "", ` aria-pressed="${!real}"`)}</div></div>`
    );
  }

  // ---------- home ----------
  const HOME: Record<Look, { h: string; p: string; find: [string, string]; check: [string, string] }> = {
    sentence: { h: "Options trades, in plain English.", p: "", find: ["Find me a trade", "Tap what you think will happen. Get one trade that fits."], check: ["Check my trade", "Enter a trade you already have. See what it needs to work."] },
    questions: { h: "Trade options without the jargon.", p: "Answer a few questions, one at a time.", find: ["I have a hunch", "We find one trade that fits it"], check: ["I have a trade", "We show what it needs to work"] },
    ladder: { h: "Tap a price. See what you win or lose.", p: "", find: ["Find me a trade", "Tap where you think the price will end"], check: ["Check my trade", "Tap your strike and see where you win"] },
    bill: { h: "The trade bill", p: "Like a shop bill, but for a trade. You see what it costs and the most you can lose before you spend anything.", find: ["Find me a trade", "Say what you think will happen, get one trade"], check: ["Check my trade", "Enter a trade you have, see the real cost"] },
  };
  function home(): string {
    const t = HOME[look];
    return (
      `<h1 class="s-h1">${h(t.h)}</h1>${t.p ? `<p>${h(t.p)}</p>` : ""}` +
      (look === "ladder" ? `<div class="s-art" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i></div>` : "") +
      `<div class="s-modes">${btn("mode", "find", `<b>${h(t.find[0])}</b><span>${h(t.find[1])}</span>`, "s-mode is-find")}${btn("mode", "check", `<b>${h(t.check[0])}</b><span>${h(t.check[1])}</span>`, "s-mode is-check")}</div>`
    );
  }
  /** The public page opens on its first question, so it has to say what it is for. */
  const about = () => (M ? "" : `<p class="s-about">See what an options trade can really cost you, before you buy it. Nothing you type leaves this page.</p>`);
  const backHome = () => (M ? btn("mode", "", "Back to start", "s-link") : "");

  // ---------- the four looks ----------
  const pill = (k: Key, tone: string) => btn("open", k, h(said(k)), `s-pill is-${tone}${current() === k ? " is-open" : ""}`, ` aria-expanded="${current() === k}"`);

  function sentenceLook(): string {
    const k = current(), r = k ? null : result();
    const d = mode === "find" ? dir() : callSide(), tone = d === "up" ? "mint" : "coral";
    const text =
      mode === "find"
        ? `I think ${pill("coin", "lilac")} ${pill("dir", tone)} to ${pill("far", "mint")} by <span class="s-nb">${pill("when", "lilac")}.</span> I can lose <span class="s-nb">${pill("risk", "gold")}.</span>`
        : `${pill("idx", "lilac")} is at <span class="s-nb">${pill("now", "gold")}.</span> I think it ${pill("dir", tone)} past <span class="s-nb">${pill("strike", "mint")}.</span> I’d buy ${pill("lots", "lilac")} at <span class="s-nb">${pill("price", "gold")}.</span>`;
    return (
      `<div class="s-bar">${backHome()}</div>${about()}${live()}<h1 class="s-sentence">${text}</h1>${k ? card(ask(k)) : ""}${complete() ? "" : tipBox()}` +
      (r ? ("head" in r ? `<div class="s-result"><h2>${h(r.head)}</h2><p class="s-risk">${h(r.risk)}</p><p>${h(r.be)}.</p>${zones(r)}${lines(r)}${assumptions()}<p class="s-small">${h(r.foot)}</p>${place()}${sourcesBelow()}</div>` : trouble(r) + sourcesBelow()) : "")
    );
  }

  function questionsLook(): string {
    const L = keys(), k = current(), r = k ? null : result(), at = k ? L.indexOf(k) : L.length;
    return (
      `<div class="s-prog"><button type="button" class="s-back" data-do="back" data-v="" aria-label="Back"${!M && at === 0 ? " hidden" : ""}>${svg(ICON.back)}</button><div class="s-track"><i style="width:${Math.round((100 * at) / L.length)}%"></i></div><span>${k ? `${at + 1} of ${L.length}` : "Done"}</span></div>${at === 0 ? about() : ""}${live()}` +
      (k ? (k === L[0] || tipOpen ? tipBox() : said2()) + card(ask(k)) : "") +
      (r ? ("head" in r ? `<h1 class="s-h1 s-h1--res">${h(r.head)}</h1><p class="s-h1 s-h1--res s-risk">${h(r.risk)}</p><p>${h(r.be)}.</p>${zones(r)}${lines(r)}${assumptions()}<p class="s-small">${h(r.foot)}</p>${place()}${btn("again", "", "Start again", "s-link")}${sourcesBelow()}` : trouble(r) + sourcesBelow()) : "")
    );
  }

  /** Prices down the side, what the trade wins or loses at each one across. */
  function rungs(r: Result | null, rows: { v: number; label: string; pick: string | null; on: boolean }[]): string {
    const pl = rows.map((x) => (r ? r.pnl(x.v) : 0));
    const big = Math.max(1e-9, ...pl.map(Math.abs)), worst = Math.min(...pl);
    return `<div class="s-rungs">${rows
      .map((x, i) => {
        const p = pl[i]!, tone = p > 0 ? "good" : p <= worst * 0.999 ? "bad" : "mid";
        const amt = mode === "find" ? money(Math.abs(p)) : inr(Math.abs(p));
        const bar = r ? `<span class="s-rbar is-${tone}" style="width:${Math.max(40, Math.round((Math.abs(p) / big) * 100))}%">${p >= 0 ? "+" : "−"}${amt}</span>` : "<span></span>";
        const inner = `${bar}<b>${h(x.label)}</b>`;
        return x.pick ? btn("pick", x.pick, inner, "s-rung", ` aria-pressed="${x.on}"`) : `<div class="s-rung is-now">${inner}</div>`;
      })
      .join("")}</div>`;
  }
  const chips = (q: Question) => `<div class="s-chips">${optBtns({ ...q, opts: q.opts.map((x) => ({ ...x, sub: "" })) }, "s-chip")}</div>`;

  function ladderLook(): string {
    const r0 = result(), r = r0 && "head" in r0 ? r0 : null;
    let body: string;
    if (mode === "find") {
      const e = expiry(), sp = M!.spot();
      const coinQ = ask("coin");
      coinQ.opts.forEach((x) => (x.on = x.v === coin()));
      const whenQ = ask("when");
      whenQ.opts.forEach((x) => (x.on = x.v === e?.key));
      const riskQ = ask("risk");
      riskQ.opts.forEach((x) => (x.on = Number(x.v) === risk()));
      const up = e ? M!.targets("up", e.key).slice(0, 6).reverse() : [], dn = e ? M!.targets("down", e.key).slice(0, 6) : [];
      const t = target(), row = (d: Direction) => (v: number) => ({ v, label: price(v), pick: `aim:${d}:${v}`, on: dir() === d && t === v });
      if (t !== null && dir() === "up" && !up.includes(t)) up.unshift(t);
      if (t !== null && dir() === "down" && !dn.includes(t)) dn.push(t);
      body =
        `<h1 class="s-h1">Where will ${h(coin()!)} end?</h1>${chips(coinQ)}${chips(whenQ)}<p>Tap a price.</p>` +
        (sp && up.length + dn.length ? rungs(r, [...up.map(row("up")), { v: sp, label: `now ${price(sp)}`, pick: null, on: false }, ...dn.map(row("down"))]) : `<div class="s-note" role="status">${M!.status().ok && e ? "Nothing is on sale for this date. Pick another." : "Getting live prices…"}</div>`) +
        `<p class="s-lab">The most you can lose</p>${chips(riskQ)}${field(riskQ, "Or type it", false)}`;
    } else {
      const ix = ask("idx"), d = ask("dir"), now = typed("now"), st = INDICES[idx()!].step * 2, K = typed("strike");
      ix.opts.forEach((x) => (x.on = x.v === idx()));
      d.opts.forEach((x) => (x.on = x.v === callSide()));
      const c = now ? Math.round(now / st) * st : 0, up = callSide() === "up";
      const rows = now ? Array.from({ length: 13 }, (_, i) => c + ((up ? 9 : 3) - i) * st).filter((v) => v > 0) : [];
      if (K && !rows.includes(K)) rows.push(K);
      rows.sort((a, b) => b - a);
      body =
        `<h1 class="s-h1">Where does your trade win?</h1>${tipBox()}${chips(ix)}${chips(d)}${field(ask("now"), "Level now", false)}${field(ask("price"), "Price of one unit", false)}` +
        (rows.length ? `<p class="s-lab">Tap your strike, the number next to CE or PE</p>${rungs(r, rows.map((v) => ({ v, label: lvl(v), pick: `strike:${v}`, on: v === K })))}` : "") +
        `${field(ask("strike"), "Or type the strike", false)}${field({ ...ask("lots"), num: { prefix: "", steps: [] } }, "Lots", false)}`;
    }
    return (
      `<div class="s-bar">${backHome()}</div>${about()}${live()}${body}` +
      (r ? `<div class="s-result"><h2>${h(r.head)}</h2><p class="s-risk">${h(r.risk)}</p><p>${h(r.be)}.</p><dl class="s-lines"><div><dt>Most you can lose</dt><dd>${h(r.lose)}</dd></div><div><dt>${h(r.secondLabel)}</dt><dd>${h(r.second)}</dd></div></dl>${lines(r)}${assumptions()}<p class="s-small">${h(r.foot)}</p>${place()}</div>` : r0 && "note" in r0 ? trouble(r0) : "")
    );
  }

  function billLook(): string {
    const L = keys(), r = result();
    const LAB: Record<Key, string> = { coin: "Coin", dir: mode === "find" ? "I think it" : "CE or PE", when: "By", far: "It gets to", risk: "I can lose up to", idx: "My trade is on", now: "It is at, now", strike: "Strike", price: "Price of one unit", lots: "Lots" };
    const row = (k: Key) => {
      const typedRow = k === "now" || k === "strike" || k === "price";
      const val = typedRow ? `<label for="in-${k}">${h(LAB[k])}</label><input id="in-${k}" data-in="${k}" inputmode="decimal" autocomplete="off" placeholder="type it" value="${h(A[k] ?? "")}">` : `<span>${h(LAB[k])}</span><b>${h(said(k))}</b>`;
      const dis = has(k) ? "" : " disabled";
      return `<div class="s-row"><div>${val}</div>${btn("cycle", `${k}:-1`, "−", "s-pm", ` aria-label="Less: ${h(LAB[k])}"${dis}`)}${btn("cycle", `${k}:1`, "+", "s-pm", ` aria-label="More: ${h(LAB[k])}"${dis}`)}</div>`;
    };
    return (
      `<h1 class="s-h1">${mode === "find" ? "Your trade" : "Your bill"}</h1><p class="s-c">${mode === "find" ? "Tap + and − to say what you think" : "Type your trade, or tap + and −"}</p>${about()}${live()}${tipBox()}<hr>${L.map(row).join("")}<hr>` +
      (r
        ? "head" in r
          ? `${lines(r)}<hr><div class="s-total"><b>MOST YOU CAN LOSE</b><b>${h(r.lose)}</b></div><div class="s-sub"><span>${h(r.secondLabel)}</span><b>${h(r.second)}</b></div><div class="s-hl">${h(r.head)}</div><div class="s-hl s-risk">${h(r.risk)}</div><p>${h(r.be)}.</p>${assumptions()}<p class="s-small">${h(r.foot)}</p>${place()}`
          : trouble(r)
        : `<p>${mode === "find" ? "Getting live prices…" : "Type the missing numbers to see the bill."}</p>`) +
      backHome()
    );
  }

  // ---------- actions ----------
  const set = (k: Key, v: string) => {
    A = { ...A, [k]: v };
    anyway = false;
    if (k === "idx") {
      // another index has other levels and lots
      delete A.now;
      delete A.strike;
      size = "";
    }
    if (k === "coin" || (k === "dir" && mode === "find")) delete A.far;
    note = "";
  };
  /** + and − on the receipt: the next listed date or price, the next limit, or one notch on a typed number. */
  function cycle(k: Key, d: number) {
    const along = (list: string[], at: string) => list[Math.max(0, Math.min(list.length - 1, list.indexOf(at) + d))]!;
    if (k === "dir") return set("dir", (mode === "find" ? dir() : callSide()) === "up" ? "down" : "up");
    if (k === "coin") return set("coin", along(M!.coins().map((c) => c.id), coin()!));
    if (k === "idx") return set("idx", idx() === "nifty" ? "bank" : "nifty");
    if (k === "when") return set("when", along(M!.expiries().map((e) => e.key), expiry()!.key));
    if (k === "far") {
      const all = [...M!.targets(dir()!, expiry()!.key)].sort((a, b) => a - b).map(String);
      return set("far", along(all, String(target())));
    }
    if (k === "risk") {
      const now = risk()!;
      return set("risk", String(d > 0 ? (RISKS.find((r) => r > now) ?? now * 2) : ([...RISKS].reverse().find((r) => r < now) ?? now)));
    }
    const by = k === "now" ? 10 : k === "strike" ? INDICES[idx()!].step : 1;
    const v = typed(k)! + d * by;
    if (v > 0) set(k, String(Math.round(v * 100) / 100));
  }

  function act(what: string, v: string) {
    const [a = "", b = "", c = ""] = v.split(":");
    switch (what) {
      case "looks":
        looksOpen = !looksOpen;
        break;
      case "anyway":
        anyway = true;
        break;
      case "look":
        looksOpen = false;
        look = parseLook(v);
        open = null;
        try {
          o.storage?.setItem(LOOK_KEY, look);
        } catch {
          /* private mode: the look just isn't remembered */
        }
        break;
      case "mode":
        mode = v as Mode;
        A = {};
        anyway = false;
        open = null;
        tipOpen = false;
        note = tip = size = "";
        brok = String(DEFAULT_BROKERAGE);
        if (mode === "find") M!.enter();
        window.scrollTo(0, 0);
        break;
      case "again":
        return act("mode", mode);
      case "pick":
        if (a === "aim") {
          set("dir", b);
          set("far", c);
        } else set(a as Key, b);
        open = null;
        break;
      case "open":
        open = open === v ? null : (v as Key);
        break;
      case "next":
        open = null;
        break;
      case "step": {
        const k = a as Key, n = toNum(A[k] ?? "") + Number(b);
        if (n > 0) A = { ...A, [k]: String(Math.round(n * 100) / 100) };
        open = allAtOnce() ? null : k;
        break;
      }
      case "cycle":
        cycle(a as Key, Number(b));
        break;
      case "back": {
        if (!allAtOnce() && nav.back()) return;
        const L = keys(), k = current(), i = (k ? L.indexOf(k) : L.length) - 1;
        if (i < 0) return act("mode", "");
        for (const x of L.slice(i + 1)) if (!allAtOnce()) delete A[x];
        open = L[i]!;
        break;
      }
      case "tip":
        tipOpen = true;
        break;
      case "net":
        M!.setReal(v === "real");
        break;
      case "exch":
        M!.setExchange(v);
        break;
      case "review":
        push();
        return M!.review();
    }
    push();
    render();
    // Back undoes one answer at a time; the one-page looks are one step
    step(what === "mode" || what === "again" || (!allAtOnce() && (what === "pick" || what === "next")));
    if (what === "tip") document.getElementById("in-tip")?.focus();
    else if (!allAtOnce() && /^(mode|pick|next|back|again|anyway)$/.test(what)) arrive();
  }
  /** Keyboard and screen reader users land on the new question, not at the top of the page. */
  function arrive(top = true) {
    const el = o.root.querySelector<HTMLElement>(".s-ask h2, .s-h1--res, .s-result h2, .s-stop");
    if (!el) return;
    el.tabIndex = -1;
    el.focus({ preventScroll: true });
    if (top && look === "questions") window.scrollTo(0, 0);
  }

  // ---------- Back and refresh ----------
  let view = "start";
  const nav = createNav<Step>((s) => {
    if (o.onBack?.()) return step(true, view); // Back only closed something on top
    // the network is left alone: changing it signs the wallet out
    take(s);
    view = s.view;
    o.go?.(s.view);
    if (M && s.view === "start" && mode === "find") {
      M.setExchange(s.exchange);
      if (s.real) M.enter(); // real prices again, unless a wallet is connected
    }
    push();
    if (s.view === "start") {
      render();
      if (!allAtOnce()) arrive();
    }
  });
  function take(s: Step) {
    ({ mode, A, open, size, brok } = s);
    if (!M) mode = "check";
    anyway = tipOpen = false;
    note = "";
  }
  function step(isNew: boolean, at = "start") {
    view = at;
    nav.go({ view, mode, A, open, size, brok, real: M?.real() ?? false, exchange: M?.exchange().id ?? "" }, isNew);
  }
  const before = nav.saved();
  if (before) take(before);

  o.root.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-do]");
    if (b && !b.disabled) act(b.dataset.do!, b.dataset.v ?? "");
  });
  o.root.addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement, k = el.dataset.in;
    if (!k) return;
    if (k === "tip") tip = el.value;
    else if (k === "size") size = el.value;
    else if (k === "brok") brok = el.value;
    else {
      A = { ...A, [k]: el.value };
      anyway = false;
      if (!allAtOnce()) open = k as Key; // stay on this question until Next
    }
    push();
    render();
  });
  // a finished number is kept for Back and refresh
  o.root.addEventListener("change", (e) => {
    const el = e.target as HTMLInputElement;
    if (el.dataset.in) step(false);
    else if (el.dataset.adv !== undefined) o.advanced!.set(el.checked);
  });
  o.root.addEventListener("keydown", (e) => {
    const el = e.target as HTMLInputElement;
    if (e.key !== "Enter" || !el.dataset?.in || el.dataset.in === "tip") return;
    e.preventDefault();
    el.blur();
    const done = toNum(el.value) > 0;
    if (done) open = null;
    push();
    render();
    step(done && !allAtOnce());
    if (done && !allAtOnce()) arrive();
  });
  o.root.addEventListener("submit", (e) => {
    e.preventDefault();
    const t = readTip(tip);
    note = t.ok ? `We read: buy ${INDICES[t.index].name} ${lvl(t.strike)} ${t.call ? "CE" : "PE"}${t.price ? ` at ₹${t.price}` : ""}, ${t.lots} ${t.lots === 1 ? "lot" : "lots"}. If that is wrong, go back and type it yourself. ${t.note}`.trim() : t.note;
    if (t.ok) {
      const now = A.idx === undefined || A.idx === t.index ? A.now : undefined;
      size = "";
      A = { idx: t.index, dir: t.call ? "up" : "down", strike: String(t.strike), lots: String(t.lots), ...(now ? { now } : {}), ...(t.price ? { price: String(t.price) } : {}) };
      tipOpen = false;
      open = null;
    }
    render();
    step(t.ok);
  });

  function render() {
    const body = mode === "" ? home() : { sentence: sentenceLook, questions: questionsLook, ladder: ladderLook, bill: billLook }[look]();
    const tone = look === "questions" ? (mode === "" ? 0 : current() ? 1 + (keys().indexOf(current()!) % 5) : 9) : 0;
    o.root.dataset.look = look;
    document.body.dataset.look = look;
    document.body.dataset.tone = String(tone);
    const heading = document.activeElement?.matches('[tabindex="-1"]') && o.root.contains(document.activeElement);
    patch(
      o.root,
      `<div class="s-page s-page--${mode || "home"}">${body}</div><div class="s-change">${btn("looks", "", "Change the look", "s-link", ` aria-expanded="${looksOpen}"`)}` +
        (looksOpen ? `<div class="s-looks" role="group" aria-label="Look">${LOOKS.map((l) => btn("look", l.id, l.name, "", ` aria-pressed="${l.id === look}"`)).join("")}</div>` : "") +
        (o.advanced && mode === "" ? `<label class="s-adv"><input type="checkbox" data-adv${o.advanced.on() ? " checked" : ""}><span><b>Show futures (advanced)</b> You can lose money much faster there. Leave this off while you learn.</span></label>` : "") +
        `</div>`,
    );
    // prices arriving can put a new line above the heading, which then is another element
    if (heading && document.activeElement === document.body) arrive(false);
  }

  return {
    render() {
      push();
      render();
    },
    hide() {
      delete document.body.dataset.look;
      delete document.body.dataset.tone;
    },
    home: () => act("mode", M ? "" : "check"),
    /** Once the app is connected: after a refresh, back on the same prices. */
    start() {
      if (before && M && mode === "find") {
        M.setExchange(before.exchange);
        M.setReal(before.real);
      }
      step(false);
      push();
      render();
    },
    back: () => nav.back(),
    saved: () => before?.view ?? "start",
    again: () => act("again", ""),
    /** The app moved to another screen. */
    moved: (to: string, isNew: boolean) => {
      if (to !== view || !isNew) step(isNew && to !== view, to);
    },
    mode: () => mode,
  };
}
