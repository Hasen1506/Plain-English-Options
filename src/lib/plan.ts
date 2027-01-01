// The exit plan: two prices the user picks BEFORE the trade, and one alert when either is reached.
// People tend to sell winners early and sit on losers, so there is no alert for anything in
// between, the loss side is on by default just like the win side, and each trade alerts only once.

import type { Position } from "./ticker.ts";

export const PLAN_KEY = "peo.plans";
/** Shares of the most the trade can make or lose; 0 = no alert on that side. */
export const PLAN_SHARES = [0.5, 0.75, 0] as const;

export interface Plan {
  net: string;
  sub: number;
  long: string;
  short: string;
  n: number;
  expiry: number; // ms
  paid: number; // premium and fees
  exitFee: number; // what selling again costs in fees, taken from the entry
  most: number; // most it can make
  up: number;
  down: number;
  at: number;
  hit: { side: "up" | "down"; pnl: number; seen: boolean } | null;
}

const isNum = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const ok = (p: Partial<Plan> | null): p is Plan =>
  !!p && typeof p.net === "string" && typeof p.long === "string" && typeof p.short === "string" && [p.sub, p.n, p.expiry, p.paid, p.exitFee, p.most, p.up, p.down, p.at].every(isNum);

export function readPlans(raw: string | null | undefined, now: number): Plan[] {
  try {
    const l: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(l) ? (l as Partial<Plan>[]).filter(ok).filter((p) => p.expiry > now).map((p) => ({ ...p, hit: p.hit ?? null })) : [];
  } catch {
    return [];
  }
}

export const samePlan = (a: Plan, b: Pick<Plan, "net" | "sub" | "long" | "short">) => a.net === b.net && a.sub === b.sub && a.long === b.long && a.short === b.short;

/** Buying more of the same trade: one plan for the whole position, with the newest choices. */
export function addPlan(list: Plan[], p: Plan): Plan[] {
  const old = list.find((x) => samePlan(x, p));
  const merged = old ? { ...p, n: old.n + p.n, paid: old.paid + p.paid, exitFee: old.exitFee + p.exitFee, most: old.most + p.most } : p;
  return [...list.filter((x) => x !== old), merged];
}

/** Still holding both halves? */
export function held(p: Plan, positions: Position[]): boolean {
  const amt = (n: string) => positions.find((x) => x.instrument === n)?.amount ?? 0;
  return amt(p.long) > 0 && amt(p.short) < 0;
}

/** Which side of the plan a profit or loss has reached. */
export function reached(p: Plan, pnl: number): "up" | "down" | null {
  if (p.down > 0 && pnl <= -p.down * p.paid) return "down";
  if (p.up > 0 && pnl >= p.up * p.most) return "up";
  return null;
}
