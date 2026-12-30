// What a spot gains for being somewhere people actually are: on land, and built up.
import { decodeBase64 } from "../geo.ts";
import type { LandMask } from "../land.ts";
import { COARSE_N, COARSE_STEP, coarseLatLon } from "./grid.ts";
import { tuning } from "./model.ts";

export let land: LandMask | null = null;

/** The prior on the coarse grid: what a cell gains for being land and for being built-up. */
let coarsePrior: Float32Array | null = null;

/** Hands the estimator the land map once it has loaded. Without it everything still works. */
export function setLand(l: LandMask | null): void {
  land = l;
  coarsePrior = null;
}

/** How built-up each cell of the world is, 0 to 255, from night lights. Row 0 is the north edge. */
export interface PeopleGrid {
  w: number;
  h: number;
  data: Uint8Array;
}

export let people: PeopleGrid | null = null;

/** Hands the estimator the map of where people live. Without it everything still works. */
export function setPeople(p: PeopleGrid | null): void {
  people = p;
  coarsePrior = null;
}

/** Decodes the people.json data file (supports raw bytes or `rle0` zero-run compression). */
export function decodePeople(file: { w: number; h: number; encoding?: string; data: string }): PeopleGrid {
  if (!Number.isInteger(file.w) || file.w <= 0 || !Number.isInteger(file.h) || file.h <= 0 || typeof file.data !== 'string') {
    throw new Error('people.json has invalid dimensions or data');
  }
  const expected = file.w * file.h;
  const raw = decodeBase64(file.data);
  if (file.encoding === 'rle0') {
    const data = new Uint8Array(expected);
    let out = 0;
    for (let i = 0; i < raw.length && out < data.length; i++) {
      const b = raw[i];
      if (b === 0) {
        const count = raw[++i] ?? 0;
        out += count;
      } else {
        data[out++] = b;
      }
    }
    if (out < expected) throw new Error(`people.json rle0 truncated (${out} < ${expected})`);
    return { w: file.w, h: file.h, data };
  }
  if (raw.length < expected) throw new Error(`people.json raw data truncated (${raw.length} < ${expected})`);
  return { w: file.w, h: file.h, data: raw };
}

export function ensureCoarsePrior(): Float32Array | null {
  if (!land && !people) return null;
  if (coarsePrior) return coarsePrior;
  // a coarse cell is worth the best spot inside it, so a cell holding one town is not passed over
  coarsePrior = new Float32Array(COARSE_N);
  for (let k = 0; k < COARSE_N; k++) {
    const ll = coarseLatLon(k);
    let best = 0;
    for (let a = -1.5; a <= 1.5; a++) {
      for (let b = -1.5; b <= 1.5; b++) {
        best = Math.max(best, prior(ll.lat + (a * COARSE_STEP) / 4, ll.lon + (b * COARSE_STEP) / 4));
      }
    }
    coarsePrior[k] = best;
  }
  return coarsePrior;
}

/** Precomputes the coarse land/population prior grid ahead of the first estimate. */
export function warmPrior(): void {
  ensureCoarsePrior();
}

/** 0 for dark, 1 for a city centre. Blended between cell centres so there are no steps to snap to. */
function builtUp(lat: number, lon: number): number {
  if (!people) return 0;
  const { w, h, data } = people;
  const fy = Math.min(h - 1, Math.max(0, ((90 - lat) / 180) * h - 0.5));
  const fx = (((((lon + 180) % 360) + 360) % 360) / 360) * w - 0.5;
  const y0 = Math.floor(fy);
  const y1 = Math.min(h - 1, y0 + 1);
  const x0 = Math.floor(fx);
  const ty = fy - y0;
  const tx = fx - x0;
  const xa = (x0 + w) % w;
  const xb = (x0 + 1 + w) % w;
  const top = data[y0 * w + xa] * (1 - tx) + data[y0 * w + xb] * tx;
  const bottom = data[y1 * w + xa] * (1 - tx) + data[y1 * w + xb] * tx;
  return (top * (1 - ty) + bottom * ty) / 255;
}

/** What a spot gains, in log-likelihood units, for being somewhere people actually are. */
export function prior(lat: number, lon: number): number {
  let p = 0;
  if (land && tuning.landBonus > 0 && land.isLand(lat, lon)) p += tuning.landBonus;
  if (people && tuning.peopleBonus > 0) p += tuning.peopleBonus * builtUp(lat, lon);
  return p;
}
