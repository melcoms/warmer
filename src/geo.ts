import type { LatLon } from "./types.ts";

export const EARTH_RADIUS_KM = 6371;
/** Furthest two points on Earth can be apart. */
export const MAX_SURFACE_KM = Math.PI * EARTH_RADIUS_KM;
/** Typical speed of light in fiber, km per ms. */
export const FIBER_KM_PER_MS = 200;
/** Upper limit for fiber with a small safety margin, used to rule places out. */
export const MAX_FIBER_KM_PER_MS = 205.2;
export const DEG = Math.PI / 180;

export type Vec = [x: number, y: number, z: number];

export const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function haversineKm(a: LatLon, b: LatLon): number {
  const s =
    Math.sin(((b.lat - a.lat) * DEG) / 2) ** 2 +
    Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(((b.lon - a.lon) * DEG) / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(s)));
}

export function toVec(p: LatLon): Vec {
  const c = Math.cos(p.lat * DEG);
  return [c * Math.cos(p.lon * DEG), c * Math.sin(p.lon * DEG), Math.sin(p.lat * DEG)];
}

export function toLatLon([x, y, z]: Vec): LatLon {
  return { lat: Math.asin(Math.max(-1, Math.min(1, z))) / DEG, lon: Math.atan2(y, x) / DEG };
}

export function decodeBase64(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}
