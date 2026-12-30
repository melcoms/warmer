// A map of how likely the player is to be in each part of the world: coarse everywhere, and split into
// finer and finer squares where they probably are.
import { DEG } from "../geo.ts";
import type { LatLon, PingResult } from "../types.ts";
import { Fitter, kmAcross } from "./fit.ts";
import { QUICK_STRETCHES } from "./settings.ts";
import { likelihoodBefore } from "./world.ts";

/** Size of the first squares, degrees. */
const START_DEG = 3;
/** The best of them get a full look. The rest only a quick one. */
const FULL_LOOK = 260;
const FULL_LOOK_WITHIN = 14;
/** Each round splits at most this many squares, and only those within reach of the best, in log units. */
const SPLITS = 90;
const SPLIT_WITHIN = 9;

export interface Square extends LatLon {
  /** Half its height, degrees. */
  half: number;
  /** How well it explains the replies, in log units. */
  score: number;
  /** Log of the chance that the player is somewhere in it, up to a constant. */
  chance: number;
  delayMs: number;
}

/** Square degrees. The same at every latitude, because squares get wider in longitude toward the poles. */
export const areaOf = ({ half }: Pick<Square, "half">): number => (2 * half) ** 2;
export const WORLD_AREA = 4 * Math.PI * (180 / Math.PI) ** 2;

/** Squares of about equal size covering the globe, so fewer of them toward the poles. */
const WORLD: LatLon[] = [];
for (let lat = -90 + START_DEG / 2; lat < 90; lat += START_DEG) {
  const around = Math.max(1, Math.round((360 / START_DEG) * Math.cos(lat * DEG)));
  for (let i = 0; i < around; i++) WORLD.push({ lat, lon: -180 + ((i + 0.5) * 360) / around });
}

function look(fitter: Fitter, at: LatLon, half: number, stretches?: number[]): Square[] {
  const { score, delayMs } = fitter.at(at, kmAcross(half), stretches);
  if (score === -Infinity) return [];
  return [{ ...at, half, score, delayMs, chance: score + likelihoodBefore(at) + Math.log(areaOf({ half })) }];
}

function split(fitter: Fitter, { lat, lon, half }: Square): Square[] {
  const h = half / 2;
  const w = h / Math.max(0.05, Math.cos(lat * DEG));
  const corners = [-1, 1].flatMap((up) => [-1, 1].map((right) => ({ lat: Math.max(-89.9, Math.min(89.9, lat + up * h)), lon: lon + right * w })));
  return corners.flatMap((at) => look(fitter, at, h));
}

/** Every square the player could be in. Empty if no place on Earth fits. `rounds` is how often to split. */
export function chart(replies: PingResult[], rounds: number): Square[] {
  const fitter = new Fitter(replies);
  const first = WORLD.flatMap((at) => look(fitter, at, START_DEG / 2, QUICK_STRETCHES)).sort((a, b) => b.score - a.score);
  let squares = first.flatMap((s, i) => (i < FULL_LOOK && s.score > first[0].score - FULL_LOOK_WITHIN ? look(fitter, s, s.half) : [s]));
  for (let round = 0; round < rounds; round++) {
    squares.sort((a, b) => b.chance - a.chance);
    const best = squares[0]?.chance;
    const next = squares.flatMap((s, i) => (i < SPLITS && s.chance > best - SPLIT_WITHIN ? split(fitter, s) : [s]));
    if (next.length === 0) break;
    squares = next;
  }
  return squares;
}
