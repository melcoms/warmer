// Turns past corrections into what each place would have taught us.
import { findCity } from "../data/cities.ts";
import { haversineKm } from "../geo.ts";
import type { Learner } from "../locate/world.ts";
import type { Anchor, LatLon } from "../types.ts";
import type { LearnedRoute } from "./routes.ts";

/** Games from another city count for less the further away it is, and for nothing beyond MAX_KM. */
const REACH_KM = 150;
const MAX_KM = 450;
/** Games on other internet providers still help, but less. */
const OTHER_ISP_WEIGHT = 0.3;
/** With this many games, a learned route is trusted half as much as it ever will be. */
const HALF_TRUST_GAMES = 1.5;

/** Everything learned about one city: for each server, extra km times games, and games. */
interface Known {
  at: LatLon;
  routes: Map<string, { km: number; games: number }>;
}

export function createLearner(routes: LearnedRoute[]): (servers: Anchor[]) => Learner {
  const cities = new Map<string, Known>();
  for (const [key, server, extraKm, games, sameIsp] of routes) {
    const at = findCity(key);
    if (!at) continue;
    let known = cities.get(key);
    if (!known) cities.set(key, (known = { at, routes: new Map() }));
    const weight = games * (sameIsp ? 1 : OTHER_ISP_WEIGHT);
    const sum = known.routes.get(server) ?? { km: 0, games: 0 };
    known.routes.set(server, { km: sum.km + weight * extraKm, games: sum.games + weight });
  }

  return (servers) => {
    const list = [...cities.values()].map(({ at, routes }) => ({ at, routes: servers.map((s) => routes.get(s.id)) }));
    return (place) => {
      const near = list.map((c) => ({ ...c, away: haversineKm(place, c.at) })).filter((c) => c.away < MAX_KM);
      if (near.length === 0) return null;
      const km = new Float64Array(servers.length);
      const trust = new Float64Array(servers.length);
      for (let i = 0; i < servers.length; i++) {
        let sum = 0;
        let games = 0;
        for (const { away, routes } of near) {
          const route = routes[i];
          if (!route) continue;
          const closeness = Math.exp(-((away / REACH_KM) ** 2));
          sum += closeness * route.km;
          games += closeness * route.games;
        }
        km[i] = sum / (games + HALF_TRUST_GAMES);
        trust[i] = games / (games + HALF_TRUST_GAMES);
      }
      return { km, trust };
    };
  };
}
