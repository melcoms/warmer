// The globe: land drawn as dots that glow warmer the more likely you are to be there, with undersea
// cables, speed-of-light rings and markers on top. Plain 2D canvas, no libraries.
import { DEG, EARTH_RADIUS_KM, haversineKm, toLatLon, toVec, type Vec } from "./geo.ts";
import type { LandMask } from "./land.ts";
import type { Estimate, LatLon, PingResult } from "./types.ts";

const DOTS = 50_000; // over the whole globe, about 100 km apart; only the ones on land are kept
const RAMP = ["#6b4a42", "#8a3d29", "#a63e22", "#d0592b", "#e98434", "#f4ab4a", "#fad188", "#fff3cf"];
const COLOR = {
  seaLit: "#182130",
  sea: "#0a0e15",
  land: "#5d728f",
  ruledOut: "#3d4c62",
  cable: "rgba(96, 140, 190, 0.28)",
  pulse: "#a9cdf5",
  server: "#cfd6de",
  ring: "207, 214, 222",
  guess: "#ff9d5c",
  truth: "#5ce09a",
  route: "#c9a2ff",
};
/** Cold, in between and hot: the same three colours as --accent in style.css. */
const HEAT = [
  [111, 180, 255],
  [243, 209, 154],
  [255, 138, 76],
];
const STARS = 170;
/** How long the line from the guess to the real city takes to draw. */
export const REVEAL_MS = 1400;
const MIN_ZOOM = 0.9;
const MAX_ZOOM = 10;
const RING_SWEEP_MS = 1100;
const RING_FADE_MS = 900;
const LIMITS_SHOWN = 4;
const CABLE_KM_PER_MS = 0.9;
const MAX_CABLE_STEP_KM = 170;
const SPIN_DEG_PER_MS = 0.004;

interface CableLine {
  points: Vec[];
  /** Distance along the line at each point, km. */
  at: number[];
  phase: number;
}

/** A server's reply time in the mystery game: the city is somewhere inside its ring. */
export interface Clue {
  at: LatLon;
  name: string;
  /** Furthest the city can be from the server. */
  km: number;
}

interface Ring {
  dir: Vec;
  angle: number;
  born: number;
}

export interface Globe {
  setLand(mask: LandMask): void;
  setCables(cables: { lines: number[][] }[]): void;
  /** A server answered: sweep its limit in. */
  addReply(result: PingResult): void;
  setEstimate(results: PingResult[], estimate: Estimate | null, final: boolean): void;
  /** Draws a line from the guess to the real city and shows both. */
  setTruth(at: LatLon): void;
  /** Cities Warmer has learned. They glow while no game is running. */
  setKnown(places: LatLon[]): void;
  /** Draws a route in its own colour and turns to show both ends. */
  showRoute(from: LatLon, to: LatLon): void;
  setClues(clues: Clue[]): void;
  /** Mystery guesses, coloured by how warm they were. */
  setPins(pins: { at: LatLon; heat: number }[]): void;
  /** Marks where the mystery city was. */
  setAnswer(at: LatLon): void;
  /** How warm the game is, 0 to 1. Colours the glow. */
  setHeat(heat: number): void;
  /** The part of the screen covered by the panel, px. The globe centres itself in the rest. */
  setCovered(left: number, bottom: number): void;
  flyTo(at: LatLon, zoom: number): void;
  reset(): void;
}

const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const ease = (t: number) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3;

/** "r, g, b" for a warmth from 0 to 1. */
export function heatColor(heat: number): string {
  const at = Math.min(1, Math.max(0, heat)) * 2;
  const from = Math.min(1, Math.floor(at));
  return HEAT[from].map((c, i) => Math.round(c + (HEAT[from + 1][i] - c) * (at - from))).join(", ");
}

export function landDots(mask: LandMask): Vec[] {
  const goldenAngle = 180 * (3 - Math.sqrt(5));
  const dots: Vec[] = [];
  for (let i = 0; i < DOTS; i++) {
    const lat = Math.asin(1 - (2 * i + 1) / DOTS) / DEG;
    const lon = ((i * goldenAngle) % 360) - 180;
    if (mask.isLand(lat, lon)) dots.push(toVec({ lat, lon }));
  }
  return dots;
}

