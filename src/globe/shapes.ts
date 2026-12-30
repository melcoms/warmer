// Points on the globe that make up what gets drawn.
import { DEG, EARTH_RADIUS_KM, haversineKm, toLatLon, toVec, type Vec } from "../geo.ts";
import type { LandMask } from "../land.ts";

const DOTS = 50_000; // over the whole globe, about 100 km apart; only the ones on land are kept
const MAX_CABLE_STEP_KM = 170;

export interface CableLine {
  points: Vec[];
  /** Distance along the line at each point, km. */
  at: number[];
  phase: number;
}

export function landDots(mask: LandMask): Vec[] {
  const goldenAngle = 180 * (3 - Math.sqrt(5));
  const dots: Vec[] = [];
  for (let i = 0; i < DOTS; i++) {
    const lat = Math.asin(1 - (2 * i + 1) / DOTS) / DEG;
    const lon = ((i * goldenAngle) % 360) - 180;
    if (mask.isLand(lat, lon)) dots.push(toVec({ lat, lon }));
  }
  return dots;
}

/** The point a share `t` of the way from one place to another. */
export function between(a: Vec, b: Vec, t: number): Vec {
  const v: Vec = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const length = Math.hypot(...v) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

/** Turns a flat [lon, lat, lon, lat, ...] line into points close enough together to follow the globe. */
export function cableLine(flat: number[]): CableLine {
  const points: Vec[] = [];
  const at: number[] = [];
  let km = 0;
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const here = { lon: flat[i], lat: flat[i + 1] };
    if (i === 0) {
      points.push(toVec(here));
      at.push(0);
      continue;
    }
    const before = { lon: flat[i - 2], lat: flat[i - 1] };
    const length = haversineKm(before, here);
    const steps = Math.max(1, Math.ceil(length / MAX_CABLE_STEP_KM));
    const [a, b] = [toVec(before), toVec(here)];
    for (let s = 1; s <= steps; s++) {
      points.push(between(a, b, s / steps));
      at.push(km + (length * s) / steps);
    }
    km += length;
  }
  return { points, at, phase: Math.random() };
}

/** The points of a circle on the globe. `angle` is its radius in radians. */
export function circle(center: Vec, angle: number): Vec[] {
  const at = toLatLon(center);
  const east: Vec = [-Math.sin(at.lon * DEG), Math.cos(at.lon * DEG), 0];
  const north: Vec = [
    center[1] * east[2] - center[2] * east[1],
    center[2] * east[0] - center[0] * east[2],
    center[0] * east[1] - center[1] * east[0],
  ];
  return Array.from({ length: 121 }, (_, i): Vec => {
    const c = Math.sin(angle) * Math.cos((i / 60) * Math.PI);
    const s = Math.sin(angle) * Math.sin((i / 60) * Math.PI);
    const k = Math.cos(angle);
    return [
      center[0] * k + east[0] * c + north[0] * s,
      center[1] * k + east[1] * c + north[1] * s,
      center[2] * k + east[2] * c + north[2] * s,
    ];
  });
}


/** A circle never drawn wider than this, so it doesn't close up on the far side. */
export const WIDEST = Math.PI * 0.98;
export const angleOf = (km: number): number => km / EARTH_RADIUS_KM;
