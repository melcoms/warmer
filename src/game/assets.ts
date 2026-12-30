// Everything the game loads: maps, cables, and what past games taught it.
import { findCity } from "../data/cities.ts";
import { createMask, type LandFile, type LandMask } from "../land.ts";
import { createLearner } from "../learn/learner.ts";
import type { LearnedRoute } from "../learn/routes.ts";
import { setLearner } from "../locate/calibrate.ts";
import { decodePeople, setLand, setPeople, warmPrior } from "../locate/prior.ts";
import { $ } from "../ui/dom.ts";
import { globe } from "../ui/scene.ts";

/** Routes learned from past games. Empty until they've loaded. */
export let learned: LearnedRoute[] = [];
/** Land, for drawing. Null until it has loaded. */
export let land: LandMask | null = null;

async function load<T>(path: string, cache?: RequestCache): Promise<T> {
  const response = await fetch(path, { cache });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
}

async function loadLand(): Promise<void> {
  const file = await load<LandFile>("/data/land.json");
  land = createMask(file.land);
  globe.setLand(land);
  setLand(createMask(file.coast));
}

async function loadPeople(): Promise<void> {
  setPeople(decodePeople(await load("/data/people.json")));
}

async function loadCables(): Promise<void> {
  const file = await load<{ cables: { lines: number[][] }[] }>("/data/cables.json");
  globe.cables.set(file.cables);
}

async function loadLearned(): Promise<void> {
  learned = await load<LearnedRoute[]>("/api/learned", "no-store");
  setLearner(createLearner(learned));
  const cities = [...new Set(learned.map(([city]) => city))].map(findCity).filter((c) => c !== undefined);
  globe.known.set(cities);
  if (cities.length === 0) return;
  $("known").textContent =
    cities.length === 1
      ? "Warmer has learned one city so far. It glows on the globe."
      : `Warmer has learned ${cities.length} cities so far. They glow on the globe.`;
}

/** Settles once everything has loaded or failed. It's all optional: without a file, the guess just gets a little worse. */
export const ready: Promise<void> = Promise.allSettled([loadLand(), loadPeople(), loadCables(), loadLearned()]).then((loads) => {
  for (const l of loads) if (l.status === "rejected") console.warn("Carrying on without:", l.reason);
  warmPrior();
});

export const loadMystery = (): Promise<string[]> => load("/data/mystery.json");
