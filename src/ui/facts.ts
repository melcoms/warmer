// The numbers behind a guess, shown while servers answer and next to the answer.
import type { Estimate, LatLon } from "../types.ts";
import { $ } from "./dom.ts";
import { roughly } from "./units.ts";

const angle = (degrees: number, positive: string, negative: string) => `${Math.abs(degrees).toFixed(2)}° ${degrees >= 0 ? positive : negative}`;

/** For example "36.15° N, 95.99° W". */
const coordinates = ({ lat, lon }: LatLon): string => `${angle(lat, "N", "S")}, ${angle(lon, "E", "W")}`;

/** The most that the closest server allows, and which one that is. */
function closestCall({ replies }: Estimate): string {
  const { anchor, rttMs, maxKm } = replies.reduce((a, b) => (b.maxKm < a.maxKm ? b : a));
  return `${anchor.city} in ${Math.round(rttMs)} ms, so within ${roughly(maxKm)}`;
}

/** Rounded down, so that it never says 100% while there's still somewhere left. */
const share = (part: number): string => `${part > 0.99 ? Math.floor(part * 1000) / 10 : Math.floor(part * 100)}%`;

/** `near` is what to call the best guess so far. Without it, only the numbers are shown. */
export function writeFacts(estimate: Estimate, near?: string): void {
  const facts: [name: string, value: string][] = [
    ["Coordinates", coordinates(estimate.center)],
    ["Local delay", `${Math.round(estimate.delayMs)} ms`],
    ["Closest call", closestCall(estimate)],
    ["Ruled out", `${share(estimate.ruledOut)} of the world`],
  ];
  if (near) facts.unshift(["Best guess", `Near ${near}, give or take ${roughly(estimate.radiusKm)}`]);
  $("facts").replaceChildren(
    ...facts.map(([name, value]) => {
      const row = document.createElement("div");
      const term = document.createElement("dt");
      const detail = document.createElement("dd");
      term.textContent = name;
      detail.textContent = value;
      row.append(term, detail);
      return row;
    }),
  );
}
