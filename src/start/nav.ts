// The phone's Back button and a page refresh. Each question is one step in the browser's
// history, and the answers so far travel with it. Nothing leaves the browser.

export interface Spot<T> {
  peo: number; // how many steps back this app can go
  at: T;
}

export function createNav<T>(restore: (at: T) => void) {
  const spot = () => {
    const s = history.state as Spot<T> | null;
    return s && typeof s.peo === "number" ? s : null;
  };
  let mine = false; // ignore entries until the app has started
  addEventListener("popstate", () => {
    const s = spot();
    if (mine && s) restore(s.at);
  });
  return {
    /** Where a refreshed page was. */
    saved: (): T | null => spot()?.at ?? null,
    /** A new step, or the same step with other answers. */
    go(at: T, step: boolean) {
      const n = spot()?.peo ?? 0;
      try {
        if (step && mine) history.pushState({ peo: n + 1, at } satisfies Spot<T>, "");
        else history.replaceState({ peo: n, at } satisfies Spot<T>, "");
      } catch {
        /* too many changes in a short time: Back skips this one */
      }
      mine = true;
    },
    /** One step back, if there is one. */
    back(): boolean {
      if (!spot()?.peo) return false;
      history.back();
      return true;
    },
  };
}
