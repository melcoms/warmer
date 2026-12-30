// Where the viewer is, and how places on the globe land on the screen.
import { DEG, dot, toLatLon, toVec, type Vec } from "../geo.ts";
import type { LatLon } from "../types.ts";
import { CALM, ease } from "./motion.ts";
import { between } from "./shapes.ts";

const MIN_ZOOM = 0.9;
const MAX_ZOOM = 10;
const SPIN_DEG_PER_MS = 0.004;
const FLIGHT_MS = 1600;
/** Share of the gap to the panel's new edge closed each frame. */
const SLIDE = 0.1;
const HOME_LAT = 25;

interface Flight {
  from: LatLon;
  to: LatLon;
  zoomFrom: number;
  zoomTo: number;
  start: number;
}

export class Camera {
  width = 0;
  height = 0;
  /** Radius of the globe on screen, px. */
  radius = 0;
  /** Middle of the globe on screen, px. */
  midX = 0;
  midY = 0;

  private view: LatLon = { lat: HOME_LAT, lon: -30 };
  private zoom = 1;
  private flight: Flight | null = null;
  private spinning = true;
  private covered = { left: 0, bottom: 0 };
  /** Follows `covered` smoothly. Null until the first frame, which goes straight there. */
  private slid: { left: number; bottom: number } | null = null;
  // Which way the viewer looks, and which ways are right and up on screen.
  private forward: Vec = [1, 0, 0];
  private right: Vec = [0, 1, 0];
  private up: Vec = [0, 0, 1];

  /** Moves on to the next frame. */
  step(now: number, elapsed: number): void {
    if (this.flight) {
      const { from, to, zoomFrom, zoomTo, start } = this.flight;
      const t = ease((now - start) / (CALM.matches ? 1 : FLIGHT_MS));
      const turn = ((to.lon - from.lon + 540) % 360) - 180;
      this.view = { lat: from.lat + (to.lat - from.lat) * t, lon: from.lon + turn * t };
      this.zoom = zoomFrom + (zoomTo - zoomFrom) * t;
      if (t >= 1) this.flight = null;
    } else if (this.spinning && !CALM.matches) {
      this.view = { lat: this.view.lat, lon: this.view.lon + SPIN_DEG_PER_MS * elapsed };
    }
    this.aim();
  }

  private aim(): void {
    if (!this.slid || CALM.matches) this.slid = { ...this.covered };
    this.slid.left += (this.covered.left - this.slid.left) * SLIDE;
    this.slid.bottom += (this.covered.bottom - this.slid.bottom) * SLIDE;
    const freeWidth = Math.max(1, this.width - this.slid.left);
    const freeHeight = Math.max(1, this.height - this.slid.bottom);
    this.midX = this.slid.left + freeWidth / 2;
    this.midY = freeHeight / 2;
    this.radius = Math.min(freeWidth, freeHeight) * 0.43 * this.zoom;

    const { lat, lon } = this.view;
    this.forward = toVec(this.view);
    this.right = [-Math.sin(lon * DEG), Math.cos(lon * DEG), 0];
    this.up = [-Math.sin(lat * DEG) * Math.cos(lon * DEG), -Math.sin(lat * DEG) * Math.sin(lon * DEG), Math.cos(lat * DEG)];
  }

  x(v: Vec): number {
    return this.midX + dot(v, this.right) * this.radius;
  }
  y(v: Vec): number {
    return this.midY - dot(v, this.up) * this.radius;
  }
  /** Above 0 on the near side, 1 in the middle of the screen. */
  depth(v: Vec): number {
    return dot(v, this.forward);
  }

  /** The place under a point on the screen, or null if that's off the globe. */
  placeAt(screenX: number, screenY: number): LatLon | null {
    const x = (screenX - this.midX) / this.radius;
    const y = (this.midY - screenY) / this.radius;
    const depth = 1 - x * x - y * y;
    if (depth <= 0) return null;
    const z = Math.sqrt(depth);
    const { right, up, forward } = this;
    return toLatLon([
      right[0] * x + up[0] * y + forward[0] * z,
      right[1] * x + up[1] * y + forward[1] * z,
      right[2] * x + up[2] * y + forward[2] * z,
    ]);
  }

  /** The panel covers this much of the screen, px. The globe centres itself in the rest. */
  cover(left: number, bottom: number): void {
    this.covered = { left, bottom };
  }

  /** The viewer has taken hold of the globe. */
  grab(): void {
    this.flight = null;
    this.spinning = false;
  }

  drag(dx: number, dy: number): void {
    const perPixel = 1 / (this.radius * DEG);
    this.view = {
      lat: Math.max(-85, Math.min(85, this.view.lat + dy * perPixel)),
      lon: this.view.lon - (dx * perPixel) / Math.max(0.2, Math.cos(this.view.lat * DEG)),
    };
  }

  zoomBy(factor: number): void {
    this.flight = null;
    this.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, this.zoom * factor));
  }

  flyTo(at: LatLon, zoom: number): void {
    this.spinning = false;
    const lon = ((((this.view.lon + 180) % 360) + 360) % 360) - 180;
    this.view = { lat: this.view.lat, lon };
    this.flight = { from: this.view, to: at, zoomFrom: this.zoom, zoomTo: zoom, start: performance.now() };
  }

  /** Turns to a view that fits both places. */
  flyToBoth(a: Vec, b: Vec): void {
    const halfway = Math.sin(Math.acos(Math.max(-1, Math.min(1, dot(a, b)))) / 2);
    this.flyTo(toLatLon(between(a, b, 0.5)), Math.min(5, Math.max(1, 0.7 / Math.max(0.01, halfway))));
  }

  /** Back to the whole globe, slowly turning. */
  goHome(): void {
    this.spinning = true;
    const to = { lat: HOME_LAT, lon: this.view.lon };
    this.flight = { from: this.view, to, zoomFrom: this.zoom, zoomTo: 1, start: performance.now() };
  }
}
