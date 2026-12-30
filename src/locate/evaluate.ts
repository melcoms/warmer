// Fast scoring of many candidate points against the same set of replies.
import { DEG, EARTH_RADIUS_KM, MAX_SURFACE_KM } from "../geo.ts";
import type { PingResult } from "../types.ts";
import { prior } from "./prior.ts";

export interface Prepared {
  n: number;
  ax: Float64Array;
  ay: Float64Array;
  az: Float64Array;
  maxKm: Float64Array;
  cosMax: Float64Array;
  likely: Float64Array;
  invSigma: Float64Array;
}

export function prepare(results: PingResult[]): Prepared {
  const n = results.length;
  const p: Prepared = {
    n,
    ax: new Float64Array(n),
    ay: new Float64Array(n),
    az: new Float64Array(n),
    maxKm: new Float64Array(n),
    cosMax: new Float64Array(n),
    likely: new Float64Array(n),
    invSigma: new Float64Array(n),
  };
  for (let i = 0; i < n; i++) {
    const r = results[i];
    const cl = Math.cos(r.anchor.lat * DEG);
    p.ax[i] = cl * Math.cos(r.anchor.lon * DEG);
    p.ay[i] = cl * Math.sin(r.anchor.lon * DEG);
    p.az[i] = Math.sin(r.anchor.lat * DEG);
    p.maxKm[i] = r.maxKm;
    p.cosMax[i] = r.maxKm >= MAX_SURFACE_KM - 1e-6 ? -Infinity : Math.cos(r.maxKm / EARTH_RADIUS_KM);
    p.likely[i] = r.likelyKm;
    p.invSigma[i] = 1 / r.sigmaKm;
  }
  return p;
}

// Outputs of evalPoint (module-level to avoid allocating per point).
export let outLogL = 0;

export let outViol = 0;

/** Sets outLogL (ignoring feasibility) and outViol (total km outside hard discs, 0 = feasible). */
export function evalPoint(P: Prepared, lat: number, lon: number): void {
  const cl = Math.cos(lat * DEG);
  const x = cl * Math.cos(lon * DEG);
  const y = cl * Math.sin(lon * DEG);
  const z = Math.sin(lat * DEG);
  let sum = 0;
  let viol = 0;
  for (let i = 0; i < P.n; i++) {
    let dot = x * P.ax[i] + y * P.ay[i] + z * P.az[i];
    if (dot > 1) dot = 1;
    else if (dot < -1) dot = -1;
    const d = EARTH_RADIUS_KM * Math.acos(dot);
    if (d > P.maxKm[i]) viol += d - P.maxKm[i];
    const u = (d - P.likely[i]) * P.invSigma[i];
    sum += u * u;
  }
  outLogL = -0.5 * sum;
  outViol = viol;
}

/** Faster feasible-only check: bails before Math.acos when outside any hard disc. */
export function evalFeasiblePoint(P: Prepared, lat: number, lon: number): boolean {
  const cl = Math.cos(lat * DEG);
  const x = cl * Math.cos(lon * DEG);
  const y = cl * Math.sin(lon * DEG);
  const z = Math.sin(lat * DEG);
  let sum = 0;
  for (let i = 0; i < P.n; i++) {
    let dot = x * P.ax[i] + y * P.ay[i] + z * P.az[i];
    if (dot < P.cosMax[i]) {
      outViol = 1;
      return false;
    }
    if (dot > 1) dot = 1;
    else if (dot < -1) dot = -1;
    const d = EARTH_RADIUS_KM * Math.acos(dot);
    if (d > P.maxKm[i]) {
      outViol = 1;
      return false;
    }
    const u = (d - P.likely[i]) * P.invSigma[i];
    sum += u * u;
  }
  outLogL = -0.5 * sum;
  outViol = 0;
  return true;
}

/** Single ranking: any feasible point beats any infeasible one; infeasible ones rank by violation. */
export function score(lat: number, lon: number, priorScale: number): number {
  if (outViol > 0) return -1e12 - outViol;
  return outLogL + (priorScale > 0 ? priorScale * prior(lat, lon) : 0);
}
