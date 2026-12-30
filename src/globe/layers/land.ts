// Land, drawn as dots that glow warmer the more likely the player is to be there.
import { dot, EARTH_RADIUS_KM, toVec, type Vec } from "../../geo.ts";
import type { LandMask } from "../../land.ts";
import type { Estimate } from "../../types.ts";
import { COLOR, RAMP } from "../colors.ts";
import { CALM } from "../motion.ts";
import type { Pen } from "../pen.ts";
import { landDots } from "../shapes.ts";

/** Stands for a dot that light couldn't have reached in time. */
const RULED_OUT = -1;

export class Land {
  private dots: Vec[] = [];
  /** Likelihood of each dot, 0 to 1, or RULED_OUT. `shown` drifts towards `target`. */
  private target = new Float32Array(0);
  private shown = new Float32Array(0);
  private started = false;

  constructor(private pen: Pen) {}

  setMask(mask: LandMask): void {
    this.dots = landDots(mask);
    this.target = new Float32Array(this.dots.length);
    this.shown = new Float32Array(this.dots.length);
  }

  setEstimate(estimate: Estimate | null): void {
    this.started = estimate !== null;
    if (!estimate) return;
    const servers = estimate.calibrated.map((r) => ({ ...r, dir: toVec(r.anchor) }));
    this.dots.forEach((at, i) => {
      let sum = 0;
      for (const s of servers) {
        const km = EARTH_RADIUS_KM * Math.acos(Math.max(-1, Math.min(1, dot(at, s.dir))));
        if (km > s.maxKm) {
          this.target[i] = RULED_OUT;
          return;
        }
        sum += ((km - s.likelyKm) / s.sigmaKm) ** 2;
      }
      this.target[i] = Math.min(1, Math.exp(-0.5 * sum - estimate.peakLogL));
    });
  }

  reset(): void {
    this.started = false;
    this.target.fill(0);
    this.shown.fill(0);
  }

  private colorOf(heat: number): string {
    if (!this.started) return COLOR.land;
    if (heat < -0.5) return COLOR.ruledOut;
    return RAMP[Math.min(RAMP.length - 1, Math.floor(Math.sqrt(Math.max(0, heat)) * RAMP.length))];
  }

  draw(): void {
    const { ctx, camera } = this.pen;
    const size = Math.max(1.5, Math.min(5, camera.radius / 185));
    // Drawn one colour at a time, because switching colours is slow.
    const groups = new Map<string, number[]>();
    for (let i = 0; i < this.dots.length; i++) {
      this.shown[i] += (this.target[i] - this.shown[i]) * (CALM.matches ? 1 : 0.08);
      if (camera.depth(this.dots[i]) <= 0.02) continue;
      const color = this.colorOf(this.shown[i]);
      const group = groups.get(color);
      if (group) group.push(i);
      else groups.set(color, [i]);
    }
    for (const [color, group] of groups) {
      const warmth = RAMP.indexOf(color);
      const s = size * (warmth > 0 ? 1 + warmth * 0.09 : 1);
      ctx.fillStyle = color;
      for (const i of group) ctx.fillRect(camera.x(this.dots[i]) - s / 2, camera.y(this.dots[i]) - s / 2, s, s);
    }
  }
}
