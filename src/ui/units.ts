// Distances in the unit the player chose, and the switch for choosing it.
import { $ } from "./dom.ts";

type Unit = "mi" | "km";
const UNIT_KEY = "unit";
const KM_PER_MILE = 1.609344;

/** Miles unless the player picked kilometres here before. */
let unit: Unit = "mi";
try {
  if (localStorage.getItem(UNIT_KEY) === "km") unit = "km";
} catch {
  // Storage can be blocked. Miles it is.
}

export const unitName = () => (unit === "mi" ? "miles" : "km");

/** Called when the unit changes, to write distances already on the page again. */
const writers: (() => void)[] = [];
export function onUnitChange(write: () => void): void {
  writers.push(write);
}

function setUnit(next: Unit): void {
  unit = next;
  try {
    localStorage.setItem(UNIT_KEY, next);
  } catch {
    // It still changes for this visit.
  }
}

/** Rounded to 10 when small and to 50 from 100 up. */
export function rounded(km: number): number {
  const d = unit === "mi" ? km / KM_PER_MILE : km;
  return d < 100 ? Math.max(10, Math.round(d / 10) * 10) : Math.round(d / 50) * 50;
}

export const roughly = (km: number): string => `${rounded(km).toLocaleString("en")} ${unitName()}`;

/** Shows the chosen unit on the switch, and in text that carries both versions of a distance. */
function writeUnit(): void {
  for (const button of document.querySelectorAll<HTMLElement>("[data-unit]")) {
    button.setAttribute("aria-pressed", String(button.dataset.unit === unit));
  }
  for (const el of document.querySelectorAll<HTMLElement>("[data-mi]")) el.textContent = el.dataset[unit]!;
}

$("units").addEventListener("click", (event) => {
  const picked = (event.target as HTMLElement).dataset.unit as Unit | undefined;
  if (!picked || picked === unit) return;
  setUnit(picked);
  writeUnit();
  for (const write of writers) write();
});
writeUnit();
