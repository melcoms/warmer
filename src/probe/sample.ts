// Times one server several times and keeps its fastest reply.
// Adapted from Roughly Here (MIT, licence in worker.ts).
import type { Anchor } from "../types.ts";
import { type TimedSample, TIMEOUT_MS } from "./timer.ts";

const SAMPLES = 4;

/** Baseline adaptive windows above running minRtt so mobile/Starlink/VPN users still sample nearby hosts. */
export const NEAR_MS = 80;

const NEAR_EXTRA_SAMPLES = 3;
export const FAR_MS = 180;
const BURST_MIN_SAMPLES = 4;
const BURST_MAX_SAMPLES = 8;

/** Back-to-back burst averaging reduces coarse-timer quantization error when single deltas read 0 ms. */
async function burstAverage(
  url: string,
  parentSignal: AbortSignal,
  cancelled: () => boolean,
  timer: (url: string, signal: AbortSignal, timeoutMs?: number) => Promise<TimedSample>,
): Promise<{ avgMs: number; dt: number }> {
  const t0 = performance.now();
  let ok = 0;
  for (let i = 0; i < BURST_MAX_SAMPLES && !cancelled(); i++) {
    try {
      await timer(url, parentSignal, TIMEOUT_MS);
      ok++;
    } catch {
      break;
    }
    if (ok >= BURST_MIN_SAMPLES && performance.now() - t0 > 0) break;
  }
  const dt = performance.now() - t0;
  return { avgMs: ok > 0 && dt > 0 ? dt / ok : NaN, dt: dt > 0 ? dt : 0 };
}

function isMultipleOf(v: number, step: number): boolean {
  const rem = Math.abs(v - Math.round(v / step) * step);
  return rem <= 0.05;
}

export function inferQuantum(deltas: number[], burstDt: number, sawZero: boolean): number {
  if (sawZero) {
    let ref = burstDt;
    for (const d of deltas) {
      if (d > 0 && (ref <= 0 || d < ref)) ref = d;
    }
    if (ref <= 0) return 20;
    if (ref >= 80) return 100;
    if (ref >= 15) return 20;
    return 10;
  }
  if (deltas.length < 6) return 0;
  if (deltas.every((d) => isMultipleOf(d, 100))) return 100;
  if (deltas.every((d) => isMultipleOf(d, 20))) return 20;
  if (deltas.every((d) => isMultipleOf(d, 10))) return 10;
  return 0;
}

export interface ProbeOutcome extends TimedSample {
  sawZeroWall: boolean;
  rawWallDeltas: number[];
  burstDt: number;
  /** How much longer the middle reply took than the fastest, ms. */
  spreadMs: number;
}

export const middle = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;

export async function probe(
  anchor: Anchor,
  parentSignal: AbortSignal,
  cancelled: () => boolean,
  timer: (url: string, signal: AbortSignal, timeoutMs?: number) => Promise<TimedSample>,
  getThresholds: () => { nearMs: number; farMs: number },
): Promise<ProbeOutcome> {
  const url = anchor.url!;
  await timer(url, parentSignal); // warm-up: DNS, TCP and TLS setup, not counted
  let best = Infinity;
  let bestTao = false;
  let sawZeroWall = false;
  let burstDt = 0;
  const rawWallDeltas: number[] = [];
  const replies: number[] = [];
  const { nearMs, farMs } = getThresholds();
  for (let i = 0; i < SAMPLES && !cancelled(); i++) {
    let sample: TimedSample;
    try {
      sample = await timer(url, parentSignal);
    } catch {
      if (cancelled()) break;
      continue;
    }
    if (Number.isFinite(sample.rttMs) && sample.rttMs > 0) {
      replies.push(sample.rttMs);
      if (!sample.tao) rawWallDeltas.push(sample.rttMs);
      if (sample.rttMs < best) {
        best = sample.rttMs;
        bestTao = sample.tao;
      }
    } else if (!sample.tao) {
      sawZeroWall = true;
    }
    // a server this slow is far away and only rules out the far side of the world: two samples will do
    if (i === 1 && Number.isFinite(best) && best > farMs) break;
  }
  if (sawZeroWall && !bestTao && !cancelled()) {
    const burst = await burstAverage(url, parentSignal, cancelled, timer);
    burstDt = burst.dt;
    if (Number.isFinite(burst.avgMs) && burst.avgMs > 0 && (!Number.isFinite(best) || burst.avgMs < best)) {
      best = burst.avgMs;
      bestTao = false;
    }
  }
  if (best < nearMs) {
    // the fastest of many samples is the one least disturbed by queueing along the way
    for (let i = 0; i < NEAR_EXTRA_SAMPLES && !cancelled(); i++) {
      try {
        const sample = await timer(url, parentSignal);
        if (Number.isFinite(sample.rttMs) && sample.rttMs > 0) {
          if (!sample.tao) rawWallDeltas.push(sample.rttMs);
          if (sample.rttMs < best) {
            best = sample.rttMs;
            bestTao = sample.tao;
          }
        } else if (!sample.tao) {
          sawZeroWall = true;
        }
      } catch {
        if (cancelled()) break;
        continue;
      }
    }
  }
  if (!Number.isFinite(best)) throw new Error("Zero/invalid RTT");
  const spreadMs = replies.length > 1 ? middle(replies) - Math.min(...replies) : 0;
  return { rttMs: best, tao: bestTao, sawZeroWall, rawWallDeltas, burstDt, spreadMs };
}
