// HTML builders for the review, result and portfolio screens. Pure string
// functions (escaped), so they can be unit-tested without a DOM.

import { closeNowCost } from "../lib/costs.ts";
import { PLAN_SHARES, type Plan } from "../lib/plan.ts";
import type { SpreadQuote } from "../lib/spread.ts";
import { chartPoints, type PayoffSpec } from "../lib/payoff.ts";
import { escapeHtml as h, localTime, money, pct, price, signedMoney, usd2 } from "../lib/format.ts";
import type { SpreadResult, OrderOutcome } from "../net/trader.ts";
import type { OpenOrder, Position, SubaccountInfo } from "../lib/ticker.ts";
import type { ClosedSpread, OrderRow, TradeRow, LegSummary } from "../lib/history.ts";

export const specOf = (q: SpreadQuote): PayoffSpec => ({ dir: q.legs.dir, K1: q.legs.K1, K2: q.legs.K2, n: q.n, cost: q.cost, fees: q.fees });

export function chartSvg(q: SpreadQuote): { svg: string; pts: { x: number; pl: number }[]; from: number; to: number } {
  const spec = specOf(q);
  const pts = chartPoints(spec, 14);
  const maxUp = Math.max(1e-9, ...pts.map((p) => p.pl));
  const maxDn = Math.max(1e-9, ...pts.map((p) => -p.pl));
  const H = 160, mid = H * (maxUp / (maxUp + maxDn)), bw = 600 / pts.length;
  const bars = pts
    .map((p, i) => {
      const hgt = Math.max(3, p.pl >= 0 ? (p.pl / maxUp) * (mid - 6) : (-p.pl / maxDn) * (H - mid - 6));
      const y = p.pl >= 0 ? mid - hgt : mid;
      return `<rect data-i="${i}" style="--i:${i}" x="${(i * bw + 4).toFixed(1)}" y="${y.toFixed(1)}" width="${(bw - 8).toFixed(1)}" height="${hgt.toFixed(1)}" rx="7" class="${p.pl >= 0 ? "is-up" : "is-dn"}"><title>${h(price(p.x))} · ${h(signedMoney(p.pl))}</title></rect>`;
    })
    .join("");
  const svg = `<svg viewBox="0 0 600 ${H}" role="img" aria-label="Profit or loss by price at expiry">${bars}<line x1="0" x2="600" y1="${mid.toFixed(1)}" y2="${mid.toFixed(1)}" stroke="#151515" stroke-width="2"/></svg>`;
  return { svg, pts, from: pts[0]!.x, to: pts[pts.length - 1]!.x };
}

/** Price labels under the chart, placed under the bars they describe: the range ends and both strikes. */
export function axisHtml(q: SpreadQuote, from: number, to: number, n = 14): string {
  const lo = Math.min(q.legs.K1, q.legs.K2), hi = Math.max(q.legs.K1, q.legs.K2);
  const at = (x: number) => ((((x - from) / (to - from)) * (n - 1) + 0.5) / n) * 100;
  return (
    `<div class="x-axis" aria-hidden="true"><span style="left:0">${h(price(from))}</span>` +
    `<span class="is-mid" style="left:${at(lo).toFixed(1)}%">${h(price(lo))}</span><span class="is-mid" style="left:${at(hi).toFixed(1)}%">${h(price(hi))}</span>` +
    `<span style="right:0">${h(price(to))}</span></div>`
  );
}

export interface ReviewModel {
  q: SpreadQuote;
  asset: string;
  target: number;
  dateLong: string;
  probability: number | null;
  chanceAny?: number | null; // of any profit at all
  netName: string;
  mainnet: boolean;
  subs: SubaccountInfo[]; // all subaccounts of the wallet
  selectedSub: number | null;
  assetRU: number | null;
  connected: boolean;
  balance: number | null;
  preTrade: { valid: boolean; reason: string | null; estFee: number | null } | null;
  createUrl: string;
  oneTap?: boolean; // orders signed by the one-tap session key
  maxCost?: number | null; // optional mainnet per-trade limit
  plan: { up: number; down: number }; // shares of the most to make / to lose; 0 = no alert
  wallet?: string | null; // the Derive wallet address, when connected
}

const shortAddr = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

/** Chosen before the money is in, when it is easiest to be honest about it. */
function planHtmlFor(m: ReviewModel): string {
  const pick = (id: string, on: number, sum: number, sign: string) =>
    `<select id="${id}" class="x-pick">${PLAN_SHARES.map((s) => `<option value="${s}"${s === on ? " selected" : ""}>${s ? `${sign}${h(usd2(s * sum))} (${s * 100}%)` : "No alert"}</option>`).join("")}</select>`;
  return (
    `<div class="x-card x-plan"><h2>When will you get out?</h2><p class="x-step">Decide now. The app tells you once, when either is reached.</p>` +
    `<dl class="x-rows"><div><dt><label for="planUp">Take the win at</label></dt><dd>${pick("planUp", m.plan.up, m.q.maxProfit, "+")}</dd></div>` +
    `<div><dt><label for="planDown">Cut the loss at</label></dt><dd>${pick("planDown", m.plan.down, m.q.maxLoss, "−")}</dd></div></dl>` +
    `<p class="x-step">It can only check while this app is open and your wallet is connected. It never sells for you.</p></div>`
  );
}

