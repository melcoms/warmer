// Works out where a player is from how long servers take to answer.
//
// Every place on Earth gets a probability from how well it explains the replies, what past games
// taught about routes from there, and whether people live there. The guess is the place with the
// smallest average miss, and the circle around it holds about two thirds of the probability.
import { dot, EARTH_RADIUS_KM, haversineKm, MAX_FIBER_KM_PER_MS, MAX_SURFACE_KM, toLatLon, toVec, type Vec } from "../geo.ts";
import type { Anchor, Estimate, LatLon, PingResult } from "../types.ts";
import { areaOf, chart, WORLD_AREA, type Square } from "./chart.ts";

/** Splits for the final guess, and for the quick ones while servers are still answering. */
const ROUNDS = 6;
const QUICK_ROUNDS = 2;
const IN_CIRCLE = 0.68;
const CENTER_STEPS = 12;
/** Closer than this, places all count the same toward the middle, km. */
const CENTER_BLUR_KM = 15;

/** A server's fastest reply, with how far away the player can be at most. */
export function toPingResult(anchor: Anchor, rttMs: number, tao?: boolean, coarseMs?: number): PingResult {
  const maxKm = Math.min(MAX_SURFACE_KM, (rttMs / 2) * MAX_FIBER_KM_PER_MS + anchor.uncertaintyKm);
  return { anchor, rttMs, maxKm, tao, coarseMs };
}

/** The place with the smallest average miss: average again and again, with far places pulling less each time. */
function centerOf(places: { v: Vec; share: number }[]): LatLon {
  let center = places.reduce((a, b) => (b.share > a.share ? b : a)).v;
  for (let step = 0; step < CENTER_STEPS; step++) {
    const sum: Vec = [0, 0, 0];
    for (const { v, share } of places) {
      const km = EARTH_RADIUS_KM * Math.acos(Math.max(-1, Math.min(1, dot(center, v))));
      const pull = share / Math.max(CENTER_BLUR_KM, km);
      for (let axis = 0; axis < 3; axis++) sum[axis] += pull * v[axis];
    }
    const length = Math.hypot(...sum) || 1;
    center = [sum[0] / length, sum[1] / length, sum[2] / length];
  }
  return toLatLon(center);
}

/** How likely each spot is, for coloring the globe: 1 at the best fit, and -1 where the player can't be. */
function heatOf(squares: Square[]): Float32Array {
  const heat = new Float32Array(180 * 360).fill(-1);
  const best = squares.reduce((most, s) => Math.max(most, s.score), -Infinity);
  for (const { lat, lon, half, score } of squares) {
    const value = Math.exp(score - best);
    const wide = half / Math.max(0.05, Math.cos((lat * Math.PI) / 180));
    for (let row = Math.floor(90 - lat - half); row <= Math.floor(90 - lat + half - 1e-9); row++) {
      if (row < 0 || row > 179) continue;
      for (let column = Math.floor(lon - wide + 180); column <= Math.floor(lon + wide + 180 - 1e-9); column++) {
        const i = row * 360 + ((column % 360) + 360) % 360;
        if (value > heat[i]) heat[i] = value;
      }
    }
  }
  return heat;
}

/**
 * Leaves out replies that can't be true together with the rest: something near the player answered for
 * the server, so it looks impossibly close. The quickest for its distance goes first.
 */
function withoutImpostors(replies: PingResult[], rounds: number): { replies: PingResult[]; squares: Square[] } {
  const squares = chart(replies, rounds);
  if (squares.length > 0 || replies.length < 2) return { replies, squares };
  const clashes = (r: PingResult) => replies.filter((o) => haversineKm(r.anchor, o.anchor) > r.maxKm + o.maxKm).length;
  const worst = replies.reduce((a, b) => {
    const [x, y] = [clashes(a), clashes(b)];
    return y > x || (y === x && b.maxKm < a.maxKm) ? b : a;
  });
  return withoutImpostors(replies.filter((r) => r !== worst), rounds);
}

/** Needs at least one reply. `quick` is for the guesses shown while servers are still answering. */
export function estimate(all: PingResult[], quick = false): Estimate {
  const { replies, squares } = withoutImpostors(all, quick ? QUICK_ROUNDS : ROUNDS);
  const top = squares.reduce((a, b) => (b.chance > a.chance ? b : a));
  const places = squares.map((s) => ({ s, v: toVec(s), share: Math.exp(s.chance - top.chance) })).filter((p) => p.share > 1e-6);
  const center = centerOf(places);

  const total = places.reduce((sum, p) => sum + p.share, 0);
  let inside = 0;
  let radiusKm = 0;
  for (const { km, share } of places.map((p) => ({ km: haversineKm(center, p.s), share: p.share })).sort((a, b) => a.km - b.km)) {
    inside += share;
    radiusKm = km;
    if (inside >= IN_CIRCLE * total) break;
  }
  const heat = heatOf(squares);
  return {
    center,
    radiusKm,
    delayMs: top.delayMs,
    ruledOut: Math.max(0, 1 - squares.reduce((sum, s) => sum + areaOf(s), 0) / WORLD_AREA),
    replies,
    heatAt: ({ lat, lon }) => heat[Math.min(179, Math.max(0, Math.floor(90 - lat))) * 360 + ((Math.floor(lon + 180) % 360) + 360) % 360],
  };
}
