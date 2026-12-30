// Land, drawn as dots that glow warmer the more likely the player is to be there.
import { toLatLon, type Vec } from "../../geo.ts";
import type { LandMask } from "../../land.ts";
import type { Estimate, LatLon } from "../../types.ts";
import { COLOR, RAMP } from "../colors.ts";
import { CALM } from "../motion.ts";
import type { Pen } from "../pen.ts";
import { landDots } from "../shapes.ts";

export class Land {
  private dots: Vec[] = [];
  private places: LatLon[] = [];
  /** Likelihood of each dot, 0 to 1, or -1 where the player can't be. `shown` drifts towards `target`. */
  private target = new Float32Array(0);
  private shown = new Float32Array(0);
  private started = false;

  constructor(private pen: Pen) {}

  setMask(mask: LandMask): void {
    this.dots = landDots(mask);
    this.places = this.dots.map(toLatLon);
    this.target = new Float32Array(this.dots.length);
    this.shown = new Float32Array(this.dots.length);
  }

  setEstimate(estimate: Estimate | null): void {
    this.started = estimate !== null;
    if (!estimate) return;
    this.places.forEach((at, i) => (this.target[i] = estimate.heatAt(at)));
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
