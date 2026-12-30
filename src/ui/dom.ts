// Small helpers for the page.
export const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

/** Phones get a sheet at the bottom instead of a side panel. Same width as in style.css. */
export const PHONE = matchMedia("(max-width: 760px)");
/** What pointing at the globe is called on this device. */
export const PRESS = matchMedia("(pointer: coarse)").matches ? "tap" : "click";

/** Writes large text, which shrinks to fit its longest word. `extraLetters` leaves room for what follows it. */
export function setBig(el: HTMLElement, text: string, extraLetters = 0): void {
  el.textContent = text;
  const longest = Math.max(...text.split(/[\s-]+/).map((word) => word.length));
  el.closest<HTMLElement>(".big")!.style.setProperty("--letters", String(Math.max(6, longest + extraLetters)));
}
