// A round of the main game: each server's speed-of-light limit, the guess, and the real city.
import { toVec, type Vec } from "../../geo.ts";
import type { Estimate, LatLon, PingResult } from "../../types.ts";
import { COLOR } from "../colors.ts";
import { ease, progress, REVEAL_MS, CALM } from "../motion.ts";
import type { Pen } from "../pen.ts";
import { angleOf, between, circle, WIDEST } from "../shapes.ts";

export const RING_SWEEP_MS = 1100;
const RING_FADE_MS = 900;
/** Limits wider than this rule out too little to be worth drawing. */
const MAX_RING_KM = 15_000;
/** The tightest limits stay on screen. The rest sweep in and fade. */
const LIMITS_KEPT = 4;

export class Replies {
  private results: PingResult[] = [];
  private estimate: Estimate | null = null;
  private final = false;
  private rings: { dir: Vec; angle: number; born: number }[] = [];
  private truth: { at: Vec; since: number } | null = null;

  constructor(private pen: Pen) {}

  /** Nothing has answered yet. */
  get empty(): boolean {
    return this.results.length === 0 && this.estimate === null;
  }

  add(result: PingResult): void {
    if (result.maxKm >= MAX_RING_KM) return;
    this.rings.push({ dir: toVec(result.anchor), angle: angleOf(result.maxKm), born: performance.now() });
  }

  setEstimate(results: PingResult[], estimate: Estimate | null, final: boolean): void {
    this.results = [...results];
    this.estimate = estimate;
    this.final = final;
  }

  setTruth(at: LatLon): void {
    this.truth = { at: toVec(at), since: performance.now() };
    if (this.estimate) this.pen.camera.flyToBoth(toVec(this.estimate.center), this.truth.at);
  }

  reset(): void {
    this.results = [];
    this.rings = [];
    this.estimate = null;
    this.final = false;
    this.truth = null;
  }

  draw(now: number): void {
    this.drawLimits(now);
    for (const { anchor } of this.results) this.pen.dot(toVec(anchor), 2, COLOR.server);
    if (this.estimate && this.final) this.drawGuess(this.estimate, now);
  }

  private drawLimits(now: number): void {
    const tightest = [...this.results].sort((a, b) => a.maxKm - b.maxKm).slice(0, LIMITS_KEPT);
    for (const r of tightest) {
      if (r.maxKm < MAX_RING_KM) this.pen.line(circle(toVec(r.anchor), angleOf(r.maxKm)), `rgba(${COLOR.ring}, 0.22)`, 1);
    }
    this.rings = this.rings.filter((r) => now - r.born < RING_SWEEP_MS + RING_FADE_MS);
    for (const { dir, angle, born } of this.rings) {
      const fade = 1 - Math.max(0, now - born - RING_SWEEP_MS) / RING_FADE_MS;
      this.pen.line(sweepingRing(dir, angle, born, now), `rgba(${COLOR.ring}, ${0.6 * fade})`, 1.3);
    }
  }

  private drawGuess(estimate: Estimate, now: number): void {
    const guess = toVec(estimate.center);
    this.pen.line(circle(guess, Math.min(WIDEST, angleOf(estimate.radiusKm))), COLOR.guess, 1.5);
    if (this.truth) {
      const { at, since } = this.truth;
      const drawn = progress(now, since, REVEAL_MS);
      this.pen.line(Array.from({ length: 41 }, (_, i) => between(guess, at, (i / 40) * drawn)), COLOR.truth, 2, [5, 5]);
      if (drawn >= 1) this.pen.marker(at, COLOR.truth);
    }
    this.pen.marker(guess, COLOR.guess);
  }
}

/** A ring that starts wide and closes in on its real size. */
export function sweepingRing(center: Vec, angle: number, born: number, now: number): Vec[] {
  const sweep = CALM.matches ? 1 : ease((now - born) / RING_SWEEP_MS);
  const wide = Math.min(WIDEST, angle * 2.2);
  return circle(center, wide + (angle - wide) * sweep);
}
