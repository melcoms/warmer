// A coarse grid over the whole globe, and the arithmetic for moving around on it.
import { DEG, EARTH_RADIUS_KM } from "../geo.ts";
import type { LatLon } from "../types.ts";

/** Wraps latitudes that step past ±90° back onto the opposite hemisphere. */
export function wrapLatLon(lat: number, lon: number): LatLon {
  if (lat > 90) return { lat: 180 - lat, lon: wrapLon(lon + 180) };
  if (lat < -90) return { lat: -180 - lat, lon: wrapLon(lon + 180) };
  return { lat, lon: wrapLon(lon) };
}

// Coarse global grid, built once. Two buffers prevent recursive Pruner 2 calls from aliasing outer state.
export const COARSE_STEP = 2;

const COARSE_ROWS = 180 / COARSE_STEP;
const COARSE_COLS = 360 / COARSE_STEP;
export const COARSE_N = COARSE_ROWS * COARSE_COLS;
export const KM_PER_DEG = EARTH_RADIUS_KM * DEG;
let coarse: { x: Float64Array; y: Float64Array; z: Float64Array; area: Float64Array } | null = null;

export function coarseGrid() {
  if (coarse) return coarse;
  const x = new Float64Array(COARSE_N);
  const y = new Float64Array(COARSE_N);
  const z = new Float64Array(COARSE_N);
  const area = new Float64Array(COARSE_N);
  for (let r = 0; r < COARSE_ROWS; r++) {
    const lat = -90 + COARSE_STEP * (r + 0.5);
    const cl = Math.cos(lat * DEG);
    const sl = Math.sin(lat * DEG);
    const cellArea = (COARSE_STEP * KM_PER_DEG) ** 2 * cl;
    for (let c = 0; c < COARSE_COLS; c++) {
      const lon = -180 + COARSE_STEP * (c + 0.5);
      const k = r * COARSE_COLS + c;
      x[k] = cl * Math.cos(lon * DEG);
      y[k] = cl * Math.sin(lon * DEG);
      z[k] = sl;
      area[k] = cellArea;
    }
  }
  coarse = { x, y, z, area };
  return coarse;
}

export function coarseLatLon(k: number): LatLon {
  const r = Math.floor(k / COARSE_COLS);
  const c = k - r * COARSE_COLS;
  return { lat: -90 + COARSE_STEP * (r + 0.5), lon: -180 + COARSE_STEP * (c + 0.5) };
}

export function wrapLon(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

/** Geodesic radius of a spherical cap on Earth with the given surface area (cancellation-safe haversine form). */
export function discRadius(areaKm2: number): number {
  const frac = Math.min(1, Math.max(0, areaKm2 / (4 * Math.PI * EARTH_RADIUS_KM * EARTH_RADIUS_KM)));
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(frac));
}
