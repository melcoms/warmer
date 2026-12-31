// Plays the measuring part of a game against made-up servers.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SERVERS } from "../src/data/servers.ts";
import { haversineKm } from "../src/geo.ts";
import { Chooser, PLANNED, SAME_PLACE_KM, STEPS } from "../src/probe/choose.ts";
import { run, type Stage } from "../src/probe/index.ts";
import type { Job, Timings } from "../src/probe/timing.ts";
import type { Anchor, LatLon } from "../src/types.ts";
import { makeServer, PLACES, replyMs } from "./made-up.ts";

/** Answers in place of the servers. Each test sets its own. */
let answer: (job: Job) => Promise<Timings>;
let stopped = 0;
vi.mock("../src/probe/stopwatch.ts", () => ({
  Stopwatch: class {
    time = (job: Job) => answer(job);
    stop = () => void stopped++;
  },
}));

const byUrl = new Map(SERVERS.map((s) => [s.url, s]));
const reply = (ms: number, count: number): Timings => ({ replies: Array(count).fill({ ms, exact: true }) });

/** Every server answers as if the player were here. */
const playerAt = (at: LatLon) => async ({ url, count }: Job) => reply(replyMs(at, byUrl.get(url)!), count);

async function play(anchors = SERVERS) {
  const stages: Stage[] = [];
  const onReply = vi.fn();
  const outcome = await run({ anchors, onStage: (stage) => stages.push(stage), onReply });
  return { ...outcome, stages, onReply };
}

beforeEach(() => {
  stopped = 0;
});

describe("choosing servers", () => {
  const near = (servers: Anchor[], count: number, answered: Anchor[] = []) =>
    new Chooser(servers).near(PLACES.tokyo, count, answered);

  test("asks around the world first, and only big companies", () => {
    const world = new Chooser(SERVERS).world();
    expect(world).toHaveLength(STEPS.world);
    expect(world.some((s) => s.lat < -20)).toBe(true);
    expect(world.some((s) => s.lon < -60)).toBe(true);
    expect(world.some((s) => s.lon > 100)).toBe(true);
    const big = /^(aws|azure|oracle|vultr|linode|digitalocean|ovh|scaleway|hetzner|exoscale)$/;
    for (const { provider } of world) expect(provider).toMatch(big);
  });

  test("then only in the player's region", () => {
    const chooser = new Chooser(SERVERS);
    chooser.world();
    const region = chooser.region(PLACES.nairobi);
    expect(region.length).toBeGreaterThan(0);
    for (const s of region) expect(haversineKm(s, PLACES.nairobi)).toBeLessThan(4500);
  });

  test("never asks a server twice, and keeps those on trial apart", () => {
    for (const player of Object.values(PLACES)) {
      const chooser = new Chooser(SERVERS);
      const asked = [...chooser.world(), ...chooser.region(player)];
      for (const count of STEPS.near) asked.push(...chooser.near(player, count, asked));
      expect(new Set(asked).size).toBe(asked.length);
      expect(asked.some((s) => s.trial)).toBe(false);
      expect(chooser.trial(player).every((s) => s.trial)).toBe(true);
      expect(asked.length + STEPS.trial).toBeLessThanOrEqual(PLANNED);
    }
  });

  test("stops when every place in the region has been asked", () => {
    const servers = Array.from({ length: 30 }, (_, i) => makeServer(`${i}`, i % 2 ? PLACES.tokyo : PLACES.auckland));
    expect(new Chooser(servers).region(PLACES.tokyo)).toHaveLength(1);
  });

  test("asks at most two in one place, counting those that already answered", () => {
    const same = ["a", "b", "c", "d"].map((id) => makeServer(id, PLACES.tokyo));
    const elsewhere = makeServer("e", PLACES.mumbai);
    expect(near([...same, elsewhere], 4)).toEqual([same[0], same[1], elsewhere]);
    expect(near([...same, elsewhere], 4, [makeServer("before", PLACES.tokyo)])).toEqual([same[0], elsewhere]);
    for (const player of Object.values(PLACES)) {
      const chosen = new Chooser(SERVERS).near(player, 24, []);
      for (const s of chosen) expect(chosen.filter((o) => haversineKm(o, s) < SAME_PLACE_KM).length).toBeLessThanOrEqual(2);
    }
  });

  test("prefers another company for the second one", () => {
    const [first, again] = ["a1", "a2"].map((id) => makeServer(id, PLACES.tokyo, { provider: "a" }));
    const other = makeServer("b", { lat: PLACES.tokyo.lat + 0.1, lon: PLACES.tokyo.lon });
    expect(near([first, again, other], 2)).toEqual([first, other]);
    expect(near([first, again], 2)).toEqual([first, again]); // better than nothing
  });

  test("prefers a server whose place is known", () => {
    const vague = makeServer("vague", PLACES.tokyo, { uncertaintyKm: 1000 });
    const exact = makeServer("exact", { lat: PLACES.tokyo.lat + 2, lon: PLACES.tokyo.lon });
    expect(near([vague, exact], 1)).toEqual([exact]);
  });
});

