// The measurement model: what a reply time says about distance, for a typical visitor.
// The estimator does not know the visitor's real connection, so it assumes a typical one.
import { FIBRE_KM_PER_MS, MAX_FIBRE_KM_PER_MS, MAX_SURFACE_KM } from "../geo.ts";
import type { Anchor, PingResult } from "../types.ts";

/** Round-trip overhead (last mile + server processing) assumed for a typical visitor, ms. */
const TYPICAL_OVERHEAD_MS = 6;

/** How much longer a typical route is than the great circle. */
export const TYPICAL_INFLATION = 1.5;

/** Spread of the distance estimate: SIGMA_BASE_KM + SIGMA_PER_KM * likelyKm. */
const SIGMA_BASE_KM = 150;

const SIGMA_PER_KM = 0.25;

// ---------- optional knowledge: land, people and learned routes ----------

/** Strengths of the refinements, so tests can measure each one. */
export const tuning = {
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

export const NEAR_KM = 3000;

// ---------- measurement model ----------

// Connection reuse can change between requests, so a guessed trip count
// increases uncertainty both before and during calibration.
export function tripSpread(anchor: Anchor): number {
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

//
// Every reply carries a fixed delay that has nothing to do with distance: the visitor's
// last-mile connection, Wi-Fi, the browser. Treating it as distance pushes the estimate far away.
// Like a GPS receiver solving for its clock error, we solve for it. For a candidate position the
// model is   rtt_i = overhead + inflation * (great-circle + learned extra + near excess) * MS_PER_KM
// solved via exact 2D box-constrained ridge least squares.

/** Nominal round-trip ms per km of great-circle distance at fibre speed. */
export const MS_PER_KM = 2 / FIBRE_KM_PER_MS;
