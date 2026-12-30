// Solves for the visitor's own delay.
//
// Every reply carries a fixed delay that has nothing to do with distance: the visitor's
// last-mile connection, Wi-Fi, the browser. Treating it as distance pushes the estimate far away.
// Like a GPS receiver solving for its clock error, we solve for it. For a candidate position the
// model is   rtt_i = overhead + inflation * (great-circle + learned extra + near excess) * MS_PER_KM
// solved via exact 2D box-constrained ridge least squares.
import { nearestCity } from "../data/cities.ts";
import { DEG, EARTH_RADIUS_KM, haversineKm, MAX_FIBRE_KM_PER_MS } from "../geo.ts";
import type { Anchor, LatLon, PingResult } from "../types.ts";
import { evalPoint, outViol, type Prepared } from "./evaluate.ts";
import { COARSE_STEP, coarseLatLon, wrapLatLon, wrapLon } from "./grid.ts";
import { MS_PER_KM, NEAR_KM, tripSpread, tuning, TYPICAL_INFLATION } from "./model.ts";
import { land, people, prior } from "./prior.ts";

/** Extra distance (km, may be negative) past games showed from a place to each server. */
export type RouteLearner = (from: LatLon, anchors: Anchor[]) => Float64Array;

let learner: RouteLearner | null = null;

export function setLearner(l: RouteLearner | null): void {
  learner = l;
}

/** Learned routes are looked up again once the fix moves this far. */
const RELEARN_KM = 200;

/** Timing noise in ms: CAL_S0 + CAL_S1 * travel (+ quadratic far damping when local anchors exist). */
export const CAL_S0 = 2;

const CAL_S1 = 0.2;

/** Spatial uncertainty weight folded in quadrature into timing noise (ms). */
export const UNCERTAINTY_WEIGHT = 0.55;

/** Smooth Gaussian de-clustering length scale (km). */
const CLUSTER_KM = 150;

/** Quadratic uncertainty growth with travel time (ms) when a local anchor (< CAL_LOCAL_GATE_MS) is present. */
const CAL_FAR_QUAD = 0.005;

/** Smooth travel-time gate for quadratic damping on distant routes (avoids a hard discontinuity). */
const CAL_FAR_GATE_LO_MS = 15;

const CAL_FAR_GATE_HI_MS = 30;

/** Weak Gaussian ridge prior on stretch k breaking (k, o) collinearity without penalizing high-overhead links (VPN/LTE/Starlink). */
const RIDGE_K = 0.08;

const RIDGE_K0 = 1.45;
const RIDGE_O = 0;
const RIDGE_O0 = 8;

/** Ocean-aware prior gating thresholds (used only when raw unconstrained fix lies far offshore). */
const OCEAN_CITY_DIST_KM = 400;

const OCEAN_GATE_LO_MS = 40;
const OCEAN_GATE_HI_MS = 55;
const CAL_KMIN = 1.2;
const CAL_KMAX = 2.2;

/** Fewer results than this cannot pin down two unknowns and a position. */
const CAL_MIN_RESULTS = 4;

/** Conservative physical round-trip ms per km (SMF-28 + WGS-84 margin) for hard feasibility bounds. */
export const MAX_MS_PER_KM = 2 / MAX_FIBRE_KM_PER_MS;

interface CalDataFull {
  rawRtt: Float64Array;
  rtt: Float64Array;
  w: Float64Array;
  slackKm: Float64Array;
  excessKm: Float64Array;
  kMin: number;
  /** Sum of w * rtt^2, precomputed. */
  syy: number;
}

let calO = 0;
let calK = 0;
let calCost = 0;

/**
 * Best fixed delay and inflation at one point via exact 2D box-constrained ridge least squares.
 * The model is  rtt_i = delay + inflation * (great-circle + learned extra + near excess) * MS_PER_KM.
 */
