import { describe, expect, test } from "vitest";
import { findCity } from "../src/data/cities.ts";
import { haversineKm } from "../src/geo.ts";
import { createLearner } from "../src/learn/learner.ts";
import { matchCity } from "../src/learn/match.ts";
import { extraDistances, isImpossible, type LearnedRoute, MS_PER_KM, STRETCH, type Times } from "../src/learn/routes.ts";
import { strangestRoute } from "../src/learn/strangest.ts";
import type { Anchor, LatLon } from "../src/types.ts";
import { makeServer, PLACES, timesFrom } from "./made-up.ts";

const NAIROBI = findCity("Nairobi, Kenya")!;
const HELSINKI = findCity("Helsinki, Finland")!;

/** Servers all over the world, on a grid. */
const GRID: Anchor[] = [-40, -15, 10, 35, 60].flatMap((lat) =>
  [-150, -110, -70, -30, 10, 50, 90, 130].map((lon) => makeServer(`${lat},${lon}`, { lat, lon })),
);

/** Times exactly as long as Warmer expects, plus what each route takes extra, in km. */
function expectedTimes(from: LatLon, servers: Anchor[], delayMs: number, extraKm: (s: Anchor) => number = () => 0): Times {
  return Object.fromEntries(
    servers.map((s) => {
      const km = haversineKm(from, s);
      return [s.id, delayMs + STRETCH * MS_PER_KM * (km + 0.2 * Math.min(km, 3000) + extraKm(s))];
    }),
  );
}

describe("an impossible city", () => {
  test("is one that light couldn't have answered from", () => {
    const times = timesFrom(PLACES.tokyo, GRID);
    expect(isImpossible(PLACES.tokyo, GRID, times)).toBe(false);
    expect(isImpossible(PLACES.saoPaulo, GRID, times)).toBe(true);
  });

  test("allows for players outside the city, and servers that aren't quite where we think", () => {
    const away = { lat: PLACES.tokyo.lat + 2, lon: PLACES.tokyo.lon }; // 222 km
    const times = { a: 0.1 };
    expect(isImpossible(away, [makeServer("a", PLACES.tokyo)], times)).toBe(true);
    expect(isImpossible(away, [makeServer("a", PLACES.tokyo, { uncertaintyKm: 80 })], times)).toBe(false);
  });
});

describe("what a game teaches", () => {
  test("nothing, if every reply took as long as expected", () => {
    const extra = extraDistances(NAIROBI, GRID, expectedTimes(NAIROBI, GRID, 25));
    for (const km of extra.values()) expect(km).toBeCloseTo(0, 6);
  });

  test("which route is longer, whatever the player's own delay", () => {
    for (const delayMs of [0, 15, 90]) {
      const extra = extraDistances(NAIROBI, GRID, expectedTimes(NAIROBI, GRID, delayMs, (s) => (s.id === "35,10" ? 2000 : 0)));
      expect(extra.get("35,10")).toBeCloseTo(2000, 6);
      expect(extra.get("35,50")).toBeCloseTo(0, 6);
    }
  });

  test("stays within reason", () => {
    const times = expectedTimes(NAIROBI, GRID, 20);
    times["10,50"] = 0.1;
    times["60,10"] = 5000;
    const extra = extraDistances(NAIROBI, GRID, times);
    expect(extra.get("10,50")).toBeCloseTo(-0.4 * haversineKm(NAIROBI, { lat: 10, lon: 50 }), 6);
    expect(extra.get("60,10")).toBe(10_000);
  });

  test("servers on trial are learned about, but don't change the others", () => {
    const trial = Array.from({ length: 60 }, (_, i) => makeServer(`trial${i}`, { lat: i / 2, lon: 20 }, { trial: true }));
    const all = [...GRID, ...trial];
    const extra = extraDistances(NAIROBI, all, expectedTimes(NAIROBI, all, 20, (s) => (s.trial ? 3000 : 0)));
    expect(extra.get("35,10")).toBeCloseTo(0, 6);
    expect(extra.get("trial0")).toBeCloseTo(3000, 6);
  });
});