describe("a measurement", () => {
  test("closes in on the player", async () => {
    answer = playerAt(PLACES.mumbai);
    const { estimate, results, stages, onReply } = await play();
    expect(haversineKm(estimate!.center, PLACES.mumbai)).toBeLessThan(250);
    expect(stages).toEqual(["scouts", "nearby", "refine"]);
    expect(results.length).toBeLessThanOrEqual(PLANNED);
    expect(onReply).toHaveBeenCalledTimes(results.length);
    expect(stopped).toBe(1);
  });

  test("times servers on trial, but keeps them out of the guess", async () => {
    answer = playerAt(PLACES.mumbai);
    const { estimate, results } = await play();
    expect(results.some((r) => r.anchor.trial)).toBe(true);
    expect(estimate!.replies.some((r) => r.anchor.trial)).toBe(false);
  });

  test("asks near servers more often than far ones", async () => {
    const asked = new Map<string, number>();
    answer = async (job) => {
      asked.set(job.url, (asked.get(job.url) ?? 0) + job.count);
      return playerAt(PLACES.helsinki)(job);
    };
    const { results } = await play();
    const timesAsked = (test: (ms: number) => boolean) =>
      results.filter((r) => test(r.rttMs)).map((r) => asked.get(r.anchor.url)!);
    expect(Math.max(...timesAsked((ms) => ms > 200))).toBe(3); // one to connect, and two that count
    expect(Math.min(...timesAsked((ms) => ms < 80))).toBeGreaterThanOrEqual(8);
  });

  test("keeps the fastest reply", async () => {
    answer = async ({ url, count }) => {
      const ms = replyMs(PLACES.denver, byUrl.get(url)!);
      return { replies: Array.from({ length: count }, (_, i) => ({ ms: ms + ((i + 1) % count) * 3, exact: true })) };
    };
    const { results } = await play();
    for (const { anchor, rttMs } of results) expect(rttMs).toBeCloseTo(replyMs(PLACES.denver, anchor), 9);
  });

  test("carries on when some servers don't answer", async () => {
    const isDown = (url: string) => url.length % 3 === 0;
    answer = async (job) => {
      if (isDown(job.url)) throw new Error("No answer");
      return playerAt(PLACES.sydney)(job);
    };
    const { estimate, results } = await play();
    expect(results.some((r) => isDown(r.anchor.url))).toBe(false);
    expect(haversineKm(estimate!.center, PLACES.sydney)).toBeLessThan(500);
  });

  test("ends without a guess if nobody answers", async () => {
    answer = async () => Promise.reject(new Error("Offline"));
    expect(await play()).toMatchObject({ results: [], estimate: null, stages: ["scouts"] });
    expect(stopped).toBe(1);
  });

  test("times everything again on a jumpy connection", async () => {
    answer = async ({ url, count }) => {
      const ms = replyMs(PLACES.tokyo, byUrl.get(url)!);
      return { replies: Array.from({ length: count }, (_, i) => ({ ms: ms + (i === 0 ? 0 : 30), exact: true })) };
    };
    expect((await play()).stages).toEqual(["scouts", "nearby", "steady", "refine"]);
  });

  describe("on mobile data", () => {
    beforeEach(() => vi.stubGlobal("navigator", { connection: { type: "cellular" } }));
    afterEach(() => vi.unstubAllGlobals());

    test("does so as well, even if it looks steady", async () => {
      answer = playerAt(PLACES.tokyo);
      expect((await play()).stages).toContain("steady");
    });
  });

  test("times six servers at once, and no more", async () => {
    let open = 0;
    let most = 0;
    answer = async (job) => {
      most = Math.max(most, ++open);
      await Promise.resolve();
      open--;
      return playerAt(PLACES.saoPaulo)(job);
    };
    await play();
    expect(most).toBe(6);
  });
});