function fitAt(P: Prepared, C: CalDataFull, x: number, y: number, z: number, checkFeasible: boolean): boolean {
  let sw = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  let maxDelay = Infinity;
  for (let i = 0; i < P.n; i++) {
    let dot = x * P.ax[i] + y * P.ay[i] + z * P.az[i];
    if (checkFeasible && dot < P.cosMax[i]) return false;
    if (dot > 1) dot = 1;
    else if (dot < -1) dot = -1;
    const d = EARTH_RADIUS_KM * Math.acos(dot);
    if (checkFeasible && d > P.maxKm[i]) return false;
    const tt = (d + C.excessKm[i] + tuning.nearExtra * (d < NEAR_KM ? d : NEAR_KM)) * MS_PER_KM;
    const w = C.w[i];
    sw += w;
    sx += w * tt;
    sy += w * C.rtt[i];
    sxx += w * tt * tt;
    sxy += w * tt * C.rtt[i];
    // Only one trip is guaranteed. A guessed trip count must not cap the
    // shared delay for every other anchor, even when this probe has low weight.
    const room = C.rawRtt[i] - Math.max(0, d - C.slackKm[i]) * MAX_MS_PER_KM;
    if (room < maxDelay) maxDelay = room;
  }
  const swR = sw + RIDGE_O;
  const syR = sy + RIDGE_O * RIDGE_O0;
  const sxxR = sxx + RIDGE_K;
  const sxyR = sxy + RIDGE_K * RIDGE_K0;
  const maxO = Math.max(0, maxDelay);
  const num = sxyR - (sx * syR) / swR;
  const den = sxxR - (sx * sx) / swR;
  let k = den > 1e-9 ? num / den : TYPICAL_INFLATION;
  k = Math.min(CAL_KMAX, Math.max(C.kMin, k));
  const oFree = (syR - k * sx) / swR;
  let o = Math.min(maxO, Math.max(0, oFree));
  if (oFree < 0 || oFree > maxO) {
    k = sxxR > 1e-9 ? Math.min(CAL_KMAX, Math.max(C.kMin, (sxyR - o * sx) / sxxR)) : TYPICAL_INFLATION;
    o = Math.min(maxO, Math.max(0, (syR - k * sx) / swR));
  }
  // Exact weighted squared error + ridge penalty, expanded without a second pass over anchors.
  let cost = C.syy - 2 * k * sxy + k * k * sxx;
  cost += -2 * o * sy + o * o * sw + 2 * o * k * sx;
  cost += RIDGE_K * (k - RIDGE_K0) ** 2 + RIDGE_O * (o - RIDGE_O0) ** 2;
  calO = o;
  calCost = cost;
  calK = k;
  return true;
}

/** Finds a feasible point inside a pocket smaller than one coarse grid cell, if one exists. */
export function findFeasibleSeed(P: Prepared, minViolK: number): LatLon | null {
  const start = coarseLatLon(minViolK);
  let cLat = start.lat;
  let cLon = start.lon;
  evalPoint(P, cLat, cLon);
  let bestViol = outViol;
  if (bestViol === 0) return { lat: cLat, lon: cLon };
  let step = COARSE_STEP;
  for (let pass = 0; pass < 5; pass++) {
    const sub = step / 5;
    const baseLat = cLat;
    const baseLon = cLon;
    const lonScale = 1 / Math.max(0.05, Math.cos(baseLat * DEG));
    for (let a = -6; a <= 6; a++) {
      for (let b = -6; b <= 6; b++) {
        const pt = wrapLatLon(baseLat + a * sub, baseLon + b * sub * lonScale);
        evalPoint(P, pt.lat, pt.lon);
        if (outViol < bestViol) {
          bestViol = outViol;
          cLat = pt.lat;
          cLon = pt.lon;
        }
      }
    }
    step = sub;
  }
  return bestViol === 0 ? { lat: cLat, lon: wrapLon(cLon) } : null;
}

function oceanPriorScale(rawLat: number, rawLon: number, rawO: number, minRtt: number): number {
  if (!land && !people) return 0;
  if (!land || land.isLand(rawLat, rawLon)) return 1;
  const near = nearestCity({ lat: rawLat, lon: rawLon });
  if (near.km <= OCEAN_CITY_DIST_KM) return 1;
  const net = Math.max(0, minRtt - rawO);
  return Math.max(0, Math.min(1, (OCEAN_GATE_HI_MS - net) / (OCEAN_GATE_HI_MS - OCEAN_GATE_LO_MS)));
}

