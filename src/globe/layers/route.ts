// One route, drawn from end to end in its own color.
import { toVec, type Vec } from "../../geo.ts";
import type { LatLon } from "../../types.ts";
import { COLOR } from "../colors.ts";
import { progress, REVEAL_MS } from "../motion.ts";
import type { Pen } from "../pen.ts";
import { between } from "../shapes.ts";

export class Route {
  private route: { from: Vec; to: Vec; color: string; since: number } | null = null;

  constructor(private pen: Pen) {}

  /** `from` is always the player's real city. */
  show(from: LatLon, to: LatLon, color = COLOR.route): void {
    this.route = { from: toVec(from), to: toVec(to), color, since: performance.now() };
    this.pen.camera.flyToBoth(this.route.from, this.route.to);
  }

  reset(): void {
    this.route = null;
  }

  draw(now: number): void {
    if (!this.route) return;
    const { from, to, color, since } = this.route;
    const drawn = progress(now, since, REVEAL_MS);
    this.pen.line(Array.from({ length: 61 }, (_, i) => between(from, to, (i / 60) * drawn)), color, 2.5);
    if (drawn >= 1) this.pen.marker(to, color);
    this.pen.marker(from, COLOR.truth);
  }
}
