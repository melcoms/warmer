// Recognizes a city from earlier games on the same internet provider.
import { findCity } from "../data/cities.ts";
import { haversineKm } from "../geo.ts";
import { weightedMedian } from "../stats.ts";
import type { Anchor, City, LatLon } from "../types.ts";
import { type LearnedRoute, MS_PER_KM, NEAR_EXTRA, NEAR_KM, STRETCH, type Times } from "./routes.ts";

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