export function reviewHtml(m: ReviewModel): string {
  const q = m.q, up = q.legs.dir === "up";
  const quit = closeNowCost(q);
  const ch = chartSvg(q);
  const li = q.legs.long.instrument.name, si = q.legs.short.instrument.name;
  const inRU = m.subs.filter((s) => s.riskUniverse === m.assetRU);
  const subRow = !m.connected
    ? ``
    : inRU.length
      ? `<div><dt><label for="subPick">Derive account</label></dt><dd><select id="subPick" class="x-pick">${inRU
          .map((s) => `<option value="${s.id}"${s.id === m.selectedSub ? " selected" : ""}>#${s.id} · ${h(usd2(s.value))}</option>`)
          .join("")}</select></dd></div>`
      : `<div><dt>Derive account</dt><dd class="x-dn">None for ${h(m.asset)}</dd></div>`;
  const noSubHint =
    m.connected && !inRU.length
      ? `<p class="x-warn" id="noSubHint">Derive keeps a separate account for ${h(m.asset)} options, and you don’t have one yet. <button type="button" class="x-edit x-small" id="newSubBtn">Open it and add money</button></p>`
      : "";
  const short = m.balance !== null && m.balance < q.worstLoss;
  const after = m.connected && m.balance !== null ? `<div data-bal><dt>Left in your account</dt><dd${short ? ' class="x-dn"' : ""}>${short ? "Not enough money" : h(usd2(m.balance - q.maxLoss))}</dd></div>` : "";
  const slip = Math.round((Number(q.longLimit) / Number(q.longPrice) - 1) * 100);
  const loseChance = m.chanceAny == null ? "" : ` ${h(pct(1 - m.chanceAny))} chance you lose money.`;
  const left =
    `<div class="x-card x-pos-card"><div class="x-card__top"><span>Your trade${m.mainnet ? "" : " · practice money"}</span><button type="button" class="x-edit" id="edit">Change</button></div>` +
    `<p class="x-rh">Make <mark class="x-m-amt">${h(money(q.maxProfit))}</mark> if ${h(m.asset)} ends ${up ? "above" : "below"} <mark class="x-m-tgt">${h(price(q.legs.K2))}</mark> on <mark class="x-m-date">${h(m.dateLong)}</mark></p>` +
    `<p class="x-rh x-rh--risk">Lose up to ${h(money(q.worstLoss))} if it ends ${up ? "below" : "above"} ${h(price(q.legs.K1))}.${loseChance}</p>` +
    `<p class="x-chcap">What you make or lose at each ${h(m.asset)} price on that day. Tap a bar.</p><div class="x-chart" id="chart">${ch.svg}<span class="x-tip" id="tip" role="status" hidden></span></div>` +
    axisHtml(q, ch.from, ch.to) +
    `</div>`;
  const rows =
    `<div><dt>You pay now, fees included</dt><dd>${h(usd2(q.maxLoss))}</dd></div>` +
    `<div><dt>Most you can lose, if the price moves while you confirm</dt><dd class="x-dn">${h(usd2(q.worstLoss))}</dd></div>` +
    `<div><dt>Most you can make</dt><dd class="x-up">${h(usd2(q.maxProfit))}</dd></div>` +
    (m.chanceAny == null ? "" : `<div><dt>Chance of any profit</dt><dd>${h(pct(m.chanceAny))}</dd></div>`) +
    (m.probability === null ? "" : `<div><dt>Chance of making the most</dt><dd>${h(pct(m.probability))}</dd></div>`) +
    `<div><dt>If you sold right away</dt><dd>${quit === null ? "Nobody is buying it back now" : `You would lose about ${h(usd2(quit))}`}</dd></div>` +
    `<div><dt>Ends</dt><dd>${h(localTime(q.legs.long.instrument.expiry * 1000))}</dd></div>` +
    (q.belowMinimum ? `<div><dt>Size</dt><dd>The smallest the exchange sells</dd></div>` : "") +
    (m.mainnet && m.maxCost ? `<div><dt>Your limit</dt><dd>${h(money(m.maxCost))} per real-money trade</dd></div>` : "") +
    after;
  const fine =
    `<div><dt>Wallet</dt><dd${m.connected && m.wallet ? ' class="x-mono x-addr"' : ' class="x-muted"'}>${m.connected && m.wallet ? h(shortAddr(m.wallet)) : "Not connected"}</dd></div>` +
    subRow +
    `<div><dt>Buy</dt><dd>${h(q.amount)} <span class="x-mono">${h(li)}</span> at ${h(usd2(Number(q.longPrice)))}</dd></div>` +
    `<div><dt>Sell</dt><dd>${h(q.amount)} <span class="x-mono">${h(si)}</span> at ${h(usd2(Number(q.shortPrice)))}</dd></div>` +
    `<div><dt>Price before fees</dt><dd>${h(usd2(q.cost))}</dd></div>` +
    `<div><dt>Derive’s fees</dt><dd>${h(usd2(q.fees))}</dd></div>` +
    `<div><dt>You get your money back at</dt><dd>${h(price(q.breakeven))}</dd></div>` +
    `<div><dt>If prices move while you confirm</dt><dd>The whole trade never costs more than ${h(usd2(q.worstLoss))} (${slip}% worse), or nothing is bought</dd></div>` +
    (m.connected ? `<div><dt>Approved by</dt><dd id="signedBy">${m.oneTap ? "One-tap key (your wallet won’t ask)" : "Your wallet (it asks 3 times)"}</dd></div>` : "") +
    (m.preTrade?.valid ? `<div><dt>Derive’s check</dt><dd class="x-ok">Passed</dd></div>` : "") +
    `<div><dt>How it is sent</dt><dd>As two orders, one after the other. Derive’s margin rules apply.</dd></div>`;
  return (
    `<div class="x-review">${left}<div class="x-rcol"><div class="x-card x-det-card"><dl class="x-rows">${rows}</dl>${m.preTrade && !m.preTrade.valid && !(m.balance !== null && m.balance < q.worstLoss) ? `<p class="x-warn">Derive would refuse this: ${h(m.preTrade.reason || "no reason given")}</p>` : ""}${noSubHint}` +
    `<details class="x-ctr" id="contracts"><summary>More details<i aria-hidden="true"></i></summary><dl class="x-rows x-rows--tight">${fine}</dl>` +
    (m.connected ? `<div class="x-sheet__btns" style="justify-content:center;margin-top:10px"><button type="button" class="x-edit x-small" id="checkOrder">Test the order without buying</button></div><p class="x-step" id="checkStep" role="status"></p>` : "") +
    `</details></div>` +
    planHtmlFor(m) +
    (m.mainnet
      ? `<div class="x-real" role="alert">This is real money. Type <b>REAL MONEY</b> to go on.<input id="realIn" autocomplete="off" spellcheck="false" aria-label="Type REAL MONEY to confirm"></div>`
      : "") +
    `<p class="x-warn" id="halfNote">This is sent as two orders, and sometimes only the first goes through. The app then tries to sell it back, which costs extra. If nobody buys it, you could lose up to <b>${h(usd2(q.halfLoss))}</b> instead of ${h(usd2(q.worstLoss))}.</p>` +
    `<label class="x-agree"><input type="checkbox" id="agree"><span>I understand I can lose up to ${h(usd2(q.worstLoss))}, or up to ${h(usd2(q.halfLoss))} if only the first order goes through. ${m.mainnet ? "This is real money." : "This is practice money."}</span></label>` +
    `<button type="button" class="x-buy x-confirm" id="confirm" disabled>Tick the box to continue</button><p class="x-step" id="step" role="status"></p>` +
    `</div></div>`
  );
}

/** The countdown ring inside Confirm: how long until the quote refreshes. */
export function ringHtml(secs: number, total = 10): string {
  const C = 2 * Math.PI * 11;
  const off = C * (1 - Math.max(0, Math.min(total, secs)) / total);
  return `<span class="x-ring" aria-label="Quote refreshes in ${secs} seconds"><svg viewBox="0 0 26 26" aria-hidden="true"><circle cx="13" cy="13" r="11" class="x-ring__bg"/><circle cx="13" cy="13" r="11" class="x-ring__fg" stroke-dasharray="${C.toFixed(2)}" stroke-dashoffset="${off.toFixed(2)}"/></svg><b>${secs}</b></span>`;
}

function legRow(label: string, o: OrderOutcome | null): string {
  if (!o) return "";
  const fills = o.fills.length ? o.fills.map((f) => `${f.amount} @ ${usd2(f.price)} (fee ${usd2(f.fee)})`).join("<br>") : "no fill";
  return `<tr><td>${h(label)}<br><span class="x-mono">${h(o.instrument)}</span></td><td>${h(o.direction)} ${o.amount}</td><td>${h(o.status)}${o.error ? `<br><span class="x-dn">${h(o.error)}</span>` : ""}</td><td>${fills}</td><td><code>${h(o.orderId ?? "—")}</code></td></tr>`;
}

/** What happened, in one sentence about money. The exchange's own words are one tap away. */
export function resultHtml(r: SpreadResult, ends: string): string {
  const spent = r.netDebit + r.fees;
  const [title, body] = {
    filled: ["You own it", `You paid ${usd2(spent)}, fees included. That is the most you can lose. It ends ${ends}.`],
    "not-filled": ["Nothing was bought", spent > 0.005 ? `It cost you ${usd2(spent)} in fees.` : "You paid nothing. The price moved or nobody was selling. You can try again."],
    unwound: ["The trade did not go through", `Only the first half could be bought, so the app sold it back at once. It cost you ${usd2(spent)} to undo.`],
    exposed: ["Only half the trade went through", "You still own one option, and the app could not sell all of it back. Open your trades and sell it there."],
  }[r.status] as [string, string];
  return (
    `<h2>${h(title)}</h2><p id="doneMsg">${h(body)}</p>` +
    `<div class="x-sheet__btns" style="justify-content:center">${r.status === "filled" || r.status === "exposed" ? `<button type="button" class="x-edit" id="again">Find another</button><button type="button" class="x-buy" id="toPort">See my trade <span class="x-arr">→</span></button>` : `<button type="button" class="x-edit" id="toPort">My trades</button><button type="button" class="x-buy" id="again">Back to the trade <span class="x-arr">→</span></button>`}</div>` +
    `<div id="doneTap"></div>` +
    `<details class="x-card x-ctr" id="orders"><summary>Order details<i aria-hidden="true"></i></summary><p>${h(r.message)}</p><div class="x-scroll"><table class="x-tbl" id="fills"><thead><tr><th>Order</th><th>Side</th><th>Status</th><th>Filled</th><th>Order id</th></tr></thead><tbody>` +
    legRow("Buy", r.long) +
    legRow("Sell", r.short) +
    legRow("Sold back", r.unwind) +
    `</tbody></table></div><dl class="x-rows"><div><dt>Price before fees</dt><dd>${h(usd2(r.netDebit))}</dd></div><div><dt>Fees</dt><dd>${h(usd2(r.fees))}</dd></div></dl></details>`
  );
}

/** After selling: what came back and what the trade made or lost. paid includes the opening fees, as Derive's average price does; null when unknown. */
export function soldText(out: OrderOutcome[], wanted: number[], paid: number | null): string {
  const all = out.length === wanted.length && out.every((o, i) => Math.abs(o.filled - Math.abs(wanted[i]!)) < 1e-9);
  if (!out.some((o) => o.filled > 0)) return `Nothing was sold${out.find((o) => o.error)?.error ? ": " + out.find((o) => o.error)!.error : ". Nobody was buying at that price"}. You still own the trade. Try again in a moment.`;
  const back = out.reduce((s, o) => s + (o.direction === "sell" ? 1 : -1) * o.avgPrice * o.filled - o.fee, 0);
  if (!all) return "Only part of it was sold. You still own the rest. Try again in a moment.";
  const got = back >= 0 ? `You got back ${usd2(back)}.` : `Closing it cost ${usd2(-back)}.`;
  if (paid === null) return `Sold. ${got}`;
  const pl = back - paid;
  return `Sold. ${got} You ${pl < 0 ? "lost" : "made"} ${usd2(Math.abs(pl))} on this trade, fees included.`;
}

const part = (p: Position, n: number): Position => {
  const k = n / Math.abs(p.amount);
  return k >= 1 - 1e-9 ? p : { ...p, amount: p.amount * k, unrealizedPnl: p.unrealizedPnl * k };
};
const family = (p: Position) => p.instrument.replace(/-[\d_.]+-([CP])$/, "-$1");

/**
 * Group positions into spreads: same expiry and type, one bought, one sold. Two trades can share
 * a contract, and the account then shows one combined amount, so a position may be split:
 * first the way the plans say, then equal sizes, then whatever still matches.
 */
export function pairSpreads(pos: Position[], plans: Pick<Plan, "long" | "short" | "n">[] = []): { pairs: [Position, Position][]; singles: Position[] } {
  const left = [...pos];
  const pairs: [Position, Position][] = [];
  const take = (a: Position, b: Position, n: number) => {
    pairs.push([part(a, n), part(b, n)]);
    for (const p of [a, b]) {
      const i = left.indexOf(p), rest = Math.abs(p.amount) - n;
      if (rest > 1e-9) left[i] = part(p, rest);
      else left.splice(i, 1);
    }
  };
  for (const p of plans) {
    const a = left.find((x) => x.instrument === p.long && x.amount > 0), b = left.find((x) => x.instrument === p.short && x.amount < 0);
    if (a && b) take(a, b, Math.min(p.n, a.amount, -b.amount));
  }
  for (const same of [true, false])
    for (let found = true; found; ) {
      found = false;
      for (const a of left) {
        const b = a.amount > 0 ? left.find((x) => x.amount < 0 && family(x) === family(a) && (!same || Math.abs(x.amount + a.amount) < 1e-9)) : undefined;
        if (!b) continue;
        take(a, b, Math.min(a.amount, -b.amount));
        found = true;
        break;
      }
    }
  return { pairs, singles: left };
}

const WALLET_IC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 7V5.5A1.5 1.5 0 0 0 18.5 4h-13A1.5 1.5 0 0 0 4 5.5v13A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V17"/><path d="M15 9h5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-5a3 3 0 0 1 0-8z"/><circle cx="15.5" cy="13" r="1"/></svg>';

/** One empty state for Portfolio and History before a wallet is connected. */
export function connectEmptyHtml(what: "portfolio" | "history"): string {
  const [title, body] =
    what === "portfolio"
      ? ["Your trades live here", "Connect a wallet to see what you own and how it is doing."]
      : ["Your finished trades live here", "Connect a wallet to see what you made and lost."];
  return `<div class="x-card x-emptycard" id="${what}Empty"><span class="x-emptyic">${WALLET_IC}</span><h2>${title}</h2><p class="x-empty">${body}</p><button type="button" class="x-buy" data-connect>Connect wallet <span class="x-arr">→</span></button></div>`;
}

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "ETH-20261127-2500-C" → { asset ETH, date "Nov 27", strike 2500, type C }; null for other names. */
/** When an option pays out: 08:00 UTC on its date, on all three exchanges' Derive-style names. */
const endsAt = (name: string): string => {
  const m = /-(\d{4})(\d{2})(\d{2})-/.exec(name);
  return m ? localTime(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, 8)) : "";
};
export function describeOption(name: string): { asset: string; date: string; strike: number; type: "C" | "P" } | null {
  const m = /^([A-Z0-9]+)-(\d{4})(\d{2})(\d{2})-([\d_.]+)-([CP])$/.exec(name);
  if (!m) return null;
  const mo = MON[Number(m[3]) - 1];
  if (!mo) return null;
  return { asset: m[1]!, date: `${mo} ${Number(m[4])}`, strike: Number(m[5]!.replace("_", ".")), type: m[6] as "C" | "P" };
}

/** The two ends of a spread, from what was paid for it. */
const limits = (a: Position, b: Position, da: ReturnType<typeof describeOption>, db: ReturnType<typeof describeOption>): string => {
  if (!da || !db) return "";
  const paid = a.amount * (a.averagePrice - b.averagePrice), most = a.amount * Math.abs(da.strike - db.strike) - paid;
  return paid > 0 && most > 0 ? `<p class="x-step">With the fees you paid, this can lose at most ${h(usd2(paid))} and make at most ${h(usd2(most))}.</p>` : "";
};

/** The card's big number uses the exchange's in-between price; the plan and a sale do not. */
const saleLine = (v: number | undefined): string =>
  v === undefined ? "" : `<p class="x-step" data-sale>If you sell it now, you would be ${v < 0 ? "down" : "up"} about <b>${h(usd2(Math.abs(v)))}</b>, after fees and the gap between buying and selling prices.</p>`;

/** What the user planned, on the position's own card. */
const planLine = (p: Plan | undefined): string =>
  !p
    ? ""
    : `<p class="x-step" data-plan>${p.hit ? `Your plan was reached (${h(signedMoney(p.hit.pnl))}).` : p.up || p.down ? `Your plan: ${[p.up ? `take the win at +${h(usd2(p.up * p.most))}` : "", p.down ? `cut the loss at −${h(usd2(p.down * p.paid))}` : ""].filter(Boolean).join(", ")}.` : "You chose no alerts for this trade."}</p>`;

/** At most one alert, the worst news first; otherwise a reminder that plans can't be checked. */
export function alertHtml(hits: Plan[], unchecked: number): string {
  const p = [...hits].sort((a, b) => Number(a.hit!.side === "up") - Number(b.hit!.side === "up"))[0];
  if (p) {
    const d = describeOption(p.long), up = p.hit!.side === "up";
    return (
      `<div class="x-alert${up ? "" : " is-down"}" role="alert"><p><b>Your ${h(d ? `${d.asset} ${d.date}` : "")} trade reached your plan.</b> It is ${up ? "up" : "down"} about ${h(usd2(Math.abs(p.hit!.pnl)))} if you sell now. ` +
      `${up ? "You said you would take the win here." : "Before you bought it, you said you would cut the loss here."}</p>` +
      `<div class="x-sheet__btns"><button type="button" class="x-edit" data-alert="ok">Keep it, don’t ask again</button><button type="button" class="x-buy" data-alert="see">See the trade</button></div></div>`
    );
  }
  return unchecked
    ? `<div class="x-alert is-quiet"><p>You have ${unchecked === 1 ? "an open trade" : `${unchecked} open trades`} with an exit plan. Connect your wallet so the app can check ${unchecked === 1 ? "it" : "them"}.</p><div class="x-sheet__btns"><button type="button" class="x-edit" data-alert="connect">Connect</button></div></div>`
    : "";
}

export function portfolioHtml(sub: SubaccountInfo | null, netName: string, connected: boolean, o: { mainnet?: boolean; maxCost?: number | null; leverageCap?: number; leverageMax?: number; hasPositions?: boolean; plans?: Plan[]; saleNow?: (p: Plan) => number | undefined; advanced?: boolean } = {}): string {
  if (!connected) return connectEmptyHtml("portfolio");
  if (!sub) return `<div class="x-card"><h2>Your trades</h2><p class="x-empty">Nothing here yet.</p></div>`;
  const { pairs, singles } = pairSpreads(sub.positions, o.plans);
  const pnlB = (v: number) => `<b class="${v < 0 ? "x-dn" : "x-up"}">${h(v < 0 ? usd2(v) : "+" + usd2(v))}</b>`;
  const leg = (p: Position) =>
    `<div class="x-leg" data-leg><span><span class="x-mono">${h(p.instrument)}</span><small>${p.amount > 0 ? "Bought" : "Sold"} ${+Math.abs(p.amount).toFixed(6)} at ${h(usd2(p.averagePrice))} · now ${h(usd2(p.markPrice))}</small></span>${pnlB(p.unrealizedPnl)}</div>`;
  const spreadCard = ([a, b]: [Position, Position]) => {
    const da = describeOption(a.instrument), db = describeOption(b.instrument);
    const name = da && db ? `${h(da.asset)} ${da.strike < db.strike ? "goes up" : "goes down"} to ${h(price(db.strike))}` : "Your trade";
    const pl = a.unrealizedPnl + b.unrealizedPnl;
    const plan = o.plans?.find((p) => p.long === a.instrument && p.short === b.instrument);
    return `<article class="x-pos"><header><span><b>${name}</b><small>${da ? "Ends " + h(endsAt(a.instrument)) : ""}</small></span>${pnlB(pl)}</header>${limits(a, b, da, db)}${saleLine(plan && o.saleNow?.(plan))}${planLine(plan)}<div class="x-pos__acts"><button type="button" class="x-edit x-small" data-close-spread="${h(a.instrument)}|${h(b.instrument)}" data-n="${a.amount}">Sell it now</button></div><details class="x-ctr" data-keep="${h(a.instrument)}|${h(b.instrument)}"><summary>More details<i aria-hidden="true"></i></summary>${leg(a)}${leg(b)}</details></article>`;
  };
  const singleCard = (p: Position) => {
    const d = describeOption(p.instrument);
    const name = d ? `${h(d.asset)} ${h(price(d.strike))} ${d.type === "C" ? "call" : "put"}` : h(p.instrument);
    return `<article class="x-pos"><header><span><b>${name}</b><small>${d ? "Ends " + h(endsAt(p.instrument)) : ""}</small></span>${pnlB(p.unrealizedPnl)}</header>${leg(p)}<div class="x-pos__acts"><button type="button" class="x-edit x-small" data-close="${h(p.instrument)}" data-n="${Math.abs(p.amount)}">${p.amount > 0 ? "Sell it now" : "Buy it back"}</button></div></article>`;
  };
  const rows = pairs.map(spreadCard).join("") + singles.map(singleCard).join("");
  const orders = sub.openOrders.length
    ? `<table class="x-tbl" id="orders"><thead><tr><th>Instrument</th><th>Side</th><th>Filled</th><th>Limit</th><th></th></tr></thead><tbody>${sub.openOrders
        .map(
          (o: OpenOrder) =>
            `<tr><td><span class="x-mono">${h(o.instrument)}</span></td><td>${h(o.direction)} ${o.amount}</td><td class="n">${o.filled}</td><td class="n">${h(usd2(o.limitPrice))}</td><td><button type="button" class="x-edit x-small" data-cancel="${h(o.orderId)}|${h(o.instrument)}">Cancel</button></td></tr>`,
        )
        .join("")}</tbody></table>`
    : `<p class="x-empty">No open orders.</p>`;
  const busy = o.advanced || sub.openOrders.length > 0;
  return (
    `<div class="x-card"><h2>Your trades</h2><p class="x-step x-left">${o.mainnet ? "Real money" : "Practice money"} · account #${sub.id}</p>` +
    (sub.positions.length
      ? `<div class="x-poslist" id="positions">${rows}</div>`
      : `<p class="x-empty">You have no open trades.</p>`) +
    `<p class="x-step" id="portStep" role="status"></p></div>` +
    (busy ? `<div class="x-card"><h2>Open orders</h2>${orders}<div class="x-sheet__btns" style="margin-top:10px;flex-wrap:wrap"><button type="button" class="x-edit x-kill" id="cancelAll">Cancel all orders</button><button type="button" class="x-edit x-kill" id="closeAllPos"${o.hasPositions ? "" : " disabled"}>Close all positions</button></div><p class="x-step">“Close all” cancels every waiting order first, then sells or buys back everything you own${o.advanced ? ", futures too" : ""}.</p></div>` : "") +
    (o.advanced || o.mainnet ? `<div class="x-card"><h2>Safety</h2><label for="maxCostIn">Optional limit per mainnet trade (USD). Empty = no limit. For perps it limits the money you put in.</label><input id="maxCostIn" class="x-in" inputmode="decimal" autocomplete="off" value="${o.maxCost ? h(String(o.maxCost)) : ""}" placeholder="No limit"><div class="x-sheet__btns" style="margin-top:8px"><button type="button" class="x-edit" id="maxCostSave">Save limit</button></div>` +
    `<label for="levCapIn">Perp leverage cap (1–${o.leverageMax ?? 10}×)</label><input id="levCapIn" class="x-in" inputmode="decimal" autocomplete="off" value="${h(String(o.leverageCap ?? 5))}"><div class="x-sheet__btns" style="margin-top:8px"><button type="button" class="x-edit" id="levCapSave">Save cap</button></div>` +
    `<p class="x-step">Mainnet trades always need REAL MONEY typed and enough collateral.${o.mainnet ? " You are on mainnet." : ""}</p></div>` : "")
  );
}

