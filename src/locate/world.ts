// What is known before any server has answered: where land is, where people live, and what past games taught.
import { decodeBase64, DEG } from "../geo.ts";
import type { LandMask } from "../land.ts";
import type { Anchor, LatLon } from "../types.ts";
import { LAND_BONUS, LIGHT_BONUS, LOW_LATITUDES } from "./settings.ts";

/** Night lights, as an indexed image of the world. Row 0 is the north edge, and 255 is a city center. */
interface Lights {
  w: number;
  h: number;
  data: Uint8Array;
}
export interface LightsFile {
  w: number;
  h: number;
  /** Base64. A zero byte is followed by the length of a dark stretch. */
  data: string;
}

/** What past games say about the routes from one place. */
export interface Lesson {
  /** Extra distance each server seems to have, km. */
  km: Float64Array;
  /** How well that is known, 0 to 1. */
  trust: Float64Array;
}
/** Null where nothing has been learned nearby. */
export type Learner = (at: LatLon) => Lesson | null;

let land: LandMask | null = null;
let lights: Lights | null = null;
let makeLearner: ((servers: Anchor[]) => Learner) | null = null;

export function setLand(mask: LandMask): void {
  land = mask;
}

export function setLights({ w, h, data }: LightsFile): void {
  const packed = decodeBase64(data);
  const image = new Uint8Array(w * h);
  let at = 0;
  for (let i = 0; i < packed.length; i++) {
    if (packed[i] === 0) at += packed[++i];
    else image[at++] = packed[i];
  }
  lights = { w, h, data: image };
}

export function setLearner(make: ((servers: Anchor[]) => Learner) | null): void {
  makeLearner = make;
}

export const learnerFor = (servers: Anchor[]): Learner | null => makeLearner?.(servers) ?? null;

function lightAt({ lat, lon }: LatLon): number {
  if (!lights) return 0;
  const { w, h, data } = lights;
  const row = Math.min(h - 1, Math.max(0, Math.floor(((90 - lat) / 180) * h)));
  const column = ((Math.floor(((lon + 180) / 360) * w) % w) + w) % w;
  return data[row * w + column] / 255;
}

/** How likely a place is before any reply, in log units: people live on land, mostly where it's lit at night, and rarely near the poles. */
export function likelihoodBefore(at: LatLon): number {
  const low = LOW_LATITUDES * Math.log(Math.max(1e-6, Math.cos(at.lat * DEG)));
  return (land?.isLand(at.lat, at.lon) ? LAND_BONUS : 0) + LIGHT_BONUS * lightAt(at) + low;
}
