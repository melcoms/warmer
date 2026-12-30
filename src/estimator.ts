// Latency geolocation: works out where a visitor is from how long servers take to answer.
// Adapted from Roughly Here (MIT, licence below). Their undersea-cable routing is replaced
// by routes learned from past games.
import { nearestCity } from "./cities.ts";
import { decodeBase64, EARTH_RADIUS_KM, FIBRE_KM_PER_MS, haversineKm, MAX_FIBRE_KM_PER_MS, MAX_SURFACE_KM } from "./geo.ts";
import type { LandMask } from "./land.ts";
import type { Anchor, Estimate, LatLon, PingResult } from "./types.ts";

const DEG = Math.PI / 180;

// ---------- the estimator's fixed assumptions ----------
// The estimator does not know the
// visitor's real connection, so it assumes a typical one and is honestly imperfect.

/** Round-trip overhead (last mile + server processing) assumed for a typical visitor, ms. */
const TYPICAL_OVERHEAD_MS = 6;
/** How much longer a typical route is than the great circle. */
const TYPICAL_INFLATION = 1.5;
/** Spread of the distance estimate: SIGMA_BASE_KM + SIGMA_PER_KM * likelyKm. */
const SIGMA_BASE_KM = 150;
const SIGMA_PER_KM = 0.25;

// ---------- optional knowledge: land, people and learned routes ----------

let land: LandMask | null = null;
/** Extra distance (km, may be negative) past games showed from a place to each server. */
export type RouteLearner = (from: LatLon, anchors: Anchor[]) => Float64Array;
let learner: RouteLearner | null = null;
export function setLearner(l: RouteLearner | null): void {
  learner = l;
}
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
let people: PeopleGrid | null = null;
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