// ---------- history ----------

const when = (ms: number) => (ms > 0 ? localTime(ms) : "—");
const pnlCls = (v: number) => (v >= 0 ? "x-pnl-pos" : "x-pnl-neg");

/** "ETH up to $2,850 · Oct 30" */
function tradeName(long: string, short: string): string {
  const a = describeOption(long), b = describeOption(short);
  return a && b ? `${a.asset} ${a.strike < b.strike ? "up" : "down"} to ${price(b.strike)} · ${a.date}` : `${long} / ${short}`;
}

export function historyHtml(m: { connected: boolean; netName: string; subId: number | null; spreads: ClosedSpread[]; closedSingles: LegSummary[]; trades: TradeRow[]; orders: OrderRow[]; loading: boolean; error: string | null; note?: string | null }): string {
  if (!m.connected) return connectEmptyHtml("history");
  if (m.subId === null) return `<div class="x-card"><h2>History</h2><p class="x-empty">Nothing here yet.</p></div>`;
  const total = [...m.spreads, ...m.closedSingles].reduce((s, x) => s + x.pnl, 0); // halves that were sold back count too
  const spreads = m.spreads.length
    ? `<table class="x-tbl" id="closedSpreads"><thead><tr><th>Trade</th><th>Size</th><th>Ended</th><th>Fees</th><th>Won or lost</th></tr></thead><tbody>${m.spreads
        .map((s) => `<tr><td>${h(tradeName(s.long.instrument, s.short.instrument))}</td><td class="n">${+s.size.toFixed(6)}</td><td>${h(when(s.closedAt))}${s.heldToEnd ? "<br><small>Held to the end</small>" : ""}</td><td class="n">${h(usd2(s.fees))}</td><td class="n ${pnlCls(s.pnl)}">${h(usd2(s.pnl))}</td></tr>`)
        .join("")}</tbody></table>`
    : `<p class="x-empty">No finished trades yet.</p>`;
  const singles = m.closedSingles.length ? `<p class="x-step">Single options: ${m.closedSingles.map((l) => `${h(l.instrument)} ${h(usd2(l.pnl))}`).join(" · ")}</p>` : "";
  const sum = m.spreads.length || m.closedSingles.length ? `<p class="x-step" id="pnlTotal">${total < 0 ? "Lost" : "Made"} in total: <b class="${pnlCls(total)}">${h(usd2(total))}</b> (after fees)</p>` : "";
  const trades = m.trades.length
    ? `<table class="x-tbl" id="trades"><thead><tr><th>Time</th><th>Instrument</th><th>Side</th><th>Price</th><th>Fee</th></tr></thead><tbody>${m.trades
        .slice(0, 50)
        .map((t) => `<tr><td>${h(when(t.timestamp))}</td><td><span class="x-mono">${h(t.instrument)}</span></td><td>${h(t.direction)} ${t.amount}</td><td class="n">${h(usd2(t.price))}</td><td class="n">${h(usd2(t.fee))}</td></tr>`)
        .join("")}</tbody></table>`
    : `<p class="x-empty">No trades.</p>`;
  const orders = m.orders.length
    ? `<table class="x-tbl" id="orderHistory"><thead><tr><th>Time</th><th>Instrument</th><th>Side</th><th>Status</th><th>Order id</th></tr></thead><tbody>${m.orders
        .slice(0, 50)
        .map((o) => `<tr><td>${h(when(o.timestamp))}</td><td><span class="x-mono">${h(o.instrument)}</span></td><td>${h(o.direction)} ${o.filled}/${o.amount}</td><td>${h(o.status)}</td><td><code>${h(o.orderId)}</code></td></tr>`)
        .join("")}</tbody></table>`
    : `<p class="x-empty">No orders.</p>`;
  return (
    `<div class="x-card"><h2>Finished trades</h2>${m.loading ? '<p class="x-step">Loading…</p>' : ""}${m.error ? `<p class="x-warn">${h(m.error)}</p>` : ""}${spreads}${singles}${sum}<p class="x-step">A trade you just closed can take about 20 seconds to show here.</p>${m.note ? `<p class="x-step" id="histNote">${h(m.note)}</p>` : ""}</div>` +
    (m.trades.length || m.orders.length ? `<details class="x-card x-ctr" data-keep="orders"><summary>Every order<i aria-hidden="true"></i></summary><h2>Bought and sold</h2><div class="x-scroll">${trades}</div><h2>Orders</h2><div class="x-scroll">${orders}</div></details>` : "")
  );
}

