// The mystery city: a ring for each clue, the guesses so far, and the answer.
import { toVec, type Vec } from "../../geo.ts";
import type { LatLon } from "../../types.ts";
import { COLOR, heatColor } from "../colors.ts";
import type { Pen } from "../pen.ts";
import { angleOf, WIDEST } from "../shapes.ts";
import { sweepingRing } from "./replies.ts";

/** A server's reply time from the hidden city, which is somewhere inside its ring. */
export interface Clue {
  at: LatLon;
  name: string;
  /** Furthest the city can be from the server. */
  km: number;
}

export class Clues {
  private clues: { at: Vec; name: string; angle: number; born: number }[] = [];
  private pins: { at: Vec; color: string }[] = [];
  private answer: Vec | null = null;

  constructor(private pen: Pen) {}

  get empty(): boolean {
    return this.clues.length === 0;
  }

  /** Clues already on screen stay put. New ones sweep in. */
  set(clues: Clue[]): void {
    const before = new Map(this.clues.map((c) => [c.name, c.born]));
    const now = performance.now();
    this.clues = clues.map(({ at, name, km }) => ({
      at: toVec(at),
      name,
      angle: Math.min(WIDEST, angleOf(km)),
      born: before.get(name) ?? now,
    }));
  }

  /** Guesses, coloured by how warm they were. */
  setPins(pins: { at: LatLon; heat: number }[]): void {
    this.pins = pins.map(({ at, heat }) => ({ at: toVec(at), color: `rgb(${heatColor(heat)})` }));
  }

  setAnswer(at: LatLon): void {
    this.answer = toVec(at);
  }

  reset(): void {
    this.clues = [];
    this.pins = [];
    this.answer = null;
  }

  draw(now: number): void {
    for (const { at, name, angle, born } of this.clues) {
      this.pen.line(sweepingRing(at, angle, born, now), `rgba(${COLOR.ring}, 0.5)`, 1.4);
      this.pen.dot(at, 3, COLOR.server);
      this.drawName(at, name);
    }
    for (const pin of this.pins) this.pen.marker(pin.at, pin.color);
    if (this.answer) this.pen.marker(this.answer, COLOR.truth);
  }

  private drawName(at: Vec, name: string): void {
    const { ctx, camera } = this.pen;
    if (camera.depth(at) <= 0) return;
    const [x, y] = [camera.x(at) + 7, camera.y(at) + 4];
    ctx.font = "600 12px system-ui, sans-serif";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(7, 9, 13, 0.85)";
    ctx.strokeText(name, x, y);
    ctx.fillStyle = COLOR.server;
    ctx.fillText(name, x, y);
  }
}
