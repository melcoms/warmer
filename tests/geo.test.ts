import { expect, test } from "vitest";
import { decodeBase64, haversineKm, MAX_SURFACE_KM, toLatLon, toVec } from "../src/geo.ts";
import { median, weightedMedian } from "../src/stats.ts";
import { PLACES } from "./made-up.ts";

const LONDON = { lat: 51.5074, lon: -0.1278 };
const PARIS = { lat: 48.8566, lon: 2.3522 };

test("measures distances over the surface", () => {
  expect(haversineKm(LONDON, PARIS)).toBeCloseTo(344, 0);
  expect(haversineKm(PARIS, LONDON)).toBe(haversineKm(LONDON, PARIS));
  expect(haversineKm(PARIS, PARIS)).toBe(0);
});

test("takes the short way across the date line", () => {
  expect(haversineKm({ lat: 0, lon: 179.5 }, { lat: 0, lon: -179.5 })).toBeCloseTo(111, 0);
});

test("knows the furthest two places can be apart", () => {
  expect(haversineKm({ lat: 90, lon: 0 }, { lat: -90, lon: 0 })).toBeCloseTo(MAX_SURFACE_KM, 6);
  expect(haversineKm({ lat: 10, lon: 20 }, { lat: -10, lon: -160 })).toBeCloseTo(MAX_SURFACE_KM, 3);
});

test("turns places into vectors and back", () => {
  for (const place of Object.values(PLACES)) {
    const { lat, lon } = toLatLon(toVec(place));
    expect(lat).toBeCloseTo(place.lat, 9);
    expect(lon).toBeCloseTo(place.lon, 9);
  }
});

test("decodes base64", () => {
  expect([...decodeBase64("AAH/")]).toEqual([0, 1, 255]);
});

test("finds the middle value", () => {
  expect(median([5, 1, 3])).toBe(3);
  expect(median([4, 1, 3, 2])).toBe(2.5);
});

test("lets some values count for more", () => {
  const values = (weights: number[]) => weights.map((weight, value) => ({ value, weight }));
  expect(weightedMedian(values([1, 1, 1]))).toBe(1);
  expect(weightedMedian(values([1, 1, 5]))).toBe(2);
  expect(weightedMedian(values([0, 0, 1]))).toBe(2);
  expect(weightedMedian([])).toBe(0);
});
