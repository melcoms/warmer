// How well one place explains all the replies.
//
// A reply takes: the player's own delay + stretch x travel time. Neither the delay nor the stretch is
// known, so each place gets to use the values that suit it best. Early replies count heavily against
// a place, because routes can be slow in many ways but fast in only one.
import { DEG, dot, EARTH_RADIUS_KM, FIBER_KM_PER_MS, haversineKm, toVec, type Vec } from "../geo.ts";
import type { LatLon, PingResult } from "../types.ts";
import * as set from "./settings.ts";
import { learnerFor, type Learner } from "./world.ts";

/** There and back in fiber, ms per km. */
const MS_PER_KM = 2 / FIBER_KM_PER_MS;
/** Most steps taken toward the best delay. Fewer than this and it can stop short of it. */
const DELAY_STEPS = 8;
/** Bins for finding a starting delay, 2 ms wide. */
const BINS = 64;
const BIN_MS = 2;
/** Most replies arrive later than the best route would allow, so the search starts this far up the list. */
const START_SHARE = 0.35;

export interface Fit {
  /** Log-likelihood, up to a constant. -Infinity if a reply came back faster than light could manage. */
  score: number;
  /** The player's own delay that suits this place best, ms. */
  delayMs: number;
}
const IMPOSSIBLE: Fit = { score: -Infinity, delayMs: 0 };

export class Fitter {
  private servers: Vec[];
  private rtt: Float64Array;
  private weight: Float64Array;
  /** Uncertainty that has nothing to do with distance, ms. */
  private noise: Float64Array;
  private learner: Learner | null;
  // Reused for every place, because there are thousands.
  private km: Float64Array;
  private travel: Float64Array;
  private left: Float64Array;
  /** 1 / variance for replies earlier and later than expected. */
  private early: Float64Array;
  private late: Float64Array;
  private bins = new Float64Array(BINS);

  constructor(private replies: PingResult[]) {
    const n = replies.length;
    const anchors = replies.map((r) => r.anchor);
    this.servers = anchors.map(toVec);
    this.rtt = Float64Array.from(replies, (r) => r.rttMs);
    this.noise = Float64Array.from(replies, (r) => set.NOISE_MS + r.anchor.uncertaintyKm * MS_PER_KM + (r.coarseMs ?? 0));
    this.weight = Float64Array.from(anchors, (a) => {
      const crowd = anchors.reduce((sum, b) => sum + Math.exp(-((haversineKm(a, b) / set.CROWD_KM) ** 2)), 0);
      return crowd ** -set.CROWD_POWER;
    });
    this.learner = learnerFor(anchors);
    [this.km, this.travel, this.left, this.early, this.late] = Array.from({ length: 5 }, () => new Float64Array(n));
  }

  /** `edgeKm` is how far the area this place stands for reaches. */
  at(place: LatLon, edgeKm: number, stretches = set.STRETCHES): Fit {
    if (!this.measure(toVec(place), edgeKm)) return IMPOSSIBLE;
    const doubt = this.expect(place, edgeKm);
    let best = Infinity;
    let delayMs = 0;
    for (const stretch of stretches) {
      const odd = ((stretch - set.STRETCH_USUAL) / set.STRETCH_SPREAD) ** 2;
      if (odd >= best) continue;
      const fit = this.settle(stretch, odd);
      if (fit.cost < best) {
        best = fit.cost;
        delayMs = fit.delayMs;
      }
    }
    return { score: -set.BELIEF * (0.5 * best + doubt), delayMs };
  }

  /** Works out the distance to every server. False if light couldn't have covered one of them in time. */
  private measure(place: Vec, edgeKm: number): boolean {
    for (let i = 0; i < this.servers.length; i++) {
      this.km[i] = EARTH_RADIUS_KM * Math.acos(Math.max(-1, Math.min(1, dot(place, this.servers[i]))));
      if (this.km[i] - edgeKm > this.replies[i].maxKm) return false;
    }
    return true;
  }

  /** Works out the expected travel times and how far each may stray. Returns the cost of allowing that much. */
  private expect(place: LatLon, edgeKm: number): number {
    const lesson = this.learner?.(place) ?? null;
    let doubt = 0;
    for (let i = 0; i < this.km.length; i++) {
      const detour = set.DETOUR_KM * (1 - Math.exp(-this.km[i] / set.DETOUR_REACH_KM));
      const travel = Math.max(0, this.km[i] + detour + (lesson?.km[i] ?? 0)) * MS_PER_KM;
      const calm = 1 - (1 - set.LEARNED_CALM) * (lesson?.trust[i] ?? 0);
      const noise = this.noise[i] + edgeKm * MS_PER_KM;
      const early = noise + set.EARLY * travel * calm;
      const late = noise + set.LATE * travel * calm;
      this.travel[i] = travel;
      this.early[i] = 1 / early ** 2;
      this.late[i] = 1 / late ** 2;
      doubt += this.weight[i] * Math.log(early + late);
    }
    return doubt;
  }

  /** Finds the delay that suits one stretch best, by repeatedly averaging what's left over. */
  private settle(stretch: number, odd: number): { cost: number; delayMs: number } {
    const { left, weight, early, late } = this;
    for (let i = 0; i < left.length; i++) left[i] = this.rtt[i] - stretch * this.travel[i];
    const pull = 1 / set.DELAY_SPREAD ** 2;
    let delay = this.startingDelay();
    let best = { cost: Infinity, delayMs: delay };
    for (let step = 0; step < DELAY_STEPS; step++) {
      const slow = delay > set.DELAY_USUAL ? pull : 0;
      let cost = odd + slow * (delay - set.DELAY_USUAL) ** 2;
      let sum = slow * set.DELAY_USUAL;
      let total = slow;
      for (let i = 0; i < left.length; i++) {
        const off = left[i] - delay;
        let w: number;
        if (off < 0) {
          w = weight[i] * early[i];
          cost += w * off * off;
        } else {
          const q = off * off * late[i];
          const fade = 1 / (1 + q / set.LATE_LIMIT);
          cost += weight[i] * q * fade;
          w = weight[i] * late[i] * fade * fade;
        }
        sum += w * left[i];
        total += w;
      }
      const before = best.cost;
      if (cost < before) best = { cost, delayMs: delay };
      if (cost > before - 0.02) break;
      delay = Math.max(0, sum / total);
    }
    return best;
  }

  /** Counts what's left over into bins, which is much quicker than sorting it for every place. */
  private startingDelay(): number {
    this.bins.fill(0);
    let total = 0;
    for (let i = 0; i < this.left.length; i++) {
      this.bins[Math.max(0, Math.min(BINS - 1, Math.floor(this.left[i] / BIN_MS)))] += this.weight[i];
      total += this.weight[i];
    }
    let passed = 0;
    for (let b = 0; b < BINS; b++) {
      passed += this.bins[b];
      if (passed >= total * START_SHARE) return (b + 0.5) * BIN_MS;
    }
    return BINS * BIN_MS;
  }
}

export const kmAcross = (degrees: number): number => degrees * DEG * EARTH_RADIUS_KM;
