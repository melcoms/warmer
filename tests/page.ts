// Runs the real page in a pretend browser. The servers, the database and the canvas are made up.
import { readFileSync } from "node:fs";
import { vi } from "vitest";
import { SERVERS } from "../src/data/servers.ts";
import type { GameUpload, LearnedRoute } from "../src/learn/routes.ts";
import type { Job, Timings } from "../src/probe/timing.ts";
import type { LatLon } from "../src/types.ts";
import { replyMs } from "./made-up.ts";

const HTML = readFileSync("index.html", "utf8");
const byUrl = new Map(SERVERS.map((s) => [s.url, s]));

/** What the world outside the page looks like. Tests change it before or during a game. */
export const outside = {
  /** Where the player is. Null if no server answers. */
  player: null as LatLon | null,
  learned: [] as LearnedRoute[],
  /** Files that won't load. */
  missing: new Set<string>(),
  /** Answers a saved game. */
  save: async (): Promise<Response> => new Response(null, { status: 204 }),
  /** Games that were sent to be saved. */
  saved: [] as GameUpload[],
  /** The device's own location, or an error code. */
  device: null as LatLon | number | null,
};

export const shared = vi.fn();
vi.mock("../src/ui/share-box.ts", () => ({ LINK: "https://warmer.test/", openShare: shared }));
vi.mock("../src/probe/stopwatch.ts", () => ({
  Stopwatch: class {
    async time({ url, count }: Job): Promise<Timings> {
      if (!outside.player) throw new Error("No answer");
      return { replies: Array(count).fill({ ms: replyMs(outside.player, byUrl.get(url)!), exact: true }) };
    }
    stop() {}
  },
}));

/** Accepts every instruction to draw. */
const pen = new Proxy({} as Record<string | symbol, unknown>, {
  get: (made, key) => {
    if (key in made) return made[key];
    if (key === "measureText") return (text: string) => ({ width: text.length * 8 });
    if (String(key).startsWith("create")) return () => ({ addColorStop() {} });
    return () => {};
  },
  set: (made, key, value) => ((made[key] = value), true),
});

async function serve(input: unknown, init?: RequestInit): Promise<Response> {
  const path = String(input);
  if (outside.missing.has(path)) return new Response("", { status: 404 });
  if (path === "/api/learned") return Response.json(outside.learned);
  if (path === "/api/games") {
    outside.saved.push(JSON.parse(String(init?.body)));
    return outside.save();
  }
  if (path.startsWith("/data/")) return new Response(readFileSync(`public${path}`, "utf8"));
  throw new Error(`Tests stay offline, but something asked for ${path}`);
}

let nextFrame: ((now: number) => void) | null = null;
/** Draws the globe once, so that a mistake in any of its layers shows up. */
export function drawGlobe(): void {
  const frame = nextFrame;
  nextFrame = null;
  frame?.(performance.now() + 5000);
}

/** Opens the page, as after a reload. What the browser saved is still there. */
export async function openPage(): Promise<void> {
  document.documentElement.innerHTML = HTML.replace(/^[\s\S]*?<html[^>]*>/, "").replace(/<script type="module"[\s\S]*?<\/script>/, "");
  document.body.dataset.view = "start";
  vi.stubGlobal("fetch", serve);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduced-motion"), addEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} });
  vi.stubGlobal("requestAnimationFrame", (frame: (now: number) => void) => ((nextFrame = frame), 1));
  vi.stubGlobal("isSecureContext", true);
  HTMLCanvasElement.prototype.getContext = (() => pen) as never;
  Element.prototype.scrollIntoView = () => {};
  Object.defineProperties(HTMLCanvasElement.prototype, {
    clientWidth: { configurable: true, get: () => 1200 },
    clientHeight: { configurable: true, get: () => 800 },
  });
  Object.defineProperty(navigator, "geolocation", {
    configurable: true,
    value: {
      getCurrentPosition(done: (p: unknown) => void, failed: (e: unknown) => void) {
        const { device } = outside;
        if (device === null || typeof device === "number") failed({ code: device ?? 2, PERMISSION_DENIED: 1 });
        else done({ coords: { latitude: device.lat, longitude: device.lon } });
      },
    },
  });
  vi.resetModules();
  await import("../src/main.ts");
}

export const el = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
export const text = (id: string): string => el(id).textContent!.replace(/\s+/g, " ").trim();
export const view = (): string => document.body.dataset.view!;
export const click = (id: string): void => el(id).click();

export async function until(expected: string): Promise<void> {
  await vi.waitFor(
    () => {
      if (view() !== expected) throw new Error(`Still showing "${view()}", not "${expected}"`);
    },
    { timeout: 10_000, interval: 5 },
  );
  drawGlobe();
}

export function type(id: string, value: string): void {
  const input = el<HTMLInputElement>(id);
  input.focus();
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
export const press = (id: string, key: string): boolean =>
  el(id).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
export const submit = (id: string): boolean => el(id).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

/** Plays up to the guess. */
export async function findMe(player: LatLon): Promise<void> {
  outside.player = player;
  click("run");
  await until("answer");
}
/** Says where the player really is. */
export function answer(city: string): void {
  type("city", city);
  submit("confirm");
}
