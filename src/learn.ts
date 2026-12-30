// The learning half: turns a finished game into route corrections, and past corrections into a
// better guess. Shared by the page and the Worker, so it uses no browser or Worker features.
import { findCity } from "./cities.ts";
import { FIBRE_KM_PER_MS, haversineKm, MAX_FIBRE_KM_PER_MS } from "./geo.ts";
import type { RouteLearner } from "./estimator.ts";
import type { Anchor, City, LatLon } from "./types.ts";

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

/** A learned city needs this many servers in common with the game before it can be compared. */
const MATCH_SERVERS = 25;
/** The times must fit a learned city at least this well, ms... */
const MATCH_MS = 5;
/** ...and this much better than they fit the guess. Homes seen before score up to 0.25, other places 0.5 and up. */
const MATCH_RATIO = 0.35;

/** How badly the times fit a place, ms, once the delay all replies share is taken out. */
function misfit(at: LatLon, anchors: Anchor[], times: Times, extraKm: (id: string) => number): number {
  const rows = anchors.map((a) => {
    const km = haversineKm(at, a);
    const expectedMs = STRETCH * MS_PER_KM * (km + NEAR_EXTRA * Math.min(km, NEAR_KM));
    return { value: times[a.id] - expectedMs - STRETCH * MS_PER_KM * extraKm(a.id), weight: 1 / (4 + 0.05 * expectedMs) };
  });
  const sharedDelay = Math.max(0, weightedMedian(rows));
  return weightedMedian(rows.map((r) => ({ value: Math.abs(r.value - sharedDelay), weight: r.weight })));
}

/**
 * Asks "what if this is a city we already know?" for each city learned on the player's own provider.
 * Returns the best one if the times clearly fit it better than they fit the guess, otherwise nothing.
 */
export function matchCity(routes: LearnedRoute[], guess: LatLon, anchors: Anchor[], times: Times): City | undefined {
  const known = new Map<string, Map<string, number>>();
  for (const [city, server, extraKm, , sameIsp] of routes) {
    if (!sameIsp) continue;
    let servers = known.get(city);
    if (!servers) known.set(city, (servers = new Map()));
    servers.set(server, extraKm);
  }
  let best: { city: City; ms: number } | undefined;
  for (const [key, extra] of known) {
    const city = findCity(key);
    const shared = anchors.filter((a) => !a.trial && extra.has(a.id));
    if (!city || shared.length < MATCH_SERVERS) continue;
    const ms = misfit(city, shared, times, (id) => extra.get(id)!);
    if (ms <= MATCH_MS && ms <= MATCH_RATIO * misfit(guess, shared, times, () => 0) && !(best && best.ms <= ms)) best = { city, ms };
  }
  return best?.city;
}

/** A route has to look this much longer than usual before it's worth telling the player about, km. */
const STRANGE_KM = 1500;

/** The server whose route seems to wander furthest, and how far away its reply time makes it look. */
export function strangestRoute(from: LatLon, anchors: Anchor[], times: Times): { anchor: Anchor; km: number; seemsKm: number } | undefined {
  const extra = extraDistances(from, anchors, times);
  let strangest: { anchor: Anchor; km: number; seemsKm: number } | undefined;
  let most = STRANGE_KM;
  for (const anchor of anchors) {
    const more = extra.get(anchor.id)!;
    if (anchor.trial || more < most) continue;
    most = more;
    const km = haversineKm(from, anchor);
    strangest = { anchor, km, seemsKm: km + more };
  }
  return strangest;
}
