// Times requests to one server. Runs in a worker where possible, and on the page otherwise.

const TIMEOUT_MS = 6000;
/** A clock that moves in steps at least this big can't time a single reply. */
const COARSE_STEP_MS = 5;
const CLOCK_CHECK_MS = 250;
/** Room for the records of every request in a few games. Browsers keep only 250 unless asked. */
const RECORDS = 5000;

export interface Job {
  url: string;
  /** How many requests to time. */
  count: number;
}
export interface Timing {
  ms: number;
  /** The browser gave the exact time between asking and the first byte. Otherwise some of its own work is included. */
  exact: boolean;
}
export interface Timings {
  /** One for each request that was answered. */
  replies: Timing[];
  /** Size of the clock's steps if they're too big to ignore, ms. */
  coarseMs?: number;
}

/** Some browsers blur the clock for privacy, so that it moves in steps of up to 100 ms. Watches it to find out. */
function measureClockStep(): number {
  const start = performance.now();
  let last = start;
  let step = Infinity;
  for (let changes = 0; changes < 4 && last - start < CLOCK_CHECK_MS; ) {
    const now = performance.now();
    if (now === last) continue;
    step = Math.min(step, now - last);
    last = now;
    changes++;
  }
  return step;
}
let clockStep: number | undefined;

/** One request, without reading the reply: only its arrival matters. */
async function ask(url: string): Promise<Timing> {
  // A new address each time, so that no reply comes from a cache.
  const address = `${url}${url.includes("?") ? "&" : "?"}r=${Math.random().toString(36).slice(2)}`;
  const start = performance.now();
  await fetch(address, {
    method: "HEAD",
    mode: "no-cors",
    cache: "no-store",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const wall = performance.now() - start;

  // The browser's own record of the request can turn up a moment later.
  let record = performance.getEntriesByName(address)[0] as PerformanceResourceTiming | undefined;
  if (!record) {
    await new Promise((resolve) => setTimeout(resolve));
    record = performance.getEntriesByName(address)[0] as PerformanceResourceTiming | undefined;
  }
  // Servers that don't share their timing leave these at 0.
  if (record && record.requestStart > 0 && record.responseStart > record.requestStart) {
    return { ms: record.responseStart - record.requestStart, exact: true };
  }
  return { ms: record && record.duration > 0 ? Math.min(wall, record.duration) : wall, exact: false };
}

/** Times `count` requests, one after the other on the same connection. Fails if none is answered. */
export async function timeRequests({ url, count }: Job): Promise<Timings> {
  if (clockStep === undefined) {
    clockStep = measureClockStep();
    performance.setResourceTimingBufferSize?.(RECORDS);
  }
  const start = performance.now();
  const replies: Timing[] = [];
  let failure: unknown;
  for (let i = 0; i < count; i++) {
    try {
      replies.push(await ask(url));
    } catch (error) {
      failure = error;
    }
  }
  if (replies.length === 0) throw failure;
  if (clockStep < COARSE_STEP_MS) return { replies: replies.filter((r) => r.ms > 0) };
  // Too coarse for one reply, but the average over several is still useful. The clock can be up to a
  // step behind, so a step is added: a time that's too short could rule out where the player really is.
  const ms = (performance.now() - start + clockStep) / replies.length;
  return { replies: [{ ms, exact: false }], coarseMs: clockStep / replies.length };
}
