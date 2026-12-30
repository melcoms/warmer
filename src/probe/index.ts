// Times real requests from this browser to each server, narrowing in on the visitor as it goes.
// Adapted from Roughly Here (MIT, licence in worker.ts).
import { estimate, toPingResult } from "../estimator.ts";
import { haversineKm } from "../geo.ts";
import type { Anchor, Estimate, PingResult } from "../types.ts";
import { NEAR_ROUNDS, pickNear, pickRegional, pickSpread, SAME_PLACE_KM, SCOUTS, TRIALS } from "./plan.ts";

const SAMPLES = 4;
/** Baseline adaptive windows above running minRtt so mobile/Starlink/VPN users still sample nearby hosts. */
const NEAR_MS = 80;
const NEAR_EXTRA_SAMPLES = 3;
const FAR_MS = 180;
const CONCURRENCY = 6;
/** Second round: the nearest servers set the answer, so they are timed again, one at a time. */
const REFINE_SERVERS = 8;
const REFINE_SAMPLES = 4;
/** On a jumpy connection every server that counts is timed again this many times, well after the first go. */
const STEADY_SAMPLES = 4;
/** A connection is jumpy if a typical reply takes this much longer than the same server's fastest, ms. */
const JUMPY_MS = 6;
const TIMEOUT_MS = 6000;
const ESTIMATE_GAP_MS = 120;
const BURST_MIN_SAMPLES = 4;
const BURST_MAX_SAMPLES = 8;

export type Stage = "scouts" | "nearby" | "refine" | "steady";

export interface RunOptions {
  anchors: Anchor[];
  onStage(stage: Stage): void;
  /** A server answered, or answered faster than before. */
  onReply(result: PingResult, all: PingResult[], interim: Estimate): void;
}

function bust(url: string): string {
  return url + (url.includes('?') ? '&' : '?') + 'r=' + Math.random().toString(36).slice(2);
}

function withTimeout(parent: AbortSignal, ms: number): { signal: AbortSignal; done(): void } {
  const ctl = new AbortController();
  if (parent.aborted) {
    ctl.abort(parent.reason);
    return { signal: ctl.signal, done() {} };
  }
  const onAbort = () => ctl.abort(parent.reason);
  parent.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => ctl.abort(), ms);
  return {
    signal: ctl.signal,
    done() {
      clearTimeout(timer);
      parent.removeEventListener('abort', onAbort);
    },
  };
}

interface TimedSample {
  rttMs: number;
  tao: boolean;
}

interface WorkerTimer {
  timeOnce(url: string, parentSignal: AbortSignal, timeoutMs?: number): Promise<TimedSample>;
  terminate(): void;
}

function createWorkerTimer(): WorkerTimer | null {
  if (typeof Worker === 'undefined') return null;
  try {
    const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: 'module' });
    let nextId = 1;
    let dead = false;
    const pending = new Map<
      number,
      {
        url: string;
        timeoutMs: number;
        parentSignal: AbortSignal;
        resolve(s: TimedSample): void;
        reject(err: Error): void;
        cleanup(): void;
      }
    >();
    const killWorker = () => {
      if (dead) return;
      dead = true;
      try {
        worker.terminate();
      } catch {
        // ignore
      }
    };
    const fallbackAll = () => {
      if (dead) return;
      killWorker();
      const stranded = [...pending.values()];
      pending.clear();
      for (const p of stranded) {
        p.cleanup();
        if (p.parentSignal.aborted) {
          p.reject(new Error('Probe aborted'));
          continue;
        }
        // Transparently retry stranded probes on the main thread if module Worker fails asynchronously.
        timeOnce(p.url, p.parentSignal, p.timeoutMs).then(p.resolve, p.reject);
      }
    };
    worker.addEventListener('message', (ev: MessageEvent<{ id: number; rttMs?: number; tao?: boolean; error?: boolean }>) => {
      const msg = ev.data;
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      entry.cleanup();
      if (msg.error) entry.reject(new Error('Probe failed'));
      else entry.resolve({ rttMs: msg.rttMs ?? NaN, tao: Boolean(msg.tao) });
    });
    worker.addEventListener('error', fallbackAll);
    worker.addEventListener('messageerror', fallbackAll);
    return {
      timeOnce(url, parentSignal, timeoutMs = TIMEOUT_MS) {
        if (parentSignal.aborted) return Promise.reject(new Error('Probe aborted'));
        if (dead) return timeOnce(url, parentSignal, timeoutMs);
        const id = nextId++;
        return new Promise<TimedSample>((resolve, reject) => {
          const onAbort = () => {
            const entry = pending.get(id);
            if (!entry) return;
            pending.delete(id);
            entry.cleanup();
            if (!dead) worker.postMessage({ type: 'abort', id });
            reject(new Error('Probe aborted'));
          };
          parentSignal.addEventListener('abort', onAbort, { once: true });
          const cleanup = () => parentSignal.removeEventListener('abort', onAbort);
          pending.set(id, { url, timeoutMs, parentSignal, resolve, reject, cleanup });
          worker.postMessage({ type: 'probe', id, url, timeoutMs });
        });
      },
      terminate() {
        if (dead) return;
        try {
          worker.postMessage({ type: 'abortAll' });
        } catch {
          // ignore
        }
        killWorker();
        for (const p of pending.values()) {
          p.cleanup();
          p.reject(new Error('Probe worker terminated'));
        }
        pending.clear();
      },
    };
  } catch {
    return null;
  }
}