function between(a: Vec, b: Vec, t: number): Vec {
  const v: Vec = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const length = Math.hypot(...v) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

/** Turns a flat [lon, lat, lon, lat, ...] line into points close enough together to follow the globe. */
function cableLine(flat: number[]): CableLine {
  const points: Vec[] = [];
  const at: number[] = [];
  let km = 0;
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const here = { lon: flat[i], lat: flat[i + 1] };
    if (i === 0) {
      points.push(toVec(here));
      at.push(0);
      continue;
    }
    const before = { lon: flat[i - 2], lat: flat[i - 1] };
    const length = haversineKm(before, here);
    const steps = Math.max(1, Math.ceil(length / MAX_CABLE_STEP_KM));
    const [a, b] = [toVec(before), toVec(here)];
    for (let s = 1; s <= steps; s++) {
      points.push(between(a, b, s / steps));
      at.push(km + (length * s) / steps);
    }
    km += length;
  }
  return { points, at, phase: Math.random() };
}

export function createGlobe(canvas: HTMLCanvasElement, onPick: (at: LatLon) => void): Globe {
  const ctx = canvas.getContext("2d")!;
  const calm = matchMedia("(prefers-reduced-motion: reduce)");

  let dots: Vec[] = [];
  /** 0..1 likelihood per dot, or -1 where light couldn't have got there in time. */
  let target = new Float32Array(0);
  let shown = new Float32Array(0);
  let cables: CableLine[] = [];
  let rings: Ring[] = [];
  let results: PingResult[] = [];
  let estimate: Estimate | null = null;
  let final = false;
  let truth: Vec | null = null;
  let truthSince = 0;
  let known: Vec[] = [];
  let route: { from: Vec; to: Vec; since: number } | null = null;
  let clues: { at: Vec; name: string; angle: number; born: number }[] = [];
  let pins: { at: Vec; color: string }[] = [];
  let answer: Vec | null = null;
  let heat = 0;
  let heatShown = 0;
  const stars = Array.from({ length: STARS }, () => ({
    x: Math.random(),
    y: Math.random(),
    size: 0.6 + Math.random() * 0.9,
    alpha: 0.12 + Math.random() * 0.4,
  }));

  let view: LatLon = { lat: 25, lon: -30 };
  let zoom = 1;
  let flight: { from: LatLon; to: LatLon; zoomFrom: number; zoomTo: number; start: number } | null = null;
  let spinning = true;

  let width = 0;
  let height = 0;
  let radius = 0;
  /** Middle of the globe on screen. */
  let midX = 0;
  let midY = 0;
  let covered = { left: 0, bottom: 0 };
  /** Follows `covered` smoothly. Null until the first frame, which goes straight there. */
  let coveredShown: { left: number; bottom: number } | null = null;
  // Which way the viewer looks, and which ways are right and up on screen.
  let forward: Vec = [1, 0, 0];
  let right: Vec = [0, 1, 0];
  let up: Vec = [0, 0, 1];

  const resize = () => {
    const ratio = Math.min(2, devicePixelRatio || 1);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  };
  new ResizeObserver(resize).observe(canvas);
  resize();

  const aim = () => {
    if (!coveredShown || calm.matches) coveredShown = { ...covered };
    coveredShown.left += (covered.left - coveredShown.left) * 0.1;
    coveredShown.bottom += (covered.bottom - coveredShown.bottom) * 0.1;
    const freeWidth = Math.max(1, width - coveredShown.left);
    const freeHeight = Math.max(1, height - coveredShown.bottom);
    midX = coveredShown.left + freeWidth / 2;
    midY = freeHeight / 2;
    radius = Math.min(freeWidth, freeHeight) * 0.43 * zoom;
    forward = toVec(view);
    right = [-Math.sin(view.lon * DEG), Math.cos(view.lon * DEG), 0];
    up = [
      -Math.sin(view.lat * DEG) * Math.cos(view.lon * DEG),
      -Math.sin(view.lat * DEG) * Math.sin(view.lon * DEG),
      Math.cos(view.lat * DEG),
    ];
  };
  const screenX = (v: Vec) => midX + dot(v, right) * radius;
  const screenY = (v: Vec) => midY - dot(v, up) * radius;

  /** Adds a line to the current path, leaving out whatever is round the back. */
  const trace = (points: Vec[]) => {
    let drawing = false;
    for (const p of points) {
      if (dot(p, forward) <= 0) {
        drawing = false;
        continue;
      }
      if (drawing) ctx.lineTo(screenX(p), screenY(p));
      else ctx.moveTo(screenX(p), screenY(p));
      drawing = true;
    }
  };

  const circle = (center: Vec, angle: number): Vec[] => {
    const at = toLatLon(center);
    const east: Vec = [-Math.sin(at.lon * DEG), Math.cos(at.lon * DEG), 0];
    const north: Vec = [
      center[1] * east[2] - center[2] * east[1],
      center[2] * east[0] - center[0] * east[2],
      center[0] * east[1] - center[1] * east[0],
    ];
    return Array.from({ length: 121 }, (_, i): Vec => {
      const c = Math.sin(angle) * Math.cos((i / 60) * Math.PI);
      const s = Math.sin(angle) * Math.sin((i / 60) * Math.PI);
      const k = Math.cos(angle);
      return [
        center[0] * k + east[0] * c + north[0] * s,
        center[1] * k + east[1] * c + north[1] * s,
        center[2] * k + east[2] * c + north[2] * s,
      ];
    });
  };

  const stroke = (points: Vec[], style: string, lineWidth: number, dash: number[] = []) => {
    ctx.beginPath();
    trace(points);
    ctx.strokeStyle = style;
    ctx.lineWidth = lineWidth;
    ctx.setLineDash(dash);
    ctx.stroke();
    ctx.setLineDash([]);
  };

  const marker = (at: Vec, color: string) => {
    if (dot(at, forward) <= 0) return;
    const [x, y] = [screenX(at), screenY(at)];
    ctx.beginPath();
    ctx.arc(x, y, 9, 0, 2 * Math.PI);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, 3.5, 0, 2 * Math.PI);
    ctx.fillStyle = color;
    ctx.fill();
  };

  const drawStars = () => {
    ctx.fillStyle = "#dfe8f7";
    for (const star of stars) {
      ctx.globalAlpha = star.alpha;
      ctx.fillRect(star.x * width, star.y * height, star.size, star.size);
    }
    ctx.globalAlpha = 1;
  };

  /** The glow around the globe, then the sea, lit from the upper left. */
  const drawBody = () => {
    const color = heatColor(heatShown);
    const reach = radius * 1.28;
    const glow = ctx.createRadialGradient(midX, midY, radius * 0.96, midX, midY, reach);
    glow.addColorStop(0, `rgba(${color}, 0.42)`);
    glow.addColorStop(0.3, `rgba(${color}, 0.13)`);
    glow.addColorStop(1, `rgba(${color}, 0)`);
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(midX, midY, reach, 0, 2 * Math.PI);
    ctx.fill();

    const [litX, litY] = [midX - radius * 0.35, midY - radius * 0.4];
    const sea = ctx.createRadialGradient(litX, litY, 0, litX, litY, radius * 1.5);
    sea.addColorStop(0, COLOR.seaLit);
    sea.addColorStop(1, COLOR.sea);
    ctx.fillStyle = sea;
    ctx.beginPath();
    ctx.arc(midX, midY, radius, 0, 2 * Math.PI);
    ctx.fill();
  };

  /** Darkens land and sea towards the rim, so the globe looks round, with a thin lit edge. */
  const drawShade = () => {
    const shade = ctx.createRadialGradient(midX, midY, radius * 0.62, midX, midY, radius);
    shade.addColorStop(0, "rgba(5, 7, 12, 0)");
    shade.addColorStop(1, "rgba(5, 7, 12, 0.6)");
    ctx.fillStyle = shade;
    ctx.beginPath();
    ctx.arc(midX, midY, radius, 0, 2 * Math.PI);
    ctx.fill();
    ctx.strokeStyle = `rgba(${heatColor(heatShown)}, 0.35)`;
    ctx.lineWidth = 1;
    ctx.stroke();
  };

  const drawDots = () => {
    const size = Math.max(1.5, Math.min(5, radius / 185));
    const started = estimate !== null;
    const groups = new Map<string, number[]>();
    for (let i = 0; i < dots.length; i++) {
      shown[i] += (target[i] - shown[i]) * (calm.matches ? 1 : 0.08);
      if (dot(dots[i], forward) <= 0.02) continue;
      const heat = shown[i];
      const color = !started
        ? COLOR.land
        : heat < -0.5
          ? COLOR.ruledOut
          : RAMP[Math.min(RAMP.length - 1, Math.floor(Math.sqrt(Math.max(0, heat)) * RAMP.length))];
      const group = groups.get(color);
      if (group) group.push(i);
      else groups.set(color, [i]);
    }
    for (const [color, group] of groups) {
      const warmth = RAMP.indexOf(color);
      const s = size * (warmth > 0 ? 1 + warmth * 0.09 : 1);
      ctx.fillStyle = color;
      for (const i of group) ctx.fillRect(screenX(dots[i]) - s / 2, screenY(dots[i]) - s / 2, s, s);
    }
  };

  const drawCables = (now: number) => {
    ctx.beginPath();
    for (const c of cables) trace(c.points);
    ctx.strokeStyle = COLOR.cable;
    ctx.lineWidth = 1;
    ctx.stroke();
    if (calm.matches) return;
    // One small light running along each cable.
    ctx.fillStyle = COLOR.pulse;
    for (const { points, at, phase } of cables) {
      const length = at[at.length - 1];
      if (!(length > 300)) continue;
      const km = (now * CABLE_KM_PER_MS + phase * length) % length;
      let lo = 0;
      let hi = at.length - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (at[mid] <= km) lo = mid;
        else hi = mid;
      }
      const p = between(points[lo], points[hi], (km - at[lo]) / (at[hi] - at[lo] || 1));
      if (dot(p, forward) > 0) ctx.fillRect(screenX(p) - 1, screenY(p) - 1, 2, 2);
    }
  };

  const drawRings = (now: number) => {
    // The tightest limits stay; every new one sweeps in and fades.
    const tightest = [...results].sort((a, b) => a.maxKm - b.maxKm).slice(0, LIMITS_SHOWN);
    for (const r of tightest) {
      if (r.maxKm < 15_000) stroke(circle(toVec(r.anchor), r.maxKm / EARTH_RADIUS_KM), `rgba(${COLOR.ring}, 0.22)`, 1);
    }
    rings = rings.filter((r) => now - r.born < RING_SWEEP_MS + RING_FADE_MS);
    for (const { dir, angle, born } of rings) {
      const sweep = calm.matches ? 1 : ease((now - born) / RING_SWEEP_MS);
      const fade = 1 - Math.max(0, now - born - RING_SWEEP_MS) / RING_FADE_MS;
      const wide = Math.min(Math.PI * 0.98, angle * 2.2);
      stroke(circle(dir, wide + (angle - wide) * sweep), `rgba(${COLOR.ring}, ${0.6 * fade})`, 1.3);
    }
  };

  const drawMarkers = (now: number) => {
    ctx.fillStyle = COLOR.server;
    for (const { anchor } of results) {
      const v = toVec(anchor);
      if (dot(v, forward) <= 0) continue;
      ctx.beginPath();
      ctx.arc(screenX(v), screenY(v), 2, 0, 2 * Math.PI);
      ctx.fill();
    }
    if (!estimate || !final) return;
    const guess = toVec(estimate.center);
    stroke(circle(guess, Math.min(Math.PI * 0.98, estimate.radiusKm / EARTH_RADIUS_KM)), COLOR.guess, 1.5);
    if (truth) {
      const to = truth;
      const drawn = calm.matches ? 1 : ease((now - truthSince) / REVEAL_MS);
      stroke(Array.from({ length: 41 }, (_, i) => between(guess, to, (i / 40) * drawn)), COLOR.truth, 2, [5, 5]);
      if (drawn >= 1) marker(truth, COLOR.truth);
    }
    marker(guess, COLOR.guess);
  };

  const drawKnown = (now: number) => {
    if (estimate || clues.length > 0 || results.length > 0) return;
    known.forEach((at, i) => {
      if (dot(at, forward) <= 0) return;
      const [x, y] = [screenX(at), screenY(at)];
      const beat = calm.matches ? 0.7 : 0.7 + 0.3 * Math.sin(now / 700 + i * 1.7);
      const reach = Math.max(10, radius * 0.05);
      const glow = ctx.createRadialGradient(x, y, 0, x, y, reach);
      glow.addColorStop(0, `rgba(${heatColor(1)}, ${0.75 * beat})`);
      glow.addColorStop(1, `rgba(${heatColor(1)}, 0)`);
      ctx.fillStyle = glow;
      ctx.fillRect(x - reach, y - reach, 2 * reach, 2 * reach);
      ctx.beginPath();
      ctx.arc(x, y, 2.2, 0, 2 * Math.PI);
      ctx.fillStyle = "#fff3cf";
      ctx.fill();
    });
  };

  const drawRoute = (now: number) => {
    if (!route) return;
    const { from, to, since } = route;
    const drawn = calm.matches ? 1 : ease((now - since) / REVEAL_MS);
    stroke(Array.from({ length: 61 }, (_, i) => between(from, to, (i / 60) * drawn)), COLOR.route, 2.5);
    marker(from, COLOR.truth);
    if (drawn >= 1) marker(to, COLOR.route);
  };

  const drawClues = (now: number) => {
    for (const { at, name, angle, born } of clues) {
      const sweep = calm.matches ? 1 : ease((now - born) / RING_SWEEP_MS);
      const wide = Math.min(Math.PI * 0.98, angle * 2.2);
      stroke(circle(at, wide + (angle - wide) * sweep), `rgba(${COLOR.ring}, 0.5)`, 1.4);
      if (dot(at, forward) <= 0) continue;
      const [x, y] = [screenX(at), screenY(at)];
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, 2 * Math.PI);
      ctx.fillStyle = COLOR.server;
      ctx.fill();
      ctx.font = "600 12px system-ui, sans-serif";
      ctx.lineWidth = 3;
      ctx.strokeStyle = "rgba(7, 9, 13, 0.85)";
      ctx.strokeText(name, x + 7, y + 4);
      ctx.fillText(name, x + 7, y + 4);
    }
    for (const pin of pins) marker(pin.at, pin.color);
    if (answer) marker(answer, COLOR.truth);
  };

  /** Turns to a view that fits both places. */
  const flyToBoth = (a: Vec, b: Vec) => {
    const halfway = Math.sin(Math.acos(Math.max(-1, Math.min(1, dot(a, b)))) / 2);
    fly(toLatLon(between(a, b, 0.5)), Math.min(5, Math.max(1, 0.7 / Math.max(0.01, halfway))));
  };

  let previous = performance.now();
  const frame = (now: number) => {
    const elapsed = Math.min(100, now - previous);
    previous = now;
    if (flight) {
      const t = ease((now - flight.start) / (calm.matches ? 1 : 1600));
      const turn = ((flight.to.lon - flight.from.lon + 540) % 360) - 180;
      view = { lat: flight.from.lat + (flight.to.lat - flight.from.lat) * t, lon: flight.from.lon + turn * t };
      zoom = flight.zoomFrom + (flight.zoomTo - flight.zoomFrom) * t;
      if (t >= 1) flight = null;
    } else if (spinning && !calm.matches) {
      view = { lat: view.lat, lon: view.lon + SPIN_DEG_PER_MS * elapsed };
    }
    heatShown += (heat - heatShown) * (calm.matches ? 1 : 0.05);
    aim();
    ctx.clearRect(0, 0, width, height);
    drawStars();
    drawBody();
    drawCables(now);
    drawDots();
    drawShade();
    drawRings(now);
    drawKnown(now);
    drawMarkers(now);
    drawRoute(now);
    drawClues(now);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  // Drag to turn, scroll or pinch to zoom, click to pick a place.
  const pointers = new Map<number, { x: number; y: number }>();
  let travelled = 0;
  const gap = () => {
    const [a, b] = [...pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  const setZoom = (z: number) => {
    zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
  };
  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    travelled = pointers.size > 1 ? Infinity : 0;
    flight = null;
    spinning = false;
  });
  canvas.addEventListener("pointermove", (e) => {
    const last = pointers.get(e.pointerId);
    if (!last) return;
    const before = pointers.size === 2 ? gap() : 0;
    pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    if (pointers.size === 2) {
      if (before > 0) setZoom((zoom * gap()) / before);
      return;
    }
    const [dx, dy] = [e.offsetX - last.x, e.offsetY - last.y];
    travelled += Math.hypot(dx, dy);
    const perPixel = 1 / (radius * DEG);
    view = {
      lat: Math.max(-85, Math.min(85, view.lat + dy * perPixel)),
      lon: view.lon - (dx * perPixel) / Math.max(0.2, Math.cos(view.lat * DEG)),
    };
  });
  canvas.addEventListener("pointerup", (e) => {
    pointers.delete(e.pointerId);
    if (travelled > 5) return;
    const x = (e.offsetX - midX) / radius;
    const y = (midY - e.offsetY) / radius;
    const depth = 1 - x * x - y * y;
    if (depth <= 0) return;
    const z = Math.sqrt(depth);
    onPick(
      toLatLon([
        right[0] * x + up[0] * y + forward[0] * z,
        right[1] * x + up[1] * y + forward[1] * z,
        right[2] * x + up[2] * y + forward[2] * z,
      ]),
    );
  });
  canvas.addEventListener("pointercancel", (e) => pointers.delete(e.pointerId));
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      flight = null;
      setZoom(zoom * Math.exp(-e.deltaY * 0.0015));
    },
    { passive: false },
  );

  const fly = (at: LatLon, toZoom: number) => {
    spinning = false;
    const lon = ((((view.lon + 180) % 360) + 360) % 360) - 180;
    view = { lat: view.lat, lon };
    flight = { from: view, to: at, zoomFrom: zoom, zoomTo: toZoom, start: performance.now() };
  };

  const clearHeat = () => {
    target.fill(0);
    shown.fill(0);
  };

  return {
    setLand(mask) {
      dots = landDots(mask);
      target = new Float32Array(dots.length);
      shown = new Float32Array(dots.length);
    },
    setCables(list) {
      cables = list.flatMap((c) => c.lines.map(cableLine)).filter((c) => c.points.length > 1);
    },
    addReply(result) {
      if (result.maxKm < 15_000) {
        rings.push({ dir: toVec(result.anchor), angle: result.maxKm / EARTH_RADIUS_KM, born: performance.now() });
      }
    },
    setEstimate(nextResults, nextEstimate, isFinal) {
      results = [...nextResults];
      estimate = nextEstimate;
      final = isFinal;
      if (!nextEstimate) return;
      const servers = nextEstimate.calibrated.map((r) => ({ ...r, dir: toVec(r.anchor) }));
      for (let i = 0; i < dots.length; i++) {
        let sum = 0;
        for (const s of servers) {
          const km = EARTH_RADIUS_KM * Math.acos(Math.max(-1, Math.min(1, dot(dots[i], s.dir))));
          if (km > s.maxKm) {
            sum = Infinity;
            break;
          }
          sum += ((km - s.likelyKm) / s.sigmaKm) ** 2;
        }
        target[i] = sum === Infinity ? -1 : Math.min(1, Math.exp(-0.5 * sum - nextEstimate.peakLogL));
      }
    },
    setTruth(at) {
      truth = toVec(at);
      truthSince = performance.now();
      if (estimate) flyToBoth(toVec(estimate.center), truth);
    },
    setKnown(places) {
      known = places.map(toVec);
    },
    showRoute(from, to) {
      route = { from: toVec(from), to: toVec(to), since: performance.now() };
      flyToBoth(route.from, route.to);
    },
    setClues(next) {
      const before = new Map(clues.map((c) => [c.name, c.born]));
      const now = performance.now();
      clues = next.map(({ at, name, km }) => ({
        at: toVec(at),
        name,
        angle: Math.min(Math.PI * 0.98, km / EARTH_RADIUS_KM),
        born: before.get(name) ?? now,
      }));
    },
    setPins(next) {
      pins = next.map(({ at, heat }) => ({ at: toVec(at), color: `rgb(${heatColor(heat)})` }));
    },
    setAnswer(at) {
      answer = toVec(at);
    },
    flyTo: fly,
    setHeat(next) {
      heat = next;
    },
    setCovered(left, bottom) {
      covered = { left, bottom };
    },
    reset() {
      results = [];
      rings = [];
      estimate = null;
      final = false;
      truth = null;
      route = null;
      clues = [];
      pins = [];
      answer = null;
      heat = 0;
      clearHeat();
      spinning = true;
      flight = { from: view, to: { lat: 25, lon: view.lon }, zoomFrom: zoom, zoomTo: 1, start: performance.now() };
    },
  };
}
