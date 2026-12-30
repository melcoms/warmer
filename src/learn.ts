// The learning half: turns a finished game into route corrections, and past corrections into a
// better guess. Shared by the page and the Worker, so it uses no browser or Worker features.
import { findCity } from "./cities.ts";
import { FIBRE_KM_PER_MS, haversineKm, MAX_FIBRE_KM_PER_MS } from "./geo.ts";
import type { RouteLearner } from "./estimator.ts";
import type { Anchor, LatLon } from "./types.ts";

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

const MS_PER_KM = 2 / FIBRE_KM_PER_MS;
// These three match the estimator: its usual route stretch, and extra wandering on short routes.
const STRETCH = 1.45;
const NEAR_EXTRA = 0.2;
const NEAR_KM = 3000;

/** True if some reply came back faster than light in fibre could manage from this city. */
export function isImpossible(from: LatLon, anchors: Anchor[], times: Times): boolean {
  return anchors.some((a) => {
    const km = haversineKm(from, a) - a.uncertaintyKm - MAX_CITY_KM;
    return km > (times[a.id] / 2) * MAX_FIBRE_KM_PER_MS;
  });
}

function weightedMedian(items: { value: number; weight: number }[]): number {
  const sorted = [...items].sort((a, b) => a.value - b.value);
  const half = sorted.reduce((sum, i) => sum + i.weight, 0) / 2;
  let sum = 0;
  for (const i of sorted) if ((sum += i.weight) >= half) return i.value;
  return 0;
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

/** Games from another city count for less the further away it is. */
const BLEND_KM = 200;
const BLEND_MAX_KM = 500;
/** Games on other internet providers still help, but less. */
const OTHER_ISP_WEIGHT = 0.3;
/** With this many games, a learned route is trusted half as much as it ever will be. */
const HALF_TRUST_GAMES = 2;

export function createLearner(routes: LearnedRoute[]): RouteLearner {
  const cities = new Map<string, { at: LatLon; routes: LearnedRoute[] }>();
  for (const route of routes) {
    const at = findCity(route[0]);
    if (!at) continue;
    const entry = cities.get(route[0]);
    if (entry) entry.routes.push(route);
    else cities.set(route[0], { at, routes: [route] });
  }
  return (from, anchors) => {
    const sums = new Map<string, { weighted: number; weight: number }>();
    for (const { at, routes } of cities.values()) {
      const km = haversineKm(from, at);
      if (km > BLEND_MAX_KM) continue;
      const closeness = Math.exp(-((km / BLEND_KM) ** 2));
      for (const [, server, extraKm, games, sameIsp] of routes) {
        const weight = games * closeness * (sameIsp ? 1 : OTHER_ISP_WEIGHT);
        const sum = sums.get(server) ?? { weighted: 0, weight: 0 };
        sum.weighted += weight * extraKm;
        sum.weight += weight;
        sums.set(server, sum);
      }
    }
    return Float64Array.from(anchors, (a) => {
      const sum = sums.get(a.id);
      return sum ? sum.weighted / (sum.weight + HALF_TRUST_GAMES) : 0;
    });
  };
}
