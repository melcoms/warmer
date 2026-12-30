// Measures how long servers take to answer this browser, closing in on the player as it goes.
import { haversineKm } from "../geo.ts";
import { estimate, toPingResult } from "../locate/estimate.ts";
import type { Anchor, Estimate, PingResult } from "../types.ts";
import { Chooser, SAME_PLACE_KM, STEPS } from "./choose.ts";
import { Stopwatch } from "./stopwatch.ts";
import type { Timings } from "./timing.ts";

/** Servers timed at the same time. More would get in each other's way. */
const AT_ONCE = 6;
/** Every server gets this many timed requests. One that isn't far gets more, and a near one more still. */
const FIRST_LOOK = 2;
const NOT_FAR = { ms: 180, more: 2 };
const NEAR = { ms: 80, more: 3 };
/** On a slow connection, near and far are judged from the fastest server so far, ms. */
const NOT_FAR_FROM_BEST_MS = 150;
const NEAR_FROM_BEST_MS = 50;
/** The servers that matter most are timed again at the end, one at a time. */
const FINAL = { servers: 8, count: 4 };
/** On a jumpy connection every server that counts is timed again, well after the first go. */
const AGAIN = 4;
/** A connection is jumpy if the middle reply typically takes this much longer than the fastest, ms. */
const JUMPY_MS = 6;
/** Guesses on the way are made at most this often, ms. */
const GUESS_EVERY_MS = 120;

export type Stage = "scouts" | "nearby" | "refine" | "steady";

export interface RunOptions {
  anchors: Anchor[];
  onStage(stage: Stage): void;
  /** A server answered, or answered faster than before. */
  onReply(result: PingResult, all: PingResult[], interim: Estimate): void;
}

const middle = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;

/** Phones on mobile data say so in some browsers. */
const onMobileData = () => (navigator as Navigator & { connection?: { type?: string } }).connection?.type === "cellular";

/** Runs `work` on every item, a few at a time. */
async function forEach<T>(items: T[], atOnce: number, work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  const takeTurns = async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
  };
  await Promise.all(Array.from({ length: atOnce }, takeTurns));
}

class Measurement {
  readonly results = new Map<string, PingResult>();
  guess: Estimate | null = null;
  private stopwatch = new Stopwatch();
  private guessedAt = -Infinity;
  /** How much each server's replies varied, ms. */
  private spreads: number[] = [];

  constructor(private onReply: RunOptions["onReply"]) {}

  get all(): PingResult[] {
    return [...this.results.values()];
  }
  get counted(): PingResult[] {
    return this.all.filter((r) => !r.anchor.trial);
  }
  get isJumpy(): boolean {
    return onMobileData() || middle(this.spreads) > JUMPY_MS;
  }

  /** Times servers that haven't been asked before. */
  async ask(servers: Anchor[]): Promise<void> {
    await forEach(servers, AT_ONCE, async (server) => {
      const seen: number[] = [];
      const time = async (count: number) => {
        const timings = await this.stopwatch.time({ url: server.url, count });
        seen.push(...timings.replies.map((r) => r.ms));
        this.keep(server, timings);
      };
      try {
        // The first request also sets up the connection, so its time means nothing.
        await this.stopwatch.time({ url: server.url, count: 1 });
        await time(FIRST_LOOK);
        const best = Math.min(...this.all.map((r) => r.rttMs));
        const fastest = () => Math.min(...seen);
        if (fastest() < Math.max(NOT_FAR.ms, best + NOT_FAR_FROM_BEST_MS)) await time(NOT_FAR.more);
        if (fastest() < Math.max(NEAR.ms, best + NEAR_FROM_BEST_MS)) await time(NEAR.more);
      } catch {
        // Offline, blocked or too slow. Whatever was measured before that still counts.
      }
      if (seen.length > 1) this.spreads.push(middle(seen) - Math.min(...seen));
    });
    this.updateGuess();
  }

  /** Times servers again that have already answered. */
  async askAgain(replies: PingResult[], count: number, atOnce: number): Promise<void> {
    await forEach(replies, atOnce, async ({ anchor }) => {
      try {
        this.keep(anchor, await this.stopwatch.time({ url: anchor.url, count }));
      } catch {
        // The earlier time stands.
      }
    });
    this.updateGuess();
  }

  /** Keeps a server's fastest reply. Delays only ever add time, so the fastest is the truest. */
  private keep(server: Anchor, { replies, coarseMs }: Timings): void {
    if (replies.length === 0) return;
    const fastest = replies.reduce((a, b) => (b.ms < a.ms ? b : a));
    const before = this.results.get(server.id);
    if (before && before.rttMs <= fastest.ms) return;
    const result = toPingResult(server, fastest.ms, fastest.exact, coarseMs);
    this.results.set(server.id, result);
    if (!this.guess || performance.now() - this.guessedAt >= GUESS_EVERY_MS) this.updateGuess();
    if (this.guess) this.onReply(result, this.all, this.guess);
  }

  private updateGuess(): void {
    const replies = this.counted;
    if (replies.length === 0) return;
    this.guess = estimate(replies, true);
    this.guessedAt = performance.now();
  }

  /** The servers that decide the answer: the quickest, then the closest to the guess, from different places first. */
  decisive(): PingResult[] {
    const { guess } = this;
    if (!guess) return [];
    const quickest = [...guess.replies].sort((a, b) => a.rttMs - b.rttMs);
    const nearest = [...guess.replies].sort((a, b) => haversineKm(a.anchor, guess.center) - haversineKm(b.anchor, guess.center));
    const chosen = new Set<PingResult>();
    const isNewPlace = (r: PingResult) => [...chosen].every((c) => haversineKm(c.anchor, r.anchor) >= SAME_PLACE_KM);
    for (const r of quickest) if (chosen.size < FINAL.servers / 2 && isNewPlace(r)) chosen.add(r);
    for (const r of nearest) if (chosen.size < FINAL.servers && isNewPlace(r)) chosen.add(r);
    for (const r of quickest) if (chosen.size < FINAL.servers) chosen.add(r);
    return [...chosen];
  }

  stop(): void {
    this.stopwatch.stop();
  }
}

/** One full measurement: every reply, and the final guess, or null if nobody answered. */
export async function run({ anchors, onStage, onReply }: RunOptions): Promise<{ results: PingResult[]; estimate: Estimate | null }> {
  const servers = new Chooser(anchors);
  const measuring = new Measurement(onReply);
  try {
    onStage("scouts");
    await measuring.ask(servers.world());
    if (!measuring.guess) return { results: [], estimate: null };
    await measuring.ask(servers.region(measuring.guess.center));
    onStage("nearby");
    for (const count of STEPS.near) {
      const answered = measuring.all.map((r) => r.anchor);
      await measuring.ask(servers.near(measuring.guess.center, count, answered));
    }
    await measuring.ask(servers.trial(measuring.guess.center));
    if (measuring.isJumpy) {
      onStage("steady");
      await measuring.askAgain(measuring.counted, AGAIN, AT_ONCE);
    }
    onStage("refine");
    await measuring.askAgain(measuring.decisive(), FINAL.count, 1);
  } finally {
    measuring.stop();
  }
  return { results: measuring.all, estimate: estimate(measuring.counted) };
}
