// What one finished game teaches: how much further than expected each server seems.
// Shared by the page and the Worker, so nothing in this folder uses browser or Worker features.
import { FIBER_KM_PER_MS, haversineKm, MAX_FIBER_KM_PER_MS } from "../geo.ts";
import { weightedMedian } from "../stats.ts";
import type { Anchor, LatLon } from "../types.ts";

/** Fastest time per server id, ms. */
export type Times = Record<string, number>;

export interface GameUpload {
  city: string;
  times: Times;
  /** How far the guess was from the city. */
  missKm: number;
  /** The device's own location gave the city, rather than the player typing it. */
  fromDevice: boolean;
}

/** One learned route: [city, server id, extra km, games it is based on, same internet provider as the visitor]. */
export type LearnedRoute = [city: string, server: string, extraKm: number, games: number, sameIsp: 0 | 1];

/** A player further than this from any city we know can't teach us about that city. */
export const MAX_CITY_KM = 150;

export const MIN_SERVERS = 8;
export const MS_PER_KM = 2 / FIBER_KM_PER_MS;

// These three match the estimator: its usual route stretch, and extra wandering on short routes.
export const STRETCH = 1.45;

export const NEAR_EXTRA = 0.2;
export const NEAR_KM = 3000;

/** True if some reply came back faster than light in fiber could manage from this city. */
export function isImpossible(from: LatLon, anchors: Anchor[], times: Times): boolean {
  return anchors.some((a) => {
    const km = haversineKm(from, a) - a.uncertaintyKm - MAX_CITY_KM;
    return km > (times[a.id] / 2) * MAX_FIBER_KM_PER_MS;
  });
}

/**
 * How much further than expected (km) each server seemed, for a player whose city is known.
 * The delay all replies share is taken out first: that belongs to the player, not to the routes.
 */
export function extraDistances(from: LatLon, anchors: Anchor[], times: Times): Map<string, number> {
  const rows = anchors.map((a) => {
    const km = haversineKm(from, a);
    const expectedMs = STRETCH * MS_PER_KM * (km + NEAR_EXTRA * Math.min(km, NEAR_KM));
    return { id: a.id, km, expectedMs, leftoverMs: times[a.id] - expectedMs, trial: a.trial };
  });
  const sharedDelay = Math.max(
    0,
    weightedMedian(rows.map((r) => ({ value: r.leftoverMs, weight: r.trial ? 0 : 1 / (2 + 0.2 * r.expectedMs) ** 2 }))),
  );
  return new Map(
    rows.map((r) => {
      const extra = (r.leftoverMs - sharedDelay) / (STRETCH * MS_PER_KM);
      // A route can't be shorter than a straight line, whatever the timing suggests.
      return [r.id, Math.max(-0.4 * r.km, Math.min(10_000, extra))];
    }),
  );
}
