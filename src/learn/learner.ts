// Turns past corrections into a better guess.
import { findCity } from "../data/cities.ts";
import { haversineKm } from "../geo.ts";
import type { RouteLearner } from "../locate/calibrate.ts";
import type { LatLon } from "../types.ts";
import type { LearnedRoute } from "./routes.ts";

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
