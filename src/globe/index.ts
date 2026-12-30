// The globe behind the page. Plain 2D canvas, no libraries: a camera, and layers drawn back to front.
import type { LandMask } from "../land.ts";
import type { Estimate, LatLon, PingResult } from "../types.ts";
import { Camera } from "./camera.ts";
import { addControls } from "./controls.ts";
import { Cables } from "./layers/cables.ts";
import { Clues } from "./layers/clues.ts";
import { Known } from "./layers/known.ts";
import { Land } from "./layers/land.ts";
import { Planet } from "./layers/planet.ts";
import { Replies } from "./layers/replies.ts";
import { Route } from "./layers/route.ts";
import { Pen } from "./pen.ts";

export class Globe {
  readonly camera = new Camera();
  private pen: Pen;
  private planet: Planet;
  private land: Land;
  readonly cables: Cables;
  /** Cities Warmer has learned. They glow while no game is running. */
  readonly known: Known;
  private replies: Replies;
  readonly route: Route;
  /** The mystery city's rings and guesses. */
  readonly clues: Clues;
  /** Called with the place when the player clicks the globe. */
  onPick: (at: LatLon) => void = () => {};
  private previous = performance.now();

  constructor(private canvas: HTMLCanvasElement) {
    this.pen = new Pen(canvas.getContext("2d")!, this.camera);
    this.planet = new Planet(this.pen);
    this.land = new Land(this.pen);
    this.cables = new Cables(this.pen);
    this.known = new Known(this.pen);
    this.replies = new Replies(this.pen);
    this.route = new Route(this.pen);
    this.clues = new Clues(this.pen);
    addControls(canvas, this.camera, (at) => this.onPick(at));
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    requestAnimationFrame(this.frame);
  }

  private resize(): void {
    const { canvas, camera } = this;
    const ratio = Math.min(2, devicePixelRatio || 1);
    camera.width = canvas.clientWidth;
    camera.height = canvas.clientHeight;
    canvas.width = Math.round(camera.width * ratio);
    canvas.height = Math.round(camera.height * ratio);
    this.pen.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  private frame = (now: number): void => {
    const elapsed = Math.min(100, now - this.previous);
    this.previous = now;
    this.camera.step(now, elapsed);
    this.pen.ctx.clearRect(0, 0, this.camera.width, this.camera.height);
    this.planet.draw();
    this.cables.draw(now);
    this.land.draw();
    this.planet.drawShade();
    if (this.replies.empty && this.clues.empty) this.known.draw(now);
    this.replies.draw(now);
    this.route.draw(now);
    this.clues.draw(now);
    requestAnimationFrame(this.frame);
  };

  setLand(mask: LandMask): void {
    this.land.setMask(mask);
  }

  /** How warm the game is, 0 to 1. Colours the glow. */
  setHeat(heat: number): void {
    this.planet.heat = heat;
  }

  /** A server answered: sweep its limit in. */
  addReply(result: PingResult): void {
    this.replies.add(result);
  }

  setEstimate(results: PingResult[], estimate: Estimate | null, final: boolean): void {
    this.replies.setEstimate(results, estimate, final);
    this.land.setEstimate(estimate);
  }

  /** Draws a line from the guess to the real city and shows both. */
  setTruth(at: LatLon): void {
    this.replies.setTruth(at);
  }

  /** Clears the game and goes back to the slowly turning globe. */
  reset(): void {
    this.planet.heat = 0;
    this.land.reset();
    this.replies.reset();
    this.route.reset();
    this.clues.reset();
    this.camera.goHome();
  }
}
