// Times requests with a clock and a network that the test controls.
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Job, Timings } from "../src/probe/timing.ts";

const URL_ = "https://server.test/ping";

/** A clock that moves in steps, like the ones browsers blur for privacy. */
class FakeClock {
  constructor(
    private step: number,
    private real: number,
  ) {}
  // Looking at the clock takes a moment, so waiting for it to move works.
  now = () => Math.floor((this.real += 0.05) / this.step) * this.step;
  pass(ms: number): void {
    this.real += ms;
  }
}

type Entry = Partial<PerformanceResourceTiming>;
let requests: { url: string; init: RequestInit }[] = [];

interface Setting {
  step?: number;
  startsAt?: number;
  /** How long each request takes, or null if it fails. */
  tookMs?: (number | null)[];
  record?: Entry;
}

/** Loads the module afresh, because it checks the clock only once. */
async function load({ step = 0.1, startsAt = 1000, tookMs = [40], record }: Setting = {}) {
  const clock = new FakeClock(step, startsAt);
  requests = [];
  vi.stubGlobal("performance", {
    now: clock.now,
    getEntriesByName: () => (record ? [record] : []),
    setResourceTimingBufferSize: vi.fn(),
  });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const ms = tookMs[requests.length % tookMs.length];
    requests.push({ url, init });
    if (ms === null) throw new TypeError("Failed to fetch");
    clock.pass(ms);
    return new Response();
  });
  vi.resetModules();
  return import("../src/probe/timing.ts");
}

describe("timing a server", () => {
  test("times every request", async () => {
    const { timeRequests } = await load({ tookMs: [40, 30, 50] });
    const { replies, coarseMs } = await timeRequests({ url: URL_, count: 3 });
    expect(replies.map((r) => Math.round(r.ms))).toEqual([40, 30, 50]);
    expect(replies.every((r) => !r.exact)).toBe(true);
    expect(coarseMs).toBeUndefined();
  });

  test("never lets a cache answer, and sends nothing about the player", async () => {
    const { timeRequests } = await load();
    await timeRequests({ url: URL_, count: 2 });
    await timeRequests({ url: `${URL_}?a=1`, count: 1 });
    const urls = requests.map((r) => r.url);
    expect(new Set(urls).size).toBe(3);
    expect(urls[0]).toMatch(/\/ping\?r=/);
    expect(urls[2]).toMatch(/\/ping\?a=1&r=/);
    expect(requests[0].init).toMatchObject({ cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" });
  });

  test("uses the browser's exact time if the server shares it", async () => {
    const { timeRequests } = await load({ record: { requestStart: 100, responseStart: 121, duration: 38 } });
    expect(await timeRequests({ url: URL_, count: 1 })).toEqual({ replies: [{ ms: 21, exact: true }], coarseMs: undefined });
  });

  test("otherwise takes the shorter of its own time and the browser's", async () => {
    const { timeRequests } = await load({ record: { requestStart: 0, responseStart: 0, duration: 33 } });
    expect((await timeRequests({ url: URL_, count: 1 })).replies).toEqual([{ ms: 33, exact: false }]);
  });

  test("skips requests that fail, but fails if they all do", async () => {
    const some = await load({ tookMs: [null, 25] });
    expect((await some.timeRequests({ url: URL_, count: 2 })).replies).toHaveLength(1);
    const none = await load({ tookMs: [null] });
    await expect(none.timeRequests({ url: URL_, count: 3 })).rejects.toThrow("Failed to fetch");
  });

  test("with a blurred clock, averages and never comes out too short", async () => {
    // Wherever in a step it starts.
    for (let startsAt = 1000; startsAt < 1100; startsAt += 7) {
      const { timeRequests } = await load({ step: 100, startsAt, tookMs: [31] });
      const { replies, coarseMs } = await timeRequests({ url: URL_, count: 5 });
      expect(replies).toHaveLength(1);
      expect(replies[0].ms).toBeGreaterThanOrEqual(31);
      expect(replies[0].ms).toBeLessThan(31 + 2 * 20 + 1);
      expect(coarseMs).toBeCloseTo(20, 6);
    }
  });
});

describe("the stopwatch", () => {
  const timings = (ms: number): Timings => ({ replies: [{ ms, exact: true }] });
  const onPage = vi.fn<(job: Job) => Promise<Timings>>();

  /** A worker that does nothing by itself. */
  class QuietWorker {
    static latest: QuietWorker;
    sent: (Job & { id: number })[] = [];
    isRunning = true;
    private listeners: Record<string, (event: unknown) => void> = {};
    constructor() {
      QuietWorker.latest = this;
    }
    addEventListener = (type: string, listen: (event: unknown) => void) => void (this.listeners[type] = listen);
    postMessage = (job: Job & { id: number }) => void this.sent.push(job);
    terminate = () => void (this.isRunning = false);
    reply = (data: unknown) => this.listeners.message({ data });
    crash = () => this.listeners.error({});
  }

  async function start(Worker: unknown) {
    vi.stubGlobal("Worker", Worker);
    vi.resetModules();
    vi.doMock("../src/probe/timing.ts", () => ({ timeRequests: onPage }));
    const { Stopwatch } = await import("../src/probe/stopwatch.ts");
    return new Stopwatch();
  }

  beforeEach(() => {
    onPage.mockReset().mockResolvedValue(timings(99));
  });

  test("matches each answer from the worker to its job", async () => {
    const stopwatch = await start(QuietWorker);
    const [first, second] = ["a", "b"].map((url) => stopwatch.time({ url, count: 1 }));
    const { sent, reply } = QuietWorker.latest;
    reply({ id: sent[1].id, timings: timings(2) });
    reply({ id: sent[0].id, timings: timings(1) });
    expect(await first).toEqual(timings(1));
    expect(await second).toEqual(timings(2));
    expect(onPage).not.toHaveBeenCalled();
  });

  test("says so when a server didn't answer", async () => {
    const stopwatch = await start(QuietWorker);
    const job = stopwatch.time({ url: "a", count: 1 });
    QuietWorker.latest.reply({ id: QuietWorker.latest.sent[0].id });
    await expect(job).rejects.toThrow("No answer");
  });

  test("does the work on the page if there's no worker", async () => {
    const stopwatch = await start(
      class {
        constructor() {
          throw new Error("Blocked");
        }
      },
    );
    expect(await stopwatch.time({ url: "a", count: 1 })).toEqual(timings(99));
  });

  test("moves unfinished work to the page if the worker breaks", async () => {
    const stopwatch = await start(QuietWorker);
    const job = stopwatch.time({ url: "a", count: 1 });
    QuietWorker.latest.crash();
    expect(await job).toEqual(timings(99));
    expect(QuietWorker.latest.isRunning).toBe(false);
    expect(await stopwatch.time({ url: "b", count: 1 })).toEqual(timings(99));
  });
});
