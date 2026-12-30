// One route, drawn from end to end in its own colour.
import { toVec, type Vec } from "../../geo.ts";
import type { LatLon } from "../../types.ts";
import { COLOR } from "../colors.ts";
import { progress, REVEAL_MS } from "../motion.ts";
import type { Pen } from "../pen.ts";
import { between } from "../shapes.ts";

export class Route {
  private route: { from: Vec; to: Vec; since: number } | null = null;

  constructor(private pen: Pen) {}

  show(from: LatLon, to: LatLon): void {
    this.route = { from: toVec(from), to: toVec(to), since: performance.now() };
    this.pen.camera.flyToBoth(this.route.from, this.route.to);
  }

  reset(): void {
    this.route = null;
  }

  draw(now: number): void {
    if (!this.route) return;
    const { from, to, since } = this.route;
    const drawn = progress(now, since, REVEAL_MS);
    this.pen.line(Array.from({ length: 61 }, (_, i) => between(from, to, (i / 60) * drawn)), COLOR.route, 2.5);
    this.pen.marker(from, COLOR.truth);
    if (drawn >= 1) this.pen.marker(to, COLOR.route);
  }
}
