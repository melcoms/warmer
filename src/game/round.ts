// One round of the main game: what was measured, and what Warmer made of it.
import type { Times } from "../learn/routes.ts";
import type { City, Estimate, PingResult } from "../types.ts";

export interface Round {
  results: PingResult[];
  /** Fastest time per server id, ms. */
  times: Times;
  estimate: Estimate;
  /** The city Warmer names, and how far it is from the middle of the guess. */
  city: City;
  cityKm: number;
  /** The times match earlier games from that city. */
  matched: boolean;
  /** False once the player has moved on, so late answers don't turn up in the next game. */
  current: boolean;
}

/** Closer than this counts as the right city. */
export const SPOT_ON_KM = 5;
/** Being this close is as warm as it gets, and this far off is stone cold. */
const HOT_KM = 60;
const COLD_KM = 5000;

/** How warm a distance is: 0 at COLD_KM or more, 1 at HOT_KM or less. */
export const warmth = (km: number, hotKm = HOT_KM, coldKm = COLD_KM): number =>
  Math.min(1, Math.max(0, Math.log(coldKm / Math.max(hotKm, km)) / Math.log(coldKm / hotKm)));
