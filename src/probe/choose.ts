// Chooses which servers to time, so that a game asks as little of other people's servers as it can.
//
// A few big ones around the world show roughly where the player is. After that only servers in that
// region are asked, and then the closest: a far server can only repeat what's already known.
import { haversineKm } from "../geo.ts";
import type { Anchor, LatLon } from "../types.ts";

/** Large companies whose servers won't notice being asked by every player. */
const BIG = new Set(["aws", "azure", "oracle", "vultr", "linode", "digitalocean", "ovh", "scaleway", "hetzner", "exoscale"]);
const REGION_KM = 4500;
/** Servers this close together are in the same place. */
export const SAME_PLACE_KM = 60;
const PER_PLACE = 2;
/** A server whose own place is vague has to be this much closer, per km of doubt, to be worth asking. */
const VAGUE = 0.3;

/** How many servers each step asks. */
export const STEPS = { world: 18, region: 14, near: [24, 14], trial: 12 };
export const PLANNED = STEPS.world + STEPS.region + STEPS.near.reduce((a, b) => a + b) + STEPS.trial;

/** Spreads the choice out: starts anywhere, then keeps adding the server furthest from all those chosen. Stops early once every place has one. */
function spreadOut(servers: Anchor[], count: number): Anchor[] {
  const big = servers.filter((s) => BIG.has(s.provider));
  const from = big.length >= count ? big : servers;
  if (from.length <= count) return from;
  const chosen = [from[Math.floor(Math.random() * from.length)]];
  const gaps = new Map(from.map((s) => [s, Infinity]));
  while (chosen.length < count) {
    const latest = chosen[chosen.length - 1];
    let next: Anchor | undefined;
    let widest = -Infinity;
    for (const [server, gap] of gaps) {
      const now = Math.min(gap, haversineKm(server, latest));
      gaps.set(server, now);
      const worth = now - VAGUE * server.uncertaintyKm;
      if (now > 0 && worth > widest) {
        widest = worth;
        next = server;
      }
    }
    if (!next) break;
    gaps.delete(next);
    chosen.push(next);
  }
  return chosen;
}

/** The closest servers, at most PER_PLACE in one place, counting those in `asked`. A second one there should be another provider's. */
function closest(servers: Anchor[], at: LatLon, count: number, asked: Anchor[] = []): Anchor[] {
  const worth = (s: Anchor) => haversineKm(s, at) + VAGUE * s.uncertaintyKm;
  const nearestFirst = servers.map((s) => ({ s, worth: worth(s) })).sort((a, b) => a.worth - b.worth);
  const chosen: Anchor[] = [];
  for (const sameProvider of [false, true]) {
    for (const { s } of nearestFirst) {
      if (chosen.length >= count) return chosen;
      if (chosen.includes(s)) continue;
      const there = [...asked, ...chosen].filter((o) => haversineKm(o, s) < SAME_PLACE_KM);
      if (there.length >= PER_PLACE) continue;
      if (!sameProvider && there.some((o) => o.provider === s.provider)) continue;
      chosen.push(s);
    }
  }
  return chosen;
}

/** Deals out servers step by step. Each is only dealt once. */
export class Chooser {
  private left: Anchor[];
  private trials: Anchor[];

  constructor(servers: Anchor[]) {
    this.left = servers.filter((s) => !s.trial);
    this.trials = servers.filter((s) => s.trial);
  }

  private deal(servers: Anchor[]): Anchor[] {
    const dealt = new Set(servers);
    this.left = this.left.filter((s) => !dealt.has(s));
    return servers;
  }

  world(): Anchor[] {
    return this.deal(spreadOut(this.left, STEPS.world));
  }
  region(guess: LatLon): Anchor[] {
    return this.deal(spreadOut(this.left.filter((s) => haversineKm(s, guess) < REGION_KM), STEPS.region));
  }
  /** `answered` are the servers that have already replied. */
  near(guess: LatLon, count: number, answered: Anchor[]): Anchor[] {
    return this.deal(closest(this.left, guess, count, answered));
  }
  trial(guess: LatLon): Anchor[] {
    return closest(this.trials, guess, STEPS.trial);
  }
}
