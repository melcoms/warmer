// Works out where a visitor is from how long servers take to answer.
// Adapted from Roughly Here (MIT, licence below), as is the rest of this folder. Their undersea-cable
// routing is replaced by routes learned from past games.
import { nearestCity } from "../data/cities.ts";
import { DEG, EARTH_RADIUS_KM, haversineKm } from "../geo.ts";
import type { Estimate, LatLon, PingResult } from "../types.ts";
import { CAL_S0, calibrate, findFeasibleSeed, MAX_MS_PER_KM, UNCERTAINTY_WEIGHT } from "./calibrate.ts";
import { evalFeasiblePoint, evalPoint, outLogL, outViol, prepare, score } from "./evaluate.ts";
import { COARSE_N, COARSE_STEP, coarseGrid, coarseLatLon, discRadius, KM_PER_DEG, wrapLatLon, wrapLon } from "./grid.ts";
import { MS_PER_KM, NEAR_KM, tuning } from "./model.ts";
import { ensureCoarsePrior, land, people } from "./prior.ts";

const feasibleIdxBuf = new Int32Array(COARSE_N);
const feasibleIdxBuf2 = new Int32Array(COARSE_N);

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
