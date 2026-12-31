import { expect, test } from "vitest";
import { warmth } from "../src/game/round.ts";
import { heatColor } from "../src/globe/colors.ts";

test("warmth goes from hot nearby to cold far away", () => {
  expect(warmth(0)).toBe(1);
  expect(warmth(60)).toBe(1);
  expect(warmth(5000)).toBe(0);
  expect(warmth(20_000)).toBe(0);
  const steps = [60, 200, 600, 1500, 4000].map((km) => warmth(km));
  expect(steps).toEqual([...steps].sort((a, b) => b - a));
  expect(new Set(steps).size).toBe(steps.length);
});

test("each warmth has its color", () => {
  expect(heatColor(0)).toBe("111, 180, 255");
  expect(heatColor(0.5)).toBe("243, 209, 154");
  expect(heatColor(1)).toBe("255, 138, 76");
  expect(heatColor(-1)).toBe(heatColor(0));
  expect(heatColor(2)).toBe(heatColor(1));
});
