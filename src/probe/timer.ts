// Times single requests, off the main thread where possible.
// Adapted from Roughly Here (MIT, licence in worker.ts).
import { bust } from "./bust.ts";

export const TIMEOUT_MS = 6000;

function withTimeout(parent: AbortSignal, ms: number): { signal: AbortSignal; done(): void } {
  const ctl = new AbortController();
  if (parent.aborted) {
    ctl.abort(parent.reason);
    return { signal: ctl.signal, done() {} };
  }
  const onAbort = () => ctl.abort(parent.reason);
  parent.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => ctl.abort(), ms);
  return {
    signal: ctl.signal,
    done() {
      clearTimeout(timer);
      parent.removeEventListener("abort", onAbort);
    },
  };
}

export interface TimedSample {
  rttMs: number;
  tao: boolean;
}

interface WorkerTimer {
  timeOnce(url: string, parentSignal: AbortSignal, timeoutMs?: number): Promise<TimedSample>;
  terminate(): void;
}

export function createWorkerTimer(): WorkerTimer | null {
  if (typeof Worker === "undefined") return null;
  try {
    const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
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
          p.reject(new Error("Probe aborted"));
          continue;
        }
        // Transparently retry stranded probes on the main thread if module Worker fails asynchronously.
        timeOnce(p.url, p.parentSignal, p.timeoutMs).then(p.resolve, p.reject);
      }
    };
    worker.addEventListener("message", (ev: MessageEvent<{ id: number; rttMs?: number; tao?: boolean; error?: boolean }>) => {
      const msg = ev.data;
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      entry.cleanup();
      if (msg.error) entry.reject(new Error("Probe failed"));
      else entry.resolve({ rttMs: msg.rttMs ?? NaN, tao: Boolean(msg.tao) });
    });
    worker.addEventListener("error", fallbackAll);
    worker.addEventListener("messageerror", fallbackAll);
    return {
      timeOnce(url, parentSignal, timeoutMs = TIMEOUT_MS) {
        if (parentSignal.aborted) return Promise.reject(new Error("Probe aborted"));
        if (dead) return timeOnce(url, parentSignal, timeoutMs);
        const id = nextId++;
        return new Promise<TimedSample>((resolve, reject) => {
          const onAbort = () => {
            const entry = pending.get(id);
            if (!entry) return;
            pending.delete(id);
            entry.cleanup();
            if (!dead) worker.postMessage({ type: "abort", id });
            reject(new Error("Probe aborted"));
          };
          parentSignal.addEventListener("abort", onAbort, { once: true });
          const cleanup = () => parentSignal.removeEventListener("abort", onAbort);
          pending.set(id, { url, timeoutMs, parentSignal, resolve, reject, cleanup });
          worker.postMessage({ type: "probe", id, url, timeoutMs });
        });
      },
      terminate() {
        if (dead) return;
        try {
          worker.postMessage({ type: "abortAll" });
        } catch {
          // ignore
        }
        killWorker();
        for (const p of pending.values()) {
          p.cleanup();
          p.reject(new Error("Probe worker terminated"));
        }
        pending.clear();
      },
    };
  } catch {
    return null;
  }
}

/** One timed request. Returns round-trip ms and whether exact Timing-Allow-Origin timing was used. */
export async function timeOnce(url: string, parentSignal: AbortSignal, timeoutMs = TIMEOUT_MS): Promise<TimedSample> {
  const full = bust(url);
  const { signal, done } = withTimeout(parentSignal, timeoutMs);
  try {
    const t0 = performance.now();
    // no-cors: we never read the reply, we only need to know when it arrived.
    // HEAD, not GET: avoids ORB/CORB body teardowns that force reconnects on cross-origin responses.
    await fetch(full, {
      method: "HEAD",
      mode: "no-cors",
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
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
