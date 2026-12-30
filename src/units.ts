// Distances in the unit the player chose.
export type Unit = "mi" | "km";
const UNIT_KEY = "unit";
const KM_PER_MILE = 1.609344;

/** Miles unless the player picked kilometres here before. */
let unit: Unit = "mi";
try {
  if (localStorage.getItem(UNIT_KEY) === "km") unit = "km";
} catch {
  // Storage can be blocked. Miles it is.
}

export const currentUnit = () => unit;
export const unitName = () => (unit === "mi" ? "miles" : "km");

export function setUnit(next: Unit): void {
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
