// Checks the lists and maps that everything else relies on.
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { bigCityNear, CITIES, cityKey, findCity, nearestCity } from "../src/data/cities.ts";
import { SERVERS } from "../src/data/servers.ts";
import { decodeBase64, haversineKm } from "../src/geo.ts";
import { createMask, type LandFile } from "../src/land.ts";
import { MIN_SERVERS } from "../src/learn/routes.ts";
import { PLANNED } from "../src/probe/choose.ts";
import { PLACES } from "./made-up.ts";

const load = <T>(name: string): T => JSON.parse(readFileSync(`public/data/${name}.json`, "utf8"));
const isOnEarth = ({ lat, lon }: { lat: number; lon: number }) => Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

test("every city can be found by its key, and only that one", () => {
  expect(new Set(CITIES.map(cityKey)).size).toBe(CITIES.length);
  for (const city of CITIES) expect(findCity(cityKey(city))).toBe(city);
  expect(CITIES.every(isOnEarth)).toBe(true);
});

test("leaves the region out of a key if there is none", () => {
  expect(cityKey({ name: "Tokyo", region: "", country: "Japan", lat: 0, lon: 0 })).toBe("Tokyo, Japan");
  expect(findCity("Atlantis")).toBeUndefined();
});

test("finds the nearest city", () => {
  expect(nearestCity(PLACES.nairobi).city.name).toBe("Nairobi");
  expect(nearestCity(PLACES.nairobi).km).toBeLessThan(20);
});

test("prefers a big city nearby, and settles for the nearest", () => {
  const nearTokyo = { lat: 35.44, lon: 139.64 };
  expect(bigCityNear(nearTokyo, 60).city.name).toBe("Tokyo");
  expect(bigCityNear(nearTokyo, 0).city).toBe(nearestCity(nearTokyo).city);
});

test("every server is complete and listed once", () => {
  expect(new Set(SERVERS.map((s) => s.id)).size).toBe(SERVERS.length);
  expect(new Set(SERVERS.map((s) => s.url)).size).toBe(SERVERS.length);
  for (const server of SERVERS) {
    expect(server.url, server.id).toMatch(/^https:\/\//);
    expect(isOnEarth(server), server.id).toBe(true);
    expect(server.uncertaintyKm, server.id).toBeGreaterThanOrEqual(0);
    expect(server.city && server.provider, server.id).toBeTruthy();
  }
  expect(SERVERS.filter((s) => !s.trial).length).toBeGreaterThan(Math.max(PLANNED, MIN_SERVERS));
});

test("reads one bit for each square, from the south pole up", () => {
  // Two rows of eight squares. Only the first of the lower row and the last of the upper one are land.
  const mask = createMask({ step: 45, cols: 8, rows: 2, bits: btoa(String.fromCharCode(0b00000001, 0b10000000)) });
  expect(mask.isLand(-80, -170)).toBe(true);
  expect(mask.isLand(-80, 170)).toBe(false);
  expect(mask.isLand(-40, 170)).toBe(true);
  expect(mask.isLand(-80, 190)).toBe(true); // all the way around
  expect(mask.isLand(90, 170)).toBe(true); // past the top row
});

test("knows land from sea", () => {
  const { land, coast } = load<LandFile>("land");
  const inland = [PLACES.denver, PLACES.nairobi, { lat: 47, lon: 2.5 }, { lat: -25, lon: 135 }];
  const atSea = [{ lat: 30, lon: -45 }, { lat: 0, lon: -140 }, { lat: -40, lon: 80 }];
  for (const mask of [createMask(land), createMask(coast)]) {
    for (const { lat, lon } of inland) expect(mask.isLand(lat, lon), `${lat}, ${lon}`).toBe(true);
    for (const { lat, lon } of atSea) expect(mask.isLand(lat, lon), `${lat}, ${lon}`).toBe(false);
  }
});

test("no city on the list counts as sea", () => {
  const coast = createMask(load<LandFile>("land").coast);
  const wet = CITIES.filter(({ lat, lon }) => !coast.isLand(lat, lon)).map(cityKey);
  expect(wet.length / CITIES.length, wet.join("; ")).toBeLessThan(0.01);
});

test("every mystery city is on the list, with clues that light could have managed", () => {
  const puzzles = load<string[]>("mystery");
  expect(puzzles.length).toBeGreaterThan(0);
  puzzles.forEach((puzzle, i) => {
    const [key, clues] = JSON.parse(new TextDecoder().decode(decodeBase64(puzzle))) as [string, [string, number, number, number][]];
    // Says which day it is, not which city.
    const city = findCity(key);
    expect(city !== undefined, `day ${i + 1}`).toBe(true);
    expect(clues.length >= 8, `day ${i + 1}`).toBe(true);
    const possible = clues.every(([, lat, lon, ms]) => haversineKm(city!, { lat, lon }) <= (ms / 2) * 205.2 + 100);
    expect(possible, `day ${i + 1}`).toBe(true);
  });
});