// ---------- deposit / withdraw / one-tap sheets ----------
export interface DepositSheetModel {
  mode: "new" | "existing";
  netName: string;
  mainnet: boolean;
  asset: string;
  riskUniverse: number | null;
  riskUniverseName: string;
  subId: number | null;
  walletUsdc: string | null;
  minDeposit: number;
  noAccount: boolean;
  wallet: string;
}

/** Free test ETH. The first needs a Google account; the second makes the browser work for it, and needs no account. */
const FAUCETS = [
  ["Google’s faucet", "https://cloud.google.com/application/web3/faucet/ethereum/sepolia"],
  ["the mining faucet", "https://sepolia-faucet.pk910.de/"],
] as const;

export function depositSheetHtml(m: DepositSheetModel): string {
  const title = m.mainnet ? "Add real money" : "Add practice money";
  const why =
    m.mode === "new"
      ? `This opens your account for ${h(m.asset)} trades on the exchange, Derive, and moves ${m.mainnet ? "" : "practice "}dollars into it. ${m.mainnet ? "USDC is a digital dollar: 1 USDC is worth about $1." : "It is all free, and none of it is real."}`
      : `Moves ${m.mainnet ? "" : "practice "}dollars from your wallet into account #${m.subId}.`;
  const practice = m.mainnet
    ? ""
    : `<div class="x-prac" id="practiceHelp"><p><b>Step 1 of 3. Get a little test ETH.</b> It pays the practice network’s fees. Ask for it at ${FAUCETS.map(([n, u]) => `<a href="${u}" target="_blank" rel="noopener">${n}</a>`).join(" or ")}, and paste your wallet’s address there: <span class="x-mono">${h(m.wallet)}</span></p>` +
      `<p><b>Step 2 of 3. Get practice dollars.</b> <button type="button" class="x-edit x-small" id="mintBtn">Get 1,000 now</button></p><p class="x-step x-left" id="mintStep" role="status"></p>` +
      `<p><b>Step 3 of 3. Move them into your account.</b> Your wallet may ask twice: once to allow it, once to send it.</p></div>`;
  return (
    `<h2>${h(title)}</h2><p>${why}</p>` +
    (m.noAccount ? `<p class="x-warn" id="noAccountNote">This wallet has no account yet, so this opens one.</p>` : "") +
    practice +
    `<label for="depAmt">${m.mainnet ? "How much, in USDC?" : "How many practice dollars?"} At least $${m.minDeposit}.</label><input id="depAmt" class="x-in" inputmode="decimal" autocomplete="off" placeholder="${m.mainnet ? "" : "1000"}">` +
    `<p class="x-step" id="depWallet">${m.walletUsdc === null ? "Reading your wallet…" : `In your wallet: ${h(m.walletUsdc)} USDC`}</p>` +
    `<div id="depPlan"></div>` +
    (m.mainnet ? `<div class="x-real" role="alert">This moves real money from your wallet and costs a network fee. Type <b>REAL MONEY</b> to enable it.<input id="depReal" autocomplete="off" spellcheck="false" aria-label="Type REAL MONEY to confirm"></div>` : "") +
    `<div class="x-sheet__btns" style="margin:10px 0 8px"><button class="x-buy" type="button" id="depGo" disabled>Continue</button></div><p class="x-step" id="depStep" role="status"></p>`
  );
}

