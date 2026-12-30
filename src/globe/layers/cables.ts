// Undersea cables, each with a small light running along it.
import { COLOR } from "../colors.ts";
import { CALM } from "../motion.ts";
import type { Pen } from "../pen.ts";
import { between, cableLine, type CableLine } from "../shapes.ts";

const LIGHT_KM_PER_MS = 0.9;
/** Shorter cables get no light. */
const MIN_LIGHT_KM = 300;

export class Cables {
  private cables: CableLine[] = [];

  constructor(private pen: Pen) {}

  set(list: { lines: number[][] }[]): void {
    this.cables = list.flatMap((c) => c.lines.map(cableLine)).filter((c) => c.points.length > 1);
  }

  draw(now: number): void {
    const { ctx, camera } = this.pen;
    ctx.beginPath();
    for (const c of this.cables) this.pen.trace(c.points);
    ctx.strokeStyle = COLOR.cable;
    ctx.lineWidth = 1;
    ctx.stroke();
    if (CALM.matches) return;
    ctx.fillStyle = COLOR.pulse;
    for (const { points, at, phase } of this.cables) {
      const length = at[at.length - 1];
      if (!(length > MIN_LIGHT_KM)) continue;
      const km = (now * LIGHT_KM_PER_MS + phase * length) % length;
      let lo = 0;
      let hi = at.length - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (at[mid] <= km) lo = mid;
        else hi = mid;
      }
      const p = between(points[lo], points[hi], (km - at[lo]) / (at[hi] - at[lo] || 1));
      if (camera.depth(p) > 0) ctx.fillRect(camera.x(p) - 1, camera.y(p) - 1, 2, 2);
    }
  }
}