/** One timed request. Returns round-trip ms and whether exact Timing-Allow-Origin timing was used. */
async function timeOnce(url: string, parentSignal: AbortSignal, timeoutMs = TIMEOUT_MS): Promise<TimedSample> {
  const full = bust(url);
  const { signal, done } = withTimeout(parentSignal, timeoutMs);
  try {
    const t0 = performance.now();
    // no-cors: we never read the reply, we only need to know when it arrived.
    // HEAD, not GET: avoids ORB/CORB body teardowns that force reconnects on cross-origin responses.
    await fetch(full, {
      method: 'HEAD',
      mode: 'no-cors',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal,
    });
    const wall = performance.now() - t0;
    const entry = performance.getEntriesByName(full).pop() as PerformanceResourceTiming | undefined;
    if (entry && entry.requestStart > 0 && entry.responseStart > entry.requestStart) {
      return { rttMs: entry.responseStart - entry.requestStart, tao: true };
    }
    // Coarse browser timers (e.g. Firefox RFP 100 ms quantization) can round fast RTTs to 0;
    // treat non-positive deltas as invalid so they cannot collapse hard speed-of-light bounds.
    return { rttMs: wall > 0 ? wall : NaN, tao: false };
  } finally {
    done();
  }
}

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

function inferQuantum(deltas: number[], burstDt: number, sawZero: boolean): number {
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

interface ProbeOutcome extends TimedSample {
  sawZeroWall: boolean;
  rawWallDeltas: number[];
  burstDt: number;
  /** How much longer the middle reply took than the fastest, ms. */
  spreadMs: number;
}

const middle = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;

/** Phones on mobile data say so in some browsers. */
const onMobileData = () => (navigator as Navigator & { connection?: { type?: string } }).connection?.type === "cellular";

async function probe(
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
  if (!Number.isFinite(best)) throw new Error('Zero/invalid RTT');
  const spreadMs = replies.length > 1 ? middle(replies) - Math.min(...replies) : 0;
  return { rttMs: best, tao: bestTao, sawZeroWall, rawWallDeltas, burstDt, spreadMs };
}

/** One full measurement. Resolves with every reply and the final estimate (null if nobody answered). */
export async function run(opts: RunOptions): Promise<{ results: PingResult[]; estimate: Estimate | null }> {
  const { signal } = new AbortController();
  const never = () => false;
  let remaining = opts.anchors.filter((a) => !a.trial);
  const succeeded: Anchor[] = [];
  const all: PingResult[] = [];
  const spreads: number[] = [];

  let minRtt = Infinity;
  const getThresholds = () =>
    Number.isFinite(minRtt)
      ? { nearMs: Math.max(NEAR_MS, minRtt + 50), farMs: Math.max(FAR_MS, minRtt + 150) }
      : { nearMs: NEAR_MS, farMs: FAR_MS };

  let last: Estimate | null = null;
  let lastEstimateAt = 0;
  let stale = false;
  const recompute = (): Estimate => {
    last = estimate(all.filter((r) => !r.anchor.trial));
    lastEstimateAt = performance.now();
    stale = false;
    return last;
  };
  const current = (): Estimate | null => last;

  // Some browsers round their clock to 10, 20 or 100 ms. Spot that and widen the error bars.
  const wallSamples: number[] = [];
  let coarseMs = 0;
  const noiseFloor = () => (coarseMs > 0 ? Math.max(12, coarseMs * 0.25) : undefined);
  const noteWallTiming = (outcome: ProbeOutcome) => {
    wallSamples.push(...outcome.rawWallDeltas);
    const quantum = inferQuantum(wallSamples, outcome.burstDt, outcome.sawZeroWall);
    if (quantum <= coarseMs) return;
    coarseMs = quantum;
    all.forEach((r, i) => {
      if (r.tao === false) all[i] = toPingResult(r.anchor, r.rttMs, false, noiseFloor());
    });
    stale = true;
  };

  const workerTimer = createWorkerTimer();
  const timer = workerTimer
    ? (url: string, s: AbortSignal, timeoutMs?: number) => workerTimer.timeOnce(url, s, timeoutMs)
    : timeOnce;

  /** Asks a batch of servers, a few at a time. */
  const ask = async (batch: Anchor[]) => {
    const asked = new Set(batch);
    remaining = remaining.filter((a) => !asked.has(a));
    const queue = [...batch];
    const worker = async () => {
      for (let anchor = queue.shift(); anchor; anchor = queue.shift()) {
        let outcome: ProbeOutcome;
        try {
          outcome = await probe(anchor, signal, never, timer, getThresholds);
        } catch {
          continue; // offline, blocked or timed out
        }
        if (outcome.rawWallDeltas.length > 0 || outcome.sawZeroWall) noteWallTiming(outcome);
        minRtt = Math.min(minRtt, outcome.rttMs);
        succeeded.push(anchor);
        spreads.push(outcome.spreadMs);
        const result = toPingResult(anchor, outcome.rttMs, outcome.tao, outcome.tao ? undefined : noiseFloor());
        all.push(result);
        const due = all.length <= 6 || performance.now() - lastEstimateAt >= ESTIMATE_GAP_MS;
        const interim = current();
        if (!interim || due) opts.onReply(result, all, recompute());
        else {
          stale = true;
          opts.onReply(result, all, interim);
        }
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    if (stale && all.length > 0) recompute();
  };

  /** Times the servers that matter most again, one at a time: asking six at once adds delay of its own. */
  const refine = async () => {
    const guess = current();
    if (!guess) return;
    const byRtt = [...guess.calibrated].sort((a, b) => a.rttMs - b.rttMs);
    const byDistance = [...guess.calibrated].sort(
      (a, b) => haversineKm(a.anchor, guess.center) - haversineKm(b.anchor, guess.center),
    );
    const picks: PingResult[] = [];
    const add = (from: PingResult[], limit: number, spread: boolean) => {
      for (const r of from) {
        if (picks.length >= limit) return;
        if (picks.includes(r)) continue;
        if (spread && picks.some((p) => haversineKm(p.anchor, r.anchor) < SAME_PLACE_KM)) continue;
        picks.push(r);
      }
    };
    add(byRtt, REFINE_SERVERS / 2, true);
    add(byDistance, REFINE_SERVERS, true);
    add(byRtt, REFINE_SERVERS, false);

    for (const was of picks) {
      let best = was.rttMs;
      let tao = was.tao;
      const timeout = Math.min(TIMEOUT_MS, Math.max(1500, Math.round(was.rttMs * 6)));
      try {
        for (let i = 0; i < REFINE_SAMPLES; i++) {
          const sample = await timer(was.anchor.url, signal, timeout);
          if (sample.rttMs > 0 && sample.rttMs < best) {
            best = sample.rttMs;
            tao = sample.tao;
          }
        }
      } catch {
        // Keep whatever was learnt before it failed.
      }
      const index = all.findIndex((r) => r.anchor.id === was.anchor.id);
      if (best >= was.rttMs || index < 0) continue;
      all[index] = toPingResult(was.anchor, best, tao, tao ? undefined : noiseFloor());
      opts.onReply(all[index], all, recompute());
    }
  };

  /** Goes round again when replies are jumpy: a later go can catch each server at a quieter moment. */
  const steady = async () => {
    const queue = all.filter((r) => !r.anchor.trial).map((r) => r.anchor);
    const worker = async () => {
      for (let anchor = queue.shift(); anchor; anchor = queue.shift()) {
        const index = all.findIndex((r) => r.anchor.id === anchor!.id);
        let best = all[index].rttMs;
        let tao = all[index].tao;
        try {
          for (let i = 0; i < STEADY_SAMPLES; i++) {
            const sample = await timer(anchor.url, signal, TIMEOUT_MS);
            if (sample.rttMs > 0 && sample.rttMs < best) {
              best = sample.rttMs;
              tao = sample.tao;
            }
          }
        } catch {
          // Keep whatever was learnt before it failed.
        }
        if (best >= all[index].rttMs) continue;
        all[index] = toPingResult(anchor, best, tao, tao ? undefined : noiseFloor());
        stale = true;
        if (performance.now() - lastEstimateAt >= ESTIMATE_GAP_MS) opts.onReply(all[index], all, recompute());
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    if (stale) recompute();
  };

  try {
    opts.onStage("scouts");
    await ask(pickSpread(remaining, SCOUTS));
    let guess = current();
    if (guess) await ask(pickRegional(remaining, guess.center));
    opts.onStage("nearby");
    for (const count of NEAR_ROUNDS) {
      guess = current();
      if (guess) await ask(pickNear(remaining, succeeded, guess.center, count));
    }
    guess = current();
    if (guess) await ask(pickNear(opts.anchors.filter((a) => a.trial), [], guess.center, TRIALS));
    if (all.length > 0 && (onMobileData() || middle(spreads) > JUMPY_MS)) {
      opts.onStage("steady");
      await steady();
    }
    opts.onStage("refine");
    await refine();
  } finally {
    workerTimer?.terminate();
  }
  return { results: all, estimate: current() };
}
