// Made-up servers, and made-up reply times from any place on Earth.
import { SERVERS } from "../src/data/servers.ts";
import { haversineKm } from "../src/geo.ts";
import { MS_PER_KM, type Times } from "../src/learn/routes.ts";
import { toPingResult } from "../src/locate/estimate.ts";
import { Chooser, STEPS } from "../src/probe/choose.ts";
import type { Anchor, LatLon, PingResult } from "../src/types.ts";

export const PLACES = {
  tokyo: { lat: 35.68, lon: 139.69 },
  nairobi: { lat: -1.29, lon: 36.82 },
  saoPaulo: { lat: -23.55, lon: -46.63 },
  helsinki: { lat: 60.17, lon: 24.94 },
  denver: { lat: 39.74, lon: -104.99 },
  sydney: { lat: -33.87, lon: 151.21 },
  mumbai: { lat: 19.08, lon: 72.88 },
  auckland: { lat: -36.85, lon: 174.76 },
  antananarivo: { lat: -18.88, lon: 47.51 },
  // Almost 900 km from the closest server.
  ulaanbaatar: { lat: 47.92, lon: 106.91 },
} satisfies Record<string, LatLon>;

export function makeServer(id: string, at: LatLon, more: Partial<Anchor> = {}): Anchor {
  return { id, ...at, city: id, country: "", url: `https://${id}.test/`, provider: id, uncertaintyKm: 0, ...more };
}

/** How long a server takes to answer: the player's own delay, and a route that wanders like real ones do. */
export function replyMs(from: LatLon, server: Anchor, { delayMs = 8, stretch = 1.3 } = {}): number {
  const km = haversineKm(from, server);
  const detour = 600 * (1 - Math.exp(-km / 1000));
  const busy = 1 + (server.id.length % 5) * 0.04;
  return delayMs + stretch * MS_PER_KM * (km + detour) * busy;
}

/** The servers a game would time for this player, if every guess on the way was right. */
export function serversFor(player: LatLon): Anchor[] {
  const chooser = new Chooser(SERVERS);
  const asked = [...chooser.world(), ...chooser.region(player)];
  for (const count of STEPS.near) asked.push(...chooser.near(player, count, asked));
  return asked;
}

export const timesFrom = (from: LatLon, servers: Anchor[], route?: Parameters<typeof replyMs>[2]): Times =>
  Object.fromEntries(servers.map((s) => [s.id, replyMs(from, s, route)]));

export const repliesFrom = (from: LatLon, servers: Anchor[], route?: Parameters<typeof replyMs>[2]): PingResult[] =>
  servers.map((s) => toPingResult(s, replyMs(from, s, route)));
