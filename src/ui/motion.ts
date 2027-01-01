// Small motion helpers: popover spring-in / fade-out, slider fill. Everything is skipped when the user prefers reduced motion.

const reducedMotion = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Spring the popover in (scale + fade), growing from the pill that opened it. */
export function popIn(pop: HTMLElement, originX: number): void {
  pop.style.setProperty("--ox", Math.max(16, originX) + "px");
  pop.classList.remove("is-in");
  if (reducedMotion()) return;
  void pop.offsetWidth; // restart the animation
  pop.classList.add("is-in");
}

/** Fade a copy of the popover out while the real one is already hidden (ids stripped, inert). */
export function popOut(pop: HTMLElement): void {
  if (pop.hidden || reducedMotion() || !pop.parentElement) return;
  const ghost = pop.cloneNode(true) as HTMLElement;
  ghost.removeAttribute("id");
  ghost.removeAttribute("role");
  ghost.querySelectorAll("[id]").forEach((e) => e.removeAttribute("id"));
  ghost.setAttribute("aria-hidden", "true");
  ghost.setAttribute("inert", "");
  ghost.classList.remove("is-in");
  ghost.classList.add("is-out");
  pop.parentElement.insertBefore(ghost, pop);
  setTimeout(() => ghost.remove(), 160);
}

/** Paint a range input's filled part (CSS var --p) to match its value. */
export function fillRange(rg: HTMLInputElement): void {
  const min = +rg.min || 0, max = +rg.max || 100;
  const p = max > min ? ((+rg.value - min) / (max - min)) * 100 : 0;
  const c = Math.min(100, Math.max(0, p));
  for (const el of [rg, rg.parentElement]) {
    el?.style.setProperty("--p", c.toFixed(2) + "%");
    el?.style.setProperty("--pn", (c / 100).toFixed(4));
  }
}
