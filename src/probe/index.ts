// Times real requests from this browser to each server, narrowing in on the visitor as it goes.
// Adapted from Roughly Here (MIT, licence in worker.ts).
import { haversineKm } from "../geo.ts";
import { estimate } from "../locate/estimate.ts";
import { toPingResult } from "../locate/model.ts";
import type { Anchor, Estimate, PingResult } from "../types.ts";
import { NEAR_ROUNDS, pickNear, pickRegional, pickSpread, SAME_PLACE_KM, SCOUTS, TRIALS } from "./plan.ts";
import { FAR_MS, inferQuantum, middle, NEAR_MS, probe, type ProbeOutcome } from "./sample.ts";
import { createWorkerTimer, timeOnce, TIMEOUT_MS } from "./timer.ts";

const CONCURRENCY = 6;

/** Second round: the nearest servers set the answer, so they are timed again, one at a time. */
const REFINE_SERVERS = 8;

const REFINE_SAMPLES = 4;

/** On a jumpy connection every server that counts is timed again this many times, well after the first go. */
const STEADY_SAMPLES = 4;

/** A connection is jumpy if a typical reply takes this much longer than the same server's fastest, ms. */
const JUMPY_MS = 6;

const ESTIMATE_GAP_MS = 120;
export type Stage = "scouts" | "nearby" | "refine" | "steady";

export interface RunOptions {
  anchors: Anchor[];
  onStage(stage: Stage): void;
  /** A server answered, or answered faster than before. */
  onReply(result: PingResult, all: PingResult[], interim: Estimate): void;
}

/** Phones on mobile data say so in some browsers. */
const onMobileData = () => (navigator as Navigator & { connection?: { type?: string } }).connection?.type === "cellular";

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
