// The globe behind the page, kept in step with the panel in front of it.
import { Globe } from "../globe/index.ts";
import { $, PHONE } from "./dom.ts";

export const globe = new Globe($<HTMLCanvasElement>("globe"));

/** Colours the page and the globe, from 0 (cold) to 1 (hot). */
export function setHeat(heat: number): void {
  document.documentElement.style.setProperty("--heat", heat.toFixed(3));
  globe.setHeat(heat);
}

/** Clears the globe for a new game. */
export function clearScene(): void {
  globe.reset();
  setHeat(0);
}

/** Keeps the globe in the middle of whatever the panel leaves free. */
export function centreGlobe(): void {
  // While a phone's search fills the screen, the globe can't be seen anyway.
  if (document.body.classList.contains("searching")) return;
  const { top, right } = $("panel").getBoundingClientRect();
  if (PHONE.matches) globe.camera.cover(0, innerHeight - top);
  else globe.camera.cover(right, 0);
}
new ResizeObserver(centreGlobe).observe($("panel"));
addEventListener("resize", centreGlobe);
centreGlobe();