describe("using what was learned", () => {
  const [near, other] = [makeServer("near", PLACES.mumbai), makeServer("other", PLACES.tokyo)];
  const learn = (...routes: LearnedRoute[]) => createLearner(routes)([near, other]);

  test("trust grows with games", () => {
    const at = (games: number) => learn(["Nairobi, Kenya", "near", 1000, games, 1])(NAIROBI)!;
    expect(at(3).trust[0]).toBeCloseTo(3 / 4.5, 9);
    expect(at(30).trust[0]).toBeGreaterThan(at(3).trust[0]);
    expect(at(3).km[0]).toBeCloseTo(1000 * at(3).trust[0], 9);
    expect(at(3).trust[1]).toBe(0); // nothing is known about the other server
  });

  test("games on other providers count for less", () => {
    const same = learn(["Nairobi, Kenya", "near", 1000, 5, 1])(NAIROBI)!;
    const others = learn(["Nairobi, Kenya", "near", 1000, 5, 0])(NAIROBI)!;
    expect(others.trust[0]).toBeLessThan(same.trust[0]);
    expect(others.trust[0]).toBeGreaterThan(0);
  });

  test("it fades with distance and stops at 450 km", () => {
    const lesson = learn(["Nairobi, Kenya", "near", 1000, 5, 1]);
    const north = (km: number) => lesson({ lat: NAIROBI.lat + km / 111.2, lon: NAIROBI.lon });
    expect(north(200)!.trust[0]).toBeLessThan(lesson(NAIROBI)!.trust[0]);
    expect(north(460)).toBeNull();
  });

  test("cities that were taken off the list are skipped", () => {
    expect(learn(["Atlantis", "near", 1000, 5, 1])(NAIROBI)).toBeNull();
  });
});

describe("recognizing a city", () => {
  /** A detour for each server that nothing about the map would suggest. */
  const detour = (s: Anchor) => ((GRID.indexOf(s) * 7) % 11) * 300;
  const learned = (sameIsp: 0 | 1, servers = GRID): LearnedRoute[] =>
    servers.map((s) => ["Nairobi, Kenya", s.id, detour(s), 5, sameIsp]);
  const times = expectedTimes(NAIROBI, GRID, 20, detour);

  test("works when the times match earlier games on the same provider", () => {
    expect(matchCity(learned(1), HELSINKI, GRID, times)).toBe(NAIROBI);
  });

  test("needs the same provider", () => {
    expect(matchCity(learned(0), HELSINKI, GRID, times)).toBeUndefined();
  });

  test("needs 25 servers in common, not counting those on trial", () => {
    expect(matchCity(learned(1, GRID.slice(0, 25)), HELSINKI, GRID, times)).toBe(NAIROBI);
    expect(matchCity(learned(1, GRID.slice(0, 24)), HELSINKI, GRID, times)).toBeUndefined();
    const onTrial = GRID.map((s) => ({ ...s, trial: true }));
    expect(matchCity(learned(1), HELSINKI, onTrial, times)).toBeUndefined();
  });

  test("doesn't see a known city in a player from elsewhere", () => {
    const elsewhere = expectedTimes(HELSINKI, GRID, 20, (s) => ((GRID.indexOf(s) * 5) % 7) * 400);
    expect(matchCity(learned(1), HELSINKI, GRID, elsewhere)).toBeUndefined();
  });
});

describe("the strangest route", () => {
  test("is the one with the longest detour", () => {
    const times = expectedTimes(NAIROBI, GRID, 20, (s) => ({ "35,10": 2000, "10,90": 4000 })[s.id] ?? 0);
    const strange = strangestRoute(NAIROBI, GRID, times)!;
    expect(strange.anchor.id).toBe("10,90");
    expect(strange.seemsKm - strange.km).toBeCloseTo(4000, 6);
  });

  test("isn't mentioned if there's nothing strange", () => {
    expect(strangestRoute(NAIROBI, GRID, expectedTimes(NAIROBI, GRID, 20, () => 300))).toBeUndefined();
  });
});
