// Draws lines and marks on the globe, leaving out whatever is round the back.
import type { Vec } from "../geo.ts";
import type { Camera } from "./camera.ts";

export class Pen {
  constructor(
    readonly ctx: CanvasRenderingContext2D,
    readonly camera: Camera,
  ) {}

  /** Adds a line to the current path. */
  trace(points: Vec[]): void {
    const { ctx, camera } = this;
    let drawing = false;
    for (const p of points) {
      if (camera.depth(p) <= 0) {
        drawing = false;
        continue;
      }
      if (drawing) ctx.lineTo(camera.x(p), camera.y(p));
      else ctx.moveTo(camera.x(p), camera.y(p));
      drawing = true;
    }
  }

  line(points: Vec[], style: string, width: number, dash: number[] = []): void {
    const { ctx } = this;
    ctx.beginPath();
    this.trace(points);
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    ctx.setLineDash(dash);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  disc(x: number, y: number, radius: number, fill: string | CanvasGradient): void {
    const { ctx } = this;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, 2 * Math.PI);
    ctx.fillStyle = fill;
    ctx.fill();
  }

  /** A dot at a place, if it's on the near side. */
  dot(at: Vec, radius: number, color: string): void {
    if (this.camera.depth(at) > 0) this.disc(this.camera.x(at), this.camera.y(at), radius, color);
  }

  /** A dot with a ring around it. */
  marker(at: Vec, color: string): void {
    const { ctx, camera } = this;
    if (camera.depth(at) <= 0) return;
    ctx.beginPath();
    ctx.arc(camera.x(at), camera.y(at), 9, 0, 2 * Math.PI);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
    this.dot(at, 3.5, color);
  }
}
