// The planet itself: stars behind it, the glow around it, the sea, and the shading that makes it round.
import { COLOR, heatColor } from "../colors.ts";
import { CALM } from "../motion.ts";
import type { Pen } from "../pen.ts";

const STARS = 170;

export class Planet {
  /** How warm the game is, 0 to 1. The glow drifts towards it. */
  heat = 0;
  private shown = 0;
  private stars = Array.from({ length: STARS }, () => ({
    x: Math.random(),
    y: Math.random(),
    size: 0.6 + Math.random() * 0.9,
    alpha: 0.12 + Math.random() * 0.4,
  }));

  constructor(private pen: Pen) {}

  /** Goes behind everything else. */
  draw(): void {
    this.shown += (this.heat - this.shown) * (CALM.matches ? 1 : 0.05);
    this.drawStars();
    const { ctx, camera } = this.pen;
    const { midX, midY, radius } = camera;
    const color = heatColor(this.shown);
    const reach = radius * 1.28;
    const glow = ctx.createRadialGradient(midX, midY, radius * 0.96, midX, midY, reach);
    glow.addColorStop(0, `rgba(${color}, 0.42)`);
    glow.addColorStop(0.3, `rgba(${color}, 0.13)`);
    glow.addColorStop(1, `rgba(${color}, 0)`);
    this.pen.disc(midX, midY, reach, glow);

    // The sea is lit from the upper left.
    const [litX, litY] = [midX - radius * 0.35, midY - radius * 0.4];
    const sea = ctx.createRadialGradient(litX, litY, 0, litX, litY, radius * 1.5);
    sea.addColorStop(0, COLOR.seaLit);
    sea.addColorStop(1, COLOR.sea);
    this.pen.disc(midX, midY, radius, sea);
  }

  private drawStars(): void {
    const { ctx, camera } = this.pen;
    ctx.fillStyle = "#dfe8f7";
    for (const star of this.stars) {
      ctx.globalAlpha = star.alpha;
      ctx.fillRect(star.x * camera.width, star.y * camera.height, star.size, star.size);
    }
    ctx.globalAlpha = 1;
  }

  /** Goes over the land and cables: darker towards the rim, with a thin lit edge. */
  drawShade(): void {
    const { ctx, camera } = this.pen;
    const { midX, midY, radius } = camera;
    const shade = ctx.createRadialGradient(midX, midY, radius * 0.62, midX, midY, radius);
    shade.addColorStop(0, "rgba(5, 7, 12, 0)");
    shade.addColorStop(1, "rgba(5, 7, 12, 0.6)");
    this.pen.disc(midX, midY, radius, shade);
    ctx.strokeStyle = `rgba(${heatColor(this.shown)}, 0.35)`;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}
