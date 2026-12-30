// Cities Warmer has learned, glowing gently.
import { toVec, type Vec } from "../../geo.ts";
import type { LatLon } from "../../types.ts";
import { heatColor } from "../colors.ts";
import { CALM } from "../motion.ts";
import type { Pen } from "../pen.ts";

export class Known {
  private places: Vec[] = [];

  constructor(private pen: Pen) {}

  set(places: LatLon[]): void {
    this.places = places.map(toVec);
  }

  draw(now: number): void {
    const { ctx, camera } = this.pen;
    this.places.forEach((at, i) => {
      if (camera.depth(at) <= 0) return;
      const [x, y] = [camera.x(at), camera.y(at)];
      const beat = CALM.matches ? 0.7 : 0.7 + 0.3 * Math.sin(now / 700 + i * 1.7);
      const reach = Math.max(10, camera.radius * 0.05);
      const glow = ctx.createRadialGradient(x, y, 0, x, y, reach);
      glow.addColorStop(0, `rgba(${heatColor(1)}, ${0.75 * beat})`);
      glow.addColorStop(1, `rgba(${heatColor(1)}, 0)`);
      ctx.fillStyle = glow;
      ctx.fillRect(x - reach, y - reach, 2 * reach, 2 * reach);
      this.pen.disc(x, y, 2.2, "#fff3cf");
    });
  }
}