export function planHtml(steps: { label: string; state: "todo" | "now" | "done"; hash?: string; explorer: string }[], gas: string | null): string {
  return (
    `<ol class="x-steps" id="depSteps">${steps
      .map((s, i) => `<li class="${s.state === "done" ? "is-done" : s.state === "now" ? "is-now" : ""}"><span>${i + 1}. ${h(s.label)}</span>${s.hash ? `<a href="${h(s.explorer)}/tx/${h(s.hash)}" target="_blank" rel="noopener">tx ${h(s.hash.slice(0, 10))}…</a>` : ""}</li>`)
      .join("")}</ol>` + (gas ? `<p class="x-step" id="depGas">Network fee: ${h(gas)}</p>` : "")
  );
}

export function withdrawSheetHtml(m: { subId: number; balance: number; owner: string; mainnet: boolean; netName: string }): string {
  return (
    `<h2>Take money out</h2><p>Sends ${m.mainnet ? "" : "practice "}dollars (USDC) from account #${m.subId} back to your own wallet <span class="x-mono">${h(m.owner)}</span>. Your wallet asks you first. It can take a while to arrive.</p>` +
    `<label for="wdAmt">How much? You have ${h(usd2(m.balance))}</label><input id="wdAmt" class="x-in" inputmode="decimal" autocomplete="off">` +
    `<p class="x-step">Derive may take a fee of up to $1.</p>` +
    (m.mainnet ? `<div class="x-real" role="alert">Real money withdrawal. Type <b>REAL MONEY</b> to enable it.<input id="wdReal" autocomplete="off" spellcheck="false" aria-label="Type REAL MONEY to confirm"></div>` : "") +
    `<div class="x-sheet__btns" style="margin:10px 0 8px"><button class="x-buy" type="button" id="wdGo">Withdraw</button></div><p class="x-step" id="wdStep" role="status"></p>`
  );
}

export function oneTapHtml(m: { subIds: number[]; hours: number; mainnet: boolean }): string {
  return (
    `<h2>Turn on one-tap trading?</h2><p>Right now your wallet asks three times for each trade. If you turn this on, it asks once, and for the next ${m.hours} hours this page can trade with the money in account${m.subIds.length > 1 ? "s" : ""} #${m.subIds.join(", #")} without asking again.</p>` +
    `<p>It can never take your money out. Closing this page ends it. Being asked each time is slower, but gives you time to think.${m.mainnet ? " Every mainnet trade still needs REAL MONEY typed." : ""}</p>` +
    `<div class="x-sheet__btns" style="margin:10px 0 8px"><button class="x-edit" type="button" id="tapLater">Keep asking me</button><button class="x-edit" type="button" id="tapOn">Turn it on</button></div><p class="x-step" id="tapStep" role="status"></p>`
  );
}
