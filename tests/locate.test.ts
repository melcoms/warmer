// Finds made-up players from made-up reply times.
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { haversineKm, MAX_FIBER_KM_PER_MS, MAX_SURFACE_KM } from "../src/geo.ts";
import { createMask, type LandFile } from "../src/land.ts";
import { estimate, toPingResult } from "../src/locate/estimate.ts";
import { Fitter } from "../src/locate/fit.ts";
import { likelihoodBefore, setLand, setLearner, setLights, type LightsFile } from "../src/locate/world.ts";
import type { Anchor, LatLon } from "../src/types.ts";
import { makeServer, PLACES, repliesFrom, replyMs, serversFor } from "./made-up.ts";

const load = <T>(name: string): T => JSON.parse(readFileSync(`public/data/${name}.json`, "utf8"));

const playFrom = (player: LatLon, route?: Parameters<typeof replyMs>[2]) => repliesFrom(player, serversFor(player), route);

beforeAll(() => {
  setLand(createMask(load<LandFile>("land").coast));
  setLights(load<LightsFile>("people"));
});
// Servers are chosen at random. This way they're the same every time.
beforeEach(() => void vi.spyOn(Math, "random").mockReturnValue(0.5));
afterEach(() => setLearner(null));

describe("the limit that light sets", () => {
  test("is as far as a reply could have come", () => {
    const server = makeServer("a", PLACES.tokyo, { uncertaintyKm: 30 });
    expect(toPingResult(server, 10).maxKm).toBeCloseTo(5 * MAX_FIBER_KM_PER_MS + 30, 6);
  });

  test("never goes past the far side of the world", () => {
    expect(toPingResult(makeServer("a", PLACES.tokyo), 5000).maxKm).toBe(MAX_SURFACE_KM);
  });
});

describe("before any server has answered", () => {
  test("land is likelier than sea, and a city likelier than a desert", () => {
    const [city, desert, sea] = [PLACES.tokyo, { lat: 23, lon: 5 }, { lat: 23, lon: -45 }].map(likelihoodBefore);
    expect(city).toBeGreaterThan(desert);
    expect(desert).toBeGreaterThan(sea);
  });

  test("places toward the poles are less likely", () => {
    expect(likelihoodBefore({ lat: 0, lon: -140 })).toBeGreaterThan(likelihoodBefore({ lat: -65, lon: -140 }));
  });
});

describe("how well a place explains the replies", () => {
  const servers = [PLACES.tokyo, PLACES.sydney, PLACES.mumbai, PLACES.auckland].map((at, i) => makeServer(`${i}`, at));
  const player = { lat: 1.35, lon: 103.8 };

  test("the real place fits better than one far away", () => {
    const fitter = new Fitter(repliesFrom(player, servers));
    expect(fitter.at(player, 10).score).toBeGreaterThan(fitter.at({ lat: 20, lon: 122 }, 10).score);
  });

  test("a place that light couldn't have reached is impossible", () => {
    const fitter = new Fitter([toPingResult(servers[0], 5)]);
    expect(fitter.at(PLACES.sydney, 10).score).toBe(-Infinity);
    expect(fitter.at(PLACES.tokyo, 10).score).toBeGreaterThan(-Infinity);
  });

  test("a slow connection adds to the delay, not to the distance", () => {
    const delay = (delayMs: number) => new Fitter(playFrom(player, { delayMs })).at(player, 10).delayMs;
    expect(delay(45) - delay(10)).toBeGreaterThan(20);
  });
});

describe("the guess", () => {
  test.each(Object.entries(PLACES))("finds a player in %s", (_name, player) => {
    const { center, radiusKm, heatAt, ruledOut } = estimate(playFrom(player));
    // Where servers are far away, being inside the circle is all that can be asked.
    expect(haversineKm(center, player)).toBeLessThan(Math.max(250, radiusKm));
    expect(radiusKm).toBeLessThan(1000);
    expect(heatAt(player)).toBeGreaterThan(0);
    expect(ruledOut).toBeGreaterThan(0.5);
    expect(ruledOut).toBeLessThan(1);
  });

  test("is still good on a slow connection", () => {
    const { center, delayMs } = estimate(playFrom(PLACES.denver, { delayMs: 45 }));
    expect(haversineKm(center, PLACES.denver)).toBeLessThan(250);
    expect(delayMs).toBeGreaterThan(25);
  });

  test("never lies where light couldn't have reached", () => {
    const replies = playFrom(PLACES.nairobi, { delayMs: 1, stretch: 1.02 });
    const { center, heatAt } = estimate(replies);
    for (const { anchor, maxKm } of replies) expect(haversineKm(center, anchor)).toBeLessThan(maxKm + 50);
    expect(heatAt(PLACES.auckland)).toBe(-1);
  });

  test("works with a single reply", () => {
    const { center, radiusKm, replies } = estimate([toPingResult(makeServer("a", PLACES.helsinki), 12)]);
    expect(haversineKm(center, PLACES.helsinki)).toBeLessThan(6 * MAX_FIBER_KM_PER_MS);
    expect(radiusKm).toBeGreaterThan(0);
    expect(replies).toHaveLength(1);
  });

  test("the quick version agrees roughly with the full one", () => {
    const replies = playFrom(PLACES.saoPaulo);
    expect(haversineKm(estimate(replies, true).center, estimate(replies).center)).toBeLessThan(500);
  });

  test("leaves out a server that something nearby answered for", () => {
    const impostor = toPingResult(makeServer("impostor", PLACES.auckland), 2);
    const real = playFrom(PLACES.helsinki);
    const { center, replies } = estimate([...real, impostor]);
    expect(replies.map((r) => r.anchor.id)).not.toContain("impostor");
    expect(replies).toHaveLength(real.length);
    expect(haversineKm(center, PLACES.helsinki)).toBeLessThan(250);
  });

  test("gets better once a detour has been learned", () => {
    // Everything west of here takes a detour of about 2,000 km.
    const player = PLACES.ulaanbaatar;
    const isWest = (s: Anchor) => s.lon < player.lon;
    const replies = serversFor(player).map((s) => toPingResult(s, replyMs(player, s) + (isWest(s) ? 26 : 0)));
    const before = haversineKm(estimate(replies).center, player);
    setLearner((servers) => () => ({
      km: Float64Array.from(servers, (s) => (isWest(s) ? 2000 : 0)),
      trust: new Float64Array(servers.length),
    }));
    expect(haversineKm(estimate(replies).center, player)).toBeLessThan(before - 100);
  });
});