interface CalResult {
  overheadMs: number;
  inflation: number;
  priorScale: number;
  excessKm: Float64Array;
  calibrated: PingResult[];
}

/** Fits overhead and inflation, returning calibrated copies without mutating caller-owned inputs. */
export function calibrate(
  results: PingResult[],
  P: Prepared,
  G: { x: Float64Array; y: Float64Array; z: Float64Array },
  feasibleIdx: Int32Array,
  feasibleCount: number,
  tinySeed: LatLon | null,
  priorGrid: Float32Array | null,
): CalResult | null {
  const n = P.n;
  if (n < CAL_MIN_RESULTS) return null;
  const C: CalDataFull = {
    rawRtt: new Float64Array(n),
    rtt: new Float64Array(n),
    w: new Float64Array(n),
    slackKm: new Float64Array(n),
    excessKm: new Float64Array(n),
    kMin: CAL_KMIN,
    syy: 0,
  };
  const anchorLocs = results.map((r) => r.anchor);
  let learnedLat = NaN;
  let learnedLon = NaN;

  // Precompute pairwise Gaussian spatial kernel for smooth trust-weighted de-clustering.
  const kernel = new Float32Array(n * n);
  const invTwoSigma2 = 1 / (2 * CLUSTER_KM * CLUSTER_KM);
  for (let i = 0; i < n; i++) {
    const axi = P.ax[i];
    const ayi = P.ay[i];
    const azi = P.az[i];
    for (let j = i; j < n; j++) {
      let dot = axi * P.ax[j] + ayi * P.ay[j] + azi * P.az[j];
      if (dot > 1) dot = 1;
      else if (dot < -1) dot = -1;
      const d = EARTH_RADIUS_KM * Math.acos(dot);
      const kv = d < CLUSTER_KM * 3.5 ? Math.exp(-d * d * invTwoSigma2) : 0;
      kernel[i * n + j] = kv;
      kernel[j * n + i] = kv;
    }
  }
  const noiseScale = new Float64Array(n);
  const updateNoiseScale = (weightsArr: Float64Array | null) => {
    for (let i = 0; i < n; i++) {
      let neighbors = 0;
      const row = i * n;
      for (let j = 0; j < n; j++) {
        neighbors += kernel[row + j] * (weightsArr ? weightsArr[j] : 1);
      }
      noiseScale[i] = tripSpread(results[i].anchor) * Math.pow(Math.max(1, neighbors), 0.25);
    }
  };
  updateNoiseScale(null);

  const refreshLearned = (lat: number, lon: number): void => {
    if (!learner) return;
    C.excessKm.set(learner({ lat, lon }, anchorLocs));
    learnedLat = lat;
    learnedLon = lon;
  };

  const s0 = new Float64Array(n);
  let minRtt = Infinity;
  for (let i = 0; i < n; i++) {
    const r = results[i];
    const rtt = r.rttMs / Math.max(1, r.anchor.roundTrips ?? 1);
    C.rawRtt[i] = r.rttMs;
    C.rtt[i] = rtt;
    C.slackKm[i] = r.anchor.uncertaintyKm ?? 0;
    const baseS0 = r.tao === true ? 1.2 : r.tao === false ? 2.4 : CAL_S0;
    s0[i] = r.coarseMs && Number.isFinite(r.coarseMs) ? Math.max(baseS0, r.coarseMs) : baseS0;
    if (rtt < minRtt) minRtt = rtt;
  }
  // Seed weights with the full elapsed time. Dividing by a guessed trip
  // count could give a remote anchor high weight before we have a fit.
  for (let i = 0; i < n; i++) {
    const uMs = UNCERTAINTY_WEIGHT * C.slackKm[i] * MS_PER_KM;
    const s = Math.hypot(s0[i] + CAL_S1 * C.rawRtt[i], uMs) * noiseScale[i];
    C.w[i] = 1 / (s * s);
    C.syy += C.w[i] * C.rtt[i] * C.rtt[i];
  }

  const farQuadGate = (o: number) =>
    Math.max(0, Math.min(1, (CAL_FAR_GATE_HI_MS - Math.max(0, minRtt - o)) / (CAL_FAR_GATE_HI_MS - CAL_FAR_GATE_LO_MS)));

  // A guessed count can make a sample look too fast AND shrink its modelled
  // noise. Use a stronger (Geman–McClure) weight for those early residuals.
  const residualTrust = (i: number, residual: number): number => {
    if (residual <= 0 && (results[i].anchor.roundTrips ?? 1) <= 1) return 1;
    const z = residual / tuning.slowTolerance;
    const w = 1 / (1 + z * z);
    return z < 0 ? w * w : w;
  };
  const trust = new Float64Array(n).fill(1);
  let rawBest = Infinity;
  let rawBo = 0;
  let rawLat = 0;
  let rawLon = 0;
  let bo = 0;
  let bk = 0;
  let bLat = 0;
  let bLon = 0;
  let priorScale = 1;

  if (feasibleCount > 0) {
    // First pass: find unconstrained raw basin to decide ocean-aware priorScale without calO coupling.
    for (let fi = 0; fi < feasibleCount; fi++) {
      const k = feasibleIdx[fi];
      if (!fitAt(P, C, G.x[k], G.y[k], G.z[k], false)) continue;
      if (calCost < rawBest) {
        rawBest = calCost;
        rawBo = calO;
        bo = calO;
        bk = calK;
        const ll = coarseLatLon(k);
        rawLat = ll.lat;
        rawLon = ll.lon;
        bLat = ll.lat;
        bLon = ll.lon;
      }
    }
    if (!Number.isFinite(rawBest)) return null;
    priorScale = oceanPriorScale(rawLat, rawLon, rawBo, minRtt);
    if (priorGrid && priorScale > 0) {
      let best = Infinity;
      for (let fi = 0; fi < feasibleCount; fi++) {
        const k = feasibleIdx[fi];
        if (!fitAt(P, C, G.x[k], G.y[k], G.z[k], false)) continue;
        const sc = calCost - 2 * priorScale * priorGrid[k];
        if (sc < best) {
          best = sc;
          bo = calO;
          bk = calK;
          const ll = coarseLatLon(k);
          bLat = ll.lat;
          bLon = ll.lon;
        }
      }
    }
  } else if (tinySeed) {
    const cl = Math.cos(tinySeed.lat * DEG);
    if (!fitAt(P, C, cl * Math.cos(tinySeed.lon * DEG), cl * Math.sin(tinySeed.lon * DEG), Math.sin(tinySeed.lat * DEG), true)) {
      return null;
    }
    bo = calO;
    bk = calK;
    bLat = tinySeed.lat;
    bLon = tinySeed.lon;
    priorScale = oceanPriorScale(bLat, bLon, bo, minRtt);
  } else {
    return null;
  }

  const rounds = 3;
  for (let round = 0; round < rounds; round++) {
    let best = Infinity;
    if (round > 0) {
      const cl0 = Math.cos(bLat * DEG);
      const px = cl0 * Math.cos(bLon * DEG);
      const py = cl0 * Math.sin(bLon * DEG);
      const pz = Math.sin(bLat * DEG);
      const farQuad = CAL_FAR_QUAD * farQuadGate(bo);
      // Refresh trust weights before updating noiseScale and learned routes.
      if (tuning.slowTolerance > 0) {
        for (let i = 0; i < n; i++) {
          let dot = px * P.ax[i] + py * P.ay[i] + pz * P.az[i];
          dot = dot > 1 ? 1 : dot < -1 ? -1 : dot;
          const d = EARTH_RADIUS_KM * Math.acos(dot);
          const tt = (d + C.excessKm[i] + tuning.nearExtra * (d < NEAR_KM ? d : NEAR_KM)) * MS_PER_KM;
          const tr = Math.max(0, C.rtt[i] - bo);
          const uMs = UNCERTAINTY_WEIGHT * C.slackKm[i] * MS_PER_KM;
          const st = Math.hypot(s0[i] + CAL_S1 * tr + farQuad * tr * tr, uMs) * noiseScale[i];
          trust[i] = residualTrust(i, (C.rtt[i] - bo - bk * tt) / st);
        }
        updateNoiseScale(trust);
      }
      C.syy = 0;
      for (let i = 0; i < n; i++) {
        const tr = Math.max(0, C.rtt[i] - bo);
        const uMs = UNCERTAINTY_WEIGHT * C.slackKm[i] * MS_PER_KM;
        const st = Math.hypot(s0[i] + CAL_S1 * tr + farQuad * tr * tr, uMs) * noiseScale[i];
        C.w[i] = (1 / (st * st)) * trust[i];
        C.syy += C.w[i] * C.rtt[i] * C.rtt[i];
      }
      if (
        round === 1 ||
        !Number.isFinite(learnedLat) ||
        haversineKm({ lat: bLat, lon: bLon }, { lat: learnedLat, lon: learnedLon }) > RELEARN_KM
      ) {
        refreshLearned(bLat, bLon);
      }
      best = Infinity;
    }
    const ranges: [number, number][] = round > 0 ? [[6, 1], [2, 0.4], [0.4, 0.08]] : [[2, 0.4], [0.4, 0.08]];
    for (const [half, step] of ranges) {
      const lat0 = bLat;
      const lon0 = bLon;
      const lonScale = 1 / Math.max(0.05, Math.cos(lat0 * DEG));
      const steps = Math.round(half / step);
      for (let ia = -steps; ia <= steps; ia++) {
        for (let ib = -steps; ib <= steps; ib++) {
          const pt = wrapLatLon(lat0 + ia * step, lon0 + ib * step * lonScale);
          const cl = Math.cos(pt.lat * DEG);
          if (!fitAt(P, C, cl * Math.cos(pt.lon * DEG), cl * Math.sin(pt.lon * DEG), Math.sin(pt.lat * DEG), true)) continue;
          const sc = calCost - (priorScale > 0 ? 2 * priorScale * prior(pt.lat, pt.lon) : 0);
          if (sc < best) {
            best = sc;
            bo = calO;
            bk = calK;
            bLat = pt.lat;
            bLon = pt.lon;
          }
        }
      }
    }
  }

  const finalFarQuad = CAL_FAR_QUAD * farQuadGate(bo);
  if (tuning.slowTolerance > 0) {
    const cl = Math.cos(bLat * DEG);
    const sl = Math.sin(bLat * DEG);
    const bx = cl * Math.cos(bLon * DEG);
    const by = cl * Math.sin(bLon * DEG);
    for (let i = 0; i < n; i++) {
      let dot = bx * P.ax[i] + by * P.ay[i] + sl * P.az[i];
      if (dot > 1) dot = 1;
      else if (dot < -1) dot = -1;
      const d = EARTH_RADIUS_KM * Math.acos(dot);
      const tt = (d + C.excessKm[i] + tuning.nearExtra * (d < NEAR_KM ? d : NEAR_KM)) * MS_PER_KM;
      const tr = Math.max(0, C.rtt[i] - bo);
      const uMs = UNCERTAINTY_WEIGHT * C.slackKm[i] * MS_PER_KM;
      const st = Math.hypot(s0[i] + CAL_S1 * tr + finalFarQuad * tr * tr, uMs) * noiseScale[i];
      trust[i] = residualTrust(i, (C.rtt[i] - bo - bk * tt) / st);
    }
    updateNoiseScale(trust);
  }
  const perKm = bk * MS_PER_KM;
  const calibrated: PingResult[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const r = results[i];
    const tr = Math.max(0, C.rtt[i] - bo);
    const path = Math.max(0, tr / perKm - C.excessKm[i]);
    const nearScale = 1 + tuning.nearExtra;
    const near = path < nearScale * NEAR_KM;
    const likely = Math.min(r.maxKm, Math.max(0, near ? path / nearScale : path - tuning.nearExtra * NEAR_KM));
    const uMs = UNCERTAINTY_WEIGHT * C.slackKm[i] * MS_PER_KM;
    const st = Math.hypot(s0[i] + CAL_S1 * tr + finalFarQuad * tr * tr, uMs) * noiseScale[i];
    const sigma = st / perKm / (near ? nearScale : 1) / Math.sqrt(trust[i]);
    calibrated[i] = { ...r, likelyKm: likely, sigmaKm: sigma };
    P.likely[i] = likely;
    P.invSigma[i] = 1 / sigma;
  }
  return { overheadMs: bo, inflation: bk, priorScale, excessKm: C.excessKm, calibrated };
}

// ---------- fast evaluation over many candidate points ----------