function ensureCoarsePrior(): Float32Array | null {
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
function prior(lat: number, lon: number): number {
  let p = 0;
  if (land && tuning.landBonus > 0 && land.isLand(lat, lon)) p += tuning.landBonus;
  if (people && tuning.peopleBonus > 0) p += tuning.peopleBonus * builtUp(lat, lon);
  return p;
}

/** Strengths of the refinements, so tests can measure each one. */
const tuning = {
  /**
   * How much a spot on land is favoured over open sea, in log-likelihood units (1 is roughly a
   * one-sigma nudge). Deliberately weak: someone on a ship or a satellite link really can be at sea,
   * so the sea is never ruled out, it only loses ties.
   */
  landBonus: 1,
  /**
   * How much a built-up spot (bright at night) is favoured over a dark one, in the same units; a
   * city centre gets the full amount, a small town a share of it. Also weak: it settles which part
   * of the likely area to name, it cannot drag the answer out of that area.
   */
  peopleBonus: 1.5,
  /**
   * Reduce the weight of late replies (detours, busy servers) and implausibly early
   * per-trip estimates when the trip count is uncertain. 0 disables this weighting.
   */
  slowTolerance: 1,
  /** Extra path length on the first NEAR_KM of any route, as a share: short routes wander more than long ones. */
  nearExtra: 0.2,
};
/** Learned routes are looked up again once the fix moves this far. */
const RELEARN_KM = 200;
const NEAR_KM = 3000;

// ---------- measurement model ----------

// Connection reuse can change between requests, so a guessed trip count
// increases uncertainty both before and during calibration.
function tripSpread(anchor: Anchor): number {
  return (anchor.roundTrips ?? 1) > 1 ? 1.6 : 1;
}

export function toPingResult(anchor: Anchor, rttMs: number, tao?: boolean, coarseMs?: number): PingResult {
  const safeRtt = Number.isFinite(rttMs) && rttMs > 0 ? rttMs : 0;
  const maxKm = Math.min(MAX_SURFACE_KM, Math.max(0, (safeRtt / 2) * MAX_FIBRE_KM_PER_MS) + (anchor.uncertaintyKm ?? 0));
  const trips = Math.max(1, anchor.roundTrips ?? 1);
  const raw = (((safeRtt / trips - TYPICAL_OVERHEAD_MS) / 2) * FIBRE_KM_PER_MS) / TYPICAL_INFLATION;
  const likelyKm = Math.min(maxKm, Math.max(0, raw));
  // a request that spans several round trips tells us less, so widen its spread
  const sigmaKm = (SIGMA_BASE_KM + SIGMA_PER_KM * likelyKm) * tripSpread(anchor);
  const out: PingResult = { anchor, rttMs: safeRtt, maxKm, likelyKm, sigmaKm };
  if (tao !== undefined) out.tao = tao;
  if (coarseMs !== undefined && Number.isFinite(coarseMs) && coarseMs > 0) out.coarseMs = coarseMs;
  return out;
}

/** logL as defined in src/types.ts, or -Infinity when p is outside any hard disc. */
export function logLikelihood(p: LatLon, results: PingResult[]): number {
  let sum = 0;
  for (const r of results) {
    const d = haversineKm(p, r.anchor);
    if (d > r.maxKm) return -Infinity;
    const u = (d - r.likelyKm) / r.sigmaKm;
    sum += u * u;
  }
  return -0.5 * sum;
}

// ---------- calibration: solve for the visitor's own delay ----------
//
// Every reply carries a fixed delay that has nothing to do with distance: the visitor's
// last-mile connection, Wi-Fi, the browser. Treating it as distance pushes the estimate far away.
// Like a GPS receiver solving for its clock error, we solve for it. For a candidate position the
// model is   rtt_i = overhead + inflation * (great-circle + learned extra + near excess) * MS_PER_KM
// solved via exact 2D box-constrained ridge least squares.

/** Timing noise in ms: CAL_S0 + CAL_S1 * travel (+ quadratic far damping when local anchors exist). */
const CAL_S0 = 2;
const CAL_S1 = 0.2;
/** Spatial uncertainty weight folded in quadrature into timing noise (ms). */
const UNCERTAINTY_WEIGHT = 0.55;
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
/** Nominal round-trip ms per km of great-circle distance at fibre speed. */
const MS_PER_KM = 2 / FIBRE_KM_PER_MS;
/** Conservative physical round-trip ms per km (SMF-28 + WGS-84 margin) for hard feasibility bounds. */
const MAX_MS_PER_KM = 2 / MAX_FIBRE_KM_PER_MS;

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

/** Wraps latitudes that step past ±90° back onto the opposite hemisphere. */
function wrapLatLon(lat: number, lon: number): LatLon {
  if (lat > 90) return { lat: 180 - lat, lon: wrapLon(lon + 180) };
  if (lat < -90) return { lat: -180 - lat, lon: wrapLon(lon + 180) };
  return { lat, lon: wrapLon(lon) };
}

/** Finds a feasible point inside a pocket smaller than one coarse grid cell, if one exists. */
function findFeasibleSeed(P: Prepared, minViolK: number): LatLon | null {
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
function calibrate(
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

interface Prepared {
  n: number;
  ax: Float64Array;
  ay: Float64Array;
  az: Float64Array;
  maxKm: Float64Array;
  cosMax: Float64Array;
  likely: Float64Array;
  invSigma: Float64Array;
}

function prepare(results: PingResult[]): Prepared {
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
let outLogL = 0;
let outViol = 0;

/** Sets outLogL (ignoring feasibility) and outViol (total km outside hard discs, 0 = feasible). */
function evalPoint(P: Prepared, lat: number, lon: number): void {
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
function evalFeasiblePoint(P: Prepared, lat: number, lon: number): boolean {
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
function score(lat: number, lon: number, priorScale: number): number {
  if (outViol > 0) return -1e12 - outViol;
  return outLogL + (priorScale > 0 ? priorScale * prior(lat, lon) : 0);
}

// Coarse global grid, built once. Two buffers prevent recursive Pruner 2 calls from aliasing outer state.
const COARSE_STEP = 2;
const COARSE_ROWS = 180 / COARSE_STEP;
const COARSE_COLS = 360 / COARSE_STEP;
const COARSE_N = COARSE_ROWS * COARSE_COLS;
const KM_PER_DEG = EARTH_RADIUS_KM * DEG;
const feasibleIdxBuf = new Int32Array(COARSE_N);
const feasibleIdxBuf2 = new Int32Array(COARSE_N);
let coarse: { x: Float64Array; y: Float64Array; z: Float64Array; area: Float64Array } | null = null;

function coarseGrid() {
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

function coarseLatLon(k: number): LatLon {
  const r = Math.floor(k / COARSE_COLS);
  const c = k - r * COARSE_COLS;
  return { lat: -90 + COARSE_STEP * (r + 0.5), lon: -180 + COARSE_STEP * (c + 0.5) };
}

function wrapLon(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

/** Geodesic radius of a spherical cap on Earth with the given surface area (cancellation-safe haversine form). */
function discRadius(areaKm2: number): number {
  const frac = Math.min(1, Math.max(0, areaKm2 / (4 * Math.PI * EARTH_RADIUS_KM * EARTH_RADIUS_KM)));
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(frac));
}

/** Minimum number of grid cells for an area measured on a grid to be trusted. */
const MIN_CELLS = 30;
const LOCAL_N = 41;
const LOCAL_HALF_EXTENTS_DEG = [24, 12, 6, 1, 0.17, 0.03];
const CONF_LOGL = Math.log(1 - 0.6827);

/*!
 * Parts of this code, the server list and the map data come from Roughly Here
 * (https://github.com/GBerghoff/roughly-here), used under this licence:
 *
 * MIT License
 *
 * Copyright (c) 2026 GBerghoff
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
/** Where the visitor most likely is. */
export function estimate(results: PingResult[]): Estimate {
  return estimateCore(results, true);
}

function estimateCore(results: PingResult[], allowPrune: boolean): Estimate {
  if (results.length === 0) {
    const center = { lat: 0, lon: 0 };
    const near = nearestCity(center);
    const whole = 4 * Math.PI * EARTH_RADIUS_KM ** 2;
    return {
      center,
      peakLogL: 0,
      radiusKm: discRadius(whole),
      nearestCity: near.city,
      nearestCityKm: near.km,
      feasibleAreaKm2: whole,
      calibrated: [],
    };
  }

  const P = prepare(results);
  const G = coarseGrid();
  const n = P.n;
  const fBuf = allowPrune ? feasibleIdxBuf : feasibleIdxBuf2;

  // 0. Pre-filter feasible coarse cells once and share between calibration and scoring.
  let feasibleCount = 0;
  let feasibleArea = 0;
  let minViolK = 0;
  let minViol = Infinity;
  for (let k = 0; k < COARSE_N; k++) {
    const x = G.x[k];
    const y = G.y[k];
    const z = G.z[k];
    let feasible = true;
    for (let i = 0; i < n; i++) {
      if (x * P.ax[i] + y * P.ay[i] + z * P.az[i] < P.cosMax[i]) {
        feasible = false;
        break;
      }
    }
    if (feasible) {
      fBuf[feasibleCount++] = k;
      feasibleArea += G.area[k];
    } else if (feasibleCount === 0) {
      let viol = 0;
      for (let i = 0; i < n; i++) {
        let dot = x * P.ax[i] + y * P.ay[i] + z * P.az[i];
        if (dot < -1) dot = -1;
        const d = EARTH_RADIUS_KM * Math.acos(dot > 1 ? 1 : dot);
        if (d > P.maxKm[i]) viol += d - P.maxKm[i];
      }
      if (viol < minViol) {
        minViol = viol;
        minViolK = k;
      }
    }
  }
  const tinySeed = feasibleCount === 0 ? findFeasibleSeed(P, minViolK) : null;

  // Pruner 1: infeasible consensus pruner. Breaks maxIn ties by inside-subset soft residual cost
  // (never raw violation km, which lets a tight-disc mislocated outlier beat a valid looser local anchor).
  if (allowPrune && n >= 6 && feasibleCount === 0 && !tinySeed) {
    let maxIn = 0;
    let bestConCost = Infinity;
    let bestConX = 0;
    let bestConY = 0;
    let bestConZ = 0;
    const scoreConsensus = (x: number, y: number, z: number) => {
      let inside = 0;
      let cost = 0;
      for (let i = 0; i < n; i++) {
        let dot = x * P.ax[i] + y * P.ay[i] + z * P.az[i];
        if (dot >= P.cosMax[i]) {
          inside++;
          if (dot > 1) dot = 1;
          else if (dot < -1) dot = -1;
          const u = (EARTH_RADIUS_KM * Math.acos(dot) - P.likely[i]) * P.invSigma[i];
          cost += Math.min(16, u * u);
        }
      }
      if (inside > maxIn || (inside === maxIn && cost < bestConCost)) {
        maxIn = inside;
        bestConCost = cost;
        bestConX = x;
        bestConY = y;
        bestConZ = z;
      }
    };
    for (let k = 0; k < COARSE_N; k++) scoreConsensus(G.x[k], G.y[k], G.z[k]);
    // Also test tight-anchor centers that might fall between 2° coarse cells.
    for (let i = 0; i < n; i++) {
      if (P.maxKm[i] < 300) scoreConsensus(P.ax[i], P.ay[i], P.az[i]);
    }
    const dropped = n - maxIn;
    const maxDrop = Math.max(1, Math.floor(n * 0.15));
    if (maxIn >= 5 && dropped >= 1 && dropped <= maxDrop) {
      const clean = results.filter((_, i) => bestConX * P.ax[i] + bestConY * P.ay[i] + bestConZ * P.az[i] >= P.cosMax[i]);
      if (clean.length === maxIn) return estimateCore(clean, false);
    }
  }

  const priorGrid = ensureCoarsePrior();
  const cal = calibrate(results, P, G, fBuf, feasibleCount, tinySeed, priorGrid);
  const calibrated = cal ? cal.calibrated : results.map((r) => ({ ...r }));
  const priorScale = cal ? cal.priorScale : land || people ? 1 : 0;

  // 1. Coarse global pass over feasible cells only. logLs[k] is NaN where infeasible.
  const logLs = new Float64Array(COARSE_N).fill(NaN);
  let bestK = -1;
  let bestRanked = -Infinity;
  let bestRawK = -1;
  let bestRawLogL = -Infinity;
  for (let fi = 0; fi < feasibleCount; fi++) {
    const k = fBuf[fi];
    const x = G.x[k];
    const y = G.y[k];
    const z = G.z[k];
    let sum = 0;
    for (let i = 0; i < n; i++) {
      let dot = x * P.ax[i] + y * P.ay[i] + z * P.az[i];
      if (dot > 1) dot = 1;
      else if (dot < -1) dot = -1;
      const u = (EARTH_RADIUS_KM * Math.acos(dot) - P.likely[i]) * P.invSigma[i];
      sum += u * u;
    }
    const l = -0.5 * sum;
    logLs[k] = l;
    if (l > bestRawLogL) {
      bestRawLogL = l;
      bestRawK = k;
    }
    const ranked = priorGrid && priorScale > 0 ? l + priorScale * priorGrid[k] : l;
    if (ranked > bestRanked) {
      bestRanked = ranked;
      bestK = k;
    }
  }

  // 2. Refine around the best coarse MAP cell (or the tiny feasible seed / least-violating cell).
  const start = bestK >= 0 ? coarseLatLon(bestK) : (tinySeed ?? coarseLatLon(minViolK));
  let cLat = start.lat;
  let cLon = start.lon;
  evalPoint(P, cLat, cLon);
  let cScore = score(cLat, cLon, priorScale);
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
        const s = score(pt.lat, pt.lon, priorScale);
        if (s > cScore) {
          cScore = s;
          cLat = pt.lat;
          cLon = pt.lon;
        }
      }
    }
    step = sub;
  }
  cLon = wrapLon(cLon);
  evalPoint(P, cLat, cLon);
  const anyFeasible = outViol === 0;
  const centerLogL = outLogL;
  const center: LatLon = { lat: cLat, lon: cLon };

  // Pruner 2: overlapping early/anycast outlier guard (greedy worst-first confirmation so one
  // borderline fast link cannot block pruning a blatant anycast outlier).
  if (allowPrune && n >= 8 && cal && anyFeasible) {
    const suspects: { idx: number; z: number }[] = [];
    for (let i = 0; i < n; i++) {
      const r = results[i];
      const d = haversineKm(center, r.anchor);
      if (d <= 400) continue;
      const rtt = r.rttMs / Math.max(1, r.anchor.roundTrips ?? 1);
      const tt = (d + cal.excessKm[i] + tuning.nearExtra * Math.min(d, NEAR_KM)) * MS_PER_KM;
      const expectedMs = cal.overheadMs + cal.inflation * tt;
      const uMs = UNCERTAINTY_WEIGHT * (r.anchor.uncertaintyKm ?? 0) * MS_PER_KM;
      // Fast-side spread uses half of CAL_S1 because routing noise is right-skewed (detours slow, fiber never fast).
      const baseSt = Math.hypot(CAL_S0 + 0.1 * Math.max(0, expectedMs - cal.overheadMs), uMs);
      const minPhysMs = Math.max(0, d - (r.anchor.uncertaintyKm ?? 0)) * MAX_MS_PER_KM + cal.overheadMs;
      if (rtt < expectedMs - Math.max(18, 2.8 * baseSt) && r.rttMs < minPhysMs + 3) {
        suspects.push({ idx: i, z: (expectedMs - rtt) / baseSt });
      }
    }
    if (suspects.length > 0) {
      suspects.sort((a, b) => b.z - a.z);
      const maxSuspects = Math.max(1, Math.floor(n * 0.1));
      const dropped = new Set<number>();
      let bestCleanEst: Estimate | null = null;
      for (const s of suspects) {
        if (dropped.size >= maxSuspects) break;
        const candDropped = new Set(dropped);
        candDropped.add(s.idx);
        const clean = results.filter((_, i) => !candDropped.has(i));
        const cleanEst = estimateCore(clean, false);
        if (cleanEst.overheadMs === undefined || cleanEst.inflation === undefined) continue;
        const r = results[s.idx];
        const d = haversineKm(cleanEst.center, r.anchor);
        let confirmed = d > r.maxKm;
        if (!confirmed) {
          const rtt = r.rttMs / Math.max(1, r.anchor.roundTrips ?? 1);
          const tt = (d + cal.excessKm[s.idx] + tuning.nearExtra * Math.min(d, NEAR_KM)) * MS_PER_KM;
          const expectedMs = cleanEst.overheadMs + cleanEst.inflation * tt;
          const uMs = UNCERTAINTY_WEIGHT * (r.anchor.uncertaintyKm ?? 0) * MS_PER_KM;
          const baseSt = Math.hypot(CAL_S0 + 0.1 * Math.max(0, expectedMs - cleanEst.overheadMs), uMs);
          confirmed = rtt < expectedMs - Math.max(20, 3.0 * baseSt);
        }
        if (confirmed) {
          dropped.add(s.idx);
          bestCleanEst = cleanEst;
        }
      }
      if (bestCleanEst) return bestCleanEst;
    }
  }

  // Raw MLE peak: keeps shader exp(logL - peakLogL) <= 1 everywhere (never clips a plateau away from center).
  let mleLat = cLat;
  let mleLon = cLon;
  let peakLogL = centerLogL;
  if (anyFeasible && priorGrid) {
    const rawStart = bestRawK >= 0 ? coarseLatLon(bestRawK) : center;
    let rLat = rawStart.lat;
    let rLon = rawStart.lon;
    let rLogL = evalFeasiblePoint(P, rLat, rLon) ? outLogL : -Infinity;
    let rStep = COARSE_STEP;
    for (let pass = 0; pass < 3; pass++) {
      const sub = rStep / 5;
      const baseLat = rLat;
      const baseLon = rLon;
      const lonScale = 1 / Math.max(0.05, Math.cos(baseLat * DEG));
      for (let a = -3; a <= 3; a++) {
        for (let b = -3; b <= 3; b++) {
          const pt = wrapLatLon(baseLat + a * sub, baseLon + b * sub * lonScale);
          if (evalFeasiblePoint(P, pt.lat, pt.lon) && outLogL > rLogL) {
            rLogL = outLogL;
            rLat = pt.lat;
            rLon = pt.lon;
          }
        }
      }
      rStep = sub;
    }
    if (rLogL >= centerLogL) {
      peakLogL = rLogL;
      mleLat = rLat;
      mleLon = wrapLon(rLon);
    }
  }

  // Empirical overdispersion factor phi (reduced chi-squared) keeps radiusKm honest on noisy runs
  // without altering peakLogL (which the WebGL heat shader normalizes against).
  let phi = 1;
  if (calibrated.length >= 5) {
    let chi2 = 0;
    let nEff = 0;
    for (let i = 0; i < n; i++) {
      const d = haversineKm({ lat: mleLat, lon: mleLon }, calibrated[i].anchor);
      const u = (d - calibrated[i].likelyKm) / Math.max(1, calibrated[i].sigmaKm);
      chi2 += Math.min(9, u * u);
      if (u * u < 9) nEff++;
    }
    if (nEff >= 4) phi = Math.max(1, Math.min(3.5, chi2 / Math.max(1, nEff - 3)));
  }
  const cut = peakLogL + CONF_LOGL * phi;

  // 3. Areas. Start from the coarse grid; when a region covers too few coarse cells to measure,
  //    zoom in without shrinking below the coarse hit extent (prevents truncating elongated strips).
  let confArea = 0;
  let confCells = 0;
  let maxHitDeg = 0;
  if (anyFeasible) {
    for (let fi = 0; fi < feasibleCount; fi++) {
      const k = fBuf[fi];
      if (logLs[k] >= cut) {
        confArea += G.area[k];
        confCells++;
        const ll = coarseLatLon(k);
        const spanLat = Math.abs(ll.lat - mleLat);
        const spanLon = Math.abs(wrapLon(ll.lon - mleLon)) * Math.max(0.05, Math.cos(mleLat * DEG));
        if (spanLat > maxHitDeg) maxHitDeg = spanLat;
        if (spanLon > maxHitDeg) maxHitDeg = spanLon;
      }
    }
  }
  let confDone = confCells >= MIN_CELLS;
  let feasDone = feasibleCount >= MIN_CELLS || !anyFeasible;
  if (!anyFeasible) feasibleArea = 0;

  const sameCenter = mleLat === cLat && mleLon === cLon;
  const startLevel =
    maxHitDeg > 0
      ? Math.max(0, LOCAL_HALF_EXTENTS_DEG.findIndex((h) => h >= maxHitDeg + 1))
      : LOCAL_HALF_EXTENTS_DEG.indexOf(6);

  const measureLocal = (centerLat: number, centerLon: number, needConf: boolean, needFeas: boolean) => {
    let cDone = !needConf;
    let fDone = !needFeas;
    const cosC = Math.max(0.05, Math.cos(centerLat * DEG));
    const minLevel = maxHitDeg > 0 ? Math.max(0, startLevel) : Math.max(0, LOCAL_HALF_EXTENTS_DEG.indexOf(6));
    for (let level = minLevel; level < LOCAL_HALF_EXTENTS_DEG.length && !(cDone && fDone); level++) {
      const h = LOCAL_HALF_EXTENTS_DEG[level];
      // Never shrink past the bounding box of coarse confidence hits.
      if (!cDone && maxHitDeg > 0 && h < maxHitDeg + 0.5 && level > minLevel) continue;
      const last = level === LOCAL_HALF_EXTENTS_DEG.length - 1;
      const dLat = (2 * h) / (LOCAL_N - 1);
      const dLon = dLat / cosC;
      let cA = 0;
      let cN = 0;
      let fA = 0;
      let fN = 0;
      let localMaxLogL = peakLogL;
      for (let a = 0; a < LOCAL_N; a++) {
        for (let b = 0; b < LOCAL_N; b++) {
          const pt = wrapLatLon(centerLat - h + a * dLat, centerLon - h / cosC + b * dLon);
          const cellArea = dLat * KM_PER_DEG * dLon * KM_PER_DEG * Math.max(0.01, Math.cos(pt.lat * DEG));
          let ok: boolean;
          if (anyFeasible) {
            ok = evalFeasiblePoint(P, pt.lat, pt.lon);
          } else {
            evalPoint(P, pt.lat, pt.lon);
            ok = outViol === 0;
            if (outLogL > localMaxLogL) localMaxLogL = outLogL;
          }
          if (ok && !fDone) {
            fA += cellArea;
            fN++;
          }
          if (!cDone && (ok || !anyFeasible) && outLogL >= cut) {
            cA += cellArea;
            cN++;
          }
        }
      }
      if (!anyFeasible && localMaxLogL > peakLogL) peakLogL = localMaxLogL;
      if (!cDone && (cN >= MIN_CELLS || last || (maxHitDeg > 0 && h <= maxHitDeg + 1))) {
        confArea = cN > 0 ? cA : dLat * KM_PER_DEG * dLat * KM_PER_DEG;
        cDone = true;
      }
      if (!fDone && (fN >= MIN_CELLS || last)) {
        feasibleArea = fN > 0 ? fA : dLat * KM_PER_DEG * dLat * KM_PER_DEG;
        fDone = true;
      }
    }
  };
  if (!(confDone && feasDone)) {
    if (sameCenter) {
      measureLocal(mleLat, mleLon, !confDone, !feasDone);
    } else {
      if (!confDone) measureLocal(mleLat, mleLon, true, false);
      if (!feasDone) measureLocal(cLat, cLon, false, true);
    }
  }

  const near = nearestCity(center);
  return {
    center,
    peakLogL,
    radiusKm: discRadius(confArea),
    nearestCity: near.city,
    nearestCityKm: near.km,
    feasibleAreaKm2: feasibleArea,
    overheadMs: cal?.overheadMs,
    inflation: cal?.inflation,
    calibrated,
  };
}
