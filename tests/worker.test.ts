import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { findCity } from "../src/data/cities.ts";
import { SERVERS } from "../src/data/servers.ts";
import type { GameUpload } from "../src/learn/routes.ts";
import type { CfRequest, Env } from "../worker/env.ts";
import worker from "../worker/index.ts";
import { isFromOurPage, networkOf, readBody } from "../worker/request.ts";
import { createDatabase } from "./database.ts";
import { timesFrom } from "./made-up.ts";

const SITE = "https://warmer.test";
const NAIROBI = findCity("Nairobi, Kenya")!;
const TIMED = SERVERS.slice(0, 30);
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const WEEK = 3000;

let db: ReturnType<typeof createDatabase>;
let env: Env;
let limitKeys: string[];
let isAllowed: boolean;
/** Cloudflare's cache. */
let cached: Map<string, Response>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: WEEK * WEEK_MS });
  db = createDatabase();
  limitKeys = [];
  isAllowed = true;
  cached = new Map();
  vi.stubGlobal("caches", {
    default: {
      match: async (key: string) => cached.get(key)?.clone(),
      put: async (key: string, response: Response) => void cached.set(key, response),
    },
  });
  env = {
    DB: db.DB,
    GAME_LIMIT: {
      async limit({ key }) {
        limitKeys.push(key);
        return { success: isAllowed };
      },
    },
    ASSETS: { fetch: async () => new Response("the page") },
  };
});
afterEach(() => {
  vi.useRealTimers();
});

const game = (more: Partial<GameUpload> = {}): GameUpload => ({
  city: "Nairobi, Kenya",
  missKm: 42.4,
  fromDevice: false,
  times: timesFrom(NAIROBI, TIMED),
  ...more,
});

interface Visit {
  method?: string;
  body?: string;
  isp?: number;
  headers?: Record<string, string>;
}
async function visit(path: string, { method = "GET", body, isp, headers }: Visit = {}) {
  const request: CfRequest = new Request(SITE + path, {
    method,
    body,
    headers: { "Sec-Fetch-Site": "same-origin", "CF-Connecting-IP": "203.0.113.9", ...headers },
  });
  if (isp !== undefined) Object.assign(request, { cf: { asn: isp, asOrganization: `Provider ${isp}` } });
  const waiting: Promise<unknown>[] = [];
  const response = await worker.fetch(request, env, { waitUntil: (promise) => void waiting.push(promise) });
  await Promise.all(waiting);
  return response;
}
const send = (upload: unknown, more: Visit = {}) =>
  visit("/api/games", { method: "POST", body: JSON.stringify(upload), isp: 64500, ...more });

/** Saves a game in which every route took this much extra. */
async function addGame(extraKm: number, { isp = 64500, week = WEEK, city = "Nairobi, Kenya", server = "a" } = {}) {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO games (week, city, isp, isp_name, miss_km, from_device) VALUES (?, ?, ?, '', 0, 0)").bind(week, city, isp),
    env.DB.prepare("INSERT INTO times (game, server, rtt_ms, extra_km) SELECT MAX(id), ?, 1, ? FROM games").bind(server, extraKm),
  ]);
}
const runSchedule = () => worker.scheduled({}, env);
const learned = () => db.rows("SELECT city, isp, server, extra_km, games FROM learned ORDER BY isp, city, server");

describe("saving a game", () => {
  test("keeps the city, the provider, the week and the times", async () => {
    const response = await send(game({ fromDevice: true }));
    expect(response.status).toBe(204);
    expect(db.rows("SELECT * FROM games")).toEqual([
      { id: 1, week: WEEK, city: "Nairobi, Kenya", isp: 64500, isp_name: "Provider 64500", miss_km: 42, from_device: 1 },
    ]);
    const times = db.rows("SELECT * FROM times");
    expect(times).toHaveLength(TIMED.length);
    expect(times.every((t) => t.game === 1 && typeof t.extra_km === "number")).toBe(true);
  });

  test("never keeps the player's address", async () => {
    await send(game());
    const everything = JSON.stringify([db.rows("SELECT * FROM games"), db.rows("SELECT * FROM times")]);
    expect(everything).not.toContain("203.0.113");
    expect(limitKeys).toEqual(["203.0.113.9"]);
  });

  test("ties the times to the right game", async () => {
    await send(game());
    await send(game({ times: timesFrom(NAIROBI, SERVERS.slice(0, 10)) }));
    expect(db.rows("SELECT game, COUNT(*) AS servers FROM times GROUP BY game")).toEqual([
      { game: 1, servers: 30 },
      { game: 2, servers: 10 },
    ]);
  });

  test("works if Cloudflare doesn't know the provider", async () => {
    await send(game(), { isp: undefined });
    expect(db.rows("SELECT isp, isp_name FROM games")).toEqual([{ isp: 0, isp_name: "" }]);
  });

  test("ignores servers it doesn't know and times that make no sense", async () => {
    const times = { ...game().times, unknown: 10, constructor: 10, [TIMED[0].id]: -5, [TIMED[1].id]: 60_000 };
    await send(game({ times }));
    expect(db.rows("SELECT COUNT(*) AS n FROM times")).toEqual([{ n: TIMED.length - 2 }]);
  });
});

describe("refusing a game", () => {
  const cases: [name: string, upload: unknown, error: string][] = [
    ["without a city", { ...game(), city: undefined }, "bad request"],
    ["without times", { ...game(), times: null }, "bad request"],
    ["with a distance below zero", game({ missKm: -1 }), "bad request"],
    ["with a distance beyond the far side of the world", game({ missKm: 20_100 }), "bad request"],
    ["without saying where the city came from", { ...game(), fromDevice: "yes" }, "bad request"],
    ["that isn't a game", null, "bad request"],
    ["from an unknown city", game({ city: "Atlantis" }), "unknown city"],
    ["with too few servers", game({ times: timesFrom(NAIROBI, SERVERS.slice(0, 7)) }), "not enough servers"],
    ["that light couldn't have managed", game({ city: "Tokyo, Japan" }), "impossible"],
    ["that's too large", { ...game(), extra: "x".repeat(10_000) }, "too large"],
  ];
  test.each(cases)("%s", async (_name, upload, error) => {
    const response = await send(upload);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error });
    expect(db.rows("SELECT * FROM games")).toEqual([]);
  });

  test("that isn't even JSON", async () => {
    const response = await visit("/api/games", { method: "POST", body: "{" });
    expect(await response.json()).toEqual({ error: "bad request" });
  });

  test("sent by another website", async () => {
    expect((await send(game(), { headers: { "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);
    expect(limitKeys).toEqual([]);
  });

  test("after too many in a row", async () => {
    isAllowed = false;
    expect((await send(game())).status).toBe(429);
    expect(db.rows("SELECT * FROM games")).toEqual([]);
  });
});

describe("learning, every hour", () => {
  test("takes the middle game, for the provider and for everyone", async () => {
    for (const km of [100, 5000, 300]) await addGame(km);
    await runSchedule();
    const route = { city: "Nairobi, Kenya", server: "a", extra_km: 300, games: 3 };
    expect(learned()).toEqual([{ ...route, isp: 0 }, { ...route, isp: 64500 }]);
  });

  test("takes the average of the middle two if the number is even", async () => {
    for (const km of [100, 200, 400, 9000]) await addGame(km);
    await runSchedule();
    expect(learned()[0]).toMatchObject({ extra_km: 300, games: 4 });
  });

  test("never learns from fewer than three games", async () => {
    for (const km of [100, 200]) await addGame(km);
    await runSchedule();
    expect(learned()).toEqual([]);
  });

  test("three providers with one game each only teach something about everyone", async () => {
    for (const isp of [64500, 64501, 64502]) await addGame(100, { isp });
    await runSchedule();
    expect(learned()).toEqual([{ city: "Nairobi, Kenya", isp: 0, server: "a", extra_km: 100, games: 3 }]);
  });

  test("an unknown provider only counts toward everyone", async () => {
    for (const km of [100, 200, 300]) await addGame(km, { isp: 0 });
    await runSchedule();
    expect(learned().map((r) => r.isp)).toEqual([0]);
  });

  test("keeps cities and servers apart", async () => {
    for (const km of [100, 200, 300]) {
      await addGame(km);
      await addGame(km * 10, { city: "Tokyo, Japan" });
      await addGame(km * 2, { server: "b" });
    }
    await runSchedule();
    const forEveryone = learned().filter((r) => r.isp === 0);
    expect(forEveryone.map((r) => [r.city, r.server, r.extra_km])).toEqual([
      ["Nairobi, Kenya", "a", 200],
      ["Nairobi, Kenya", "b", 400],
      ["Tokyo, Japan", "a", 2000],
    ]);
  });

  test("running twice changes nothing", async () => {
    for (const km of [100, 200, 300]) await addGame(km);
    await runSchedule();
    const first = learned();
    await runSchedule();
    expect(learned()).toEqual(first);
  });

  test("a few new games don't replace what many have taught", async () => {
    for (let i = 0; i < 9; i++) await addGame(100);
    await runSchedule();
    vi.setSystemTime((WEEK + 4) * WEEK_MS); // the first nine have been deleted by now
    for (let i = 0; i < 4; i++) await addGame(900, { week: WEEK + 4 });
    await runSchedule();
    expect(learned()[0]).toMatchObject({ extra_km: 100, games: 9 });
    await addGame(900, { week: WEEK + 4 });
    await runSchedule();
    expect(learned()[0]).toMatchObject({ extra_km: 900, games: 5 });
  });
});

describe("forgetting", () => {
  test("deletes games and their times after four weeks", async () => {
    await addGame(1, { week: WEEK - 4 });
    await addGame(2, { week: WEEK - 3 });
    await runSchedule();
    expect(db.rows("SELECT week FROM games")).toEqual([{ week: WEEK - 3 }]);
    expect(db.rows("SELECT extra_km FROM times")).toEqual([{ extra_km: 2 }]);
  });

  test("deletes a learned route when nobody has confirmed it for half a year", async () => {
    for (const km of [100, 200, 300]) await addGame(km);
    await runSchedule();
    vi.setSystemTime((WEEK + 25) * WEEK_MS);
    await runSchedule();
    expect(learned()).toHaveLength(2);
    vi.setSystemTime((WEEK + 26) * WEEK_MS);
    await runSchedule();
    expect(learned()).toEqual([]);
  });
});

describe("handing out what was learned", () => {
  beforeEach(async () => {
    for (const km of [100, 200.4, 300]) await addGame(km);
    await runSchedule();
  });
  const read = async (isp?: number) => (await visit("/api/learned", { isp })).json();

  test("gives everyone's routes, and those of the visitor's own provider", async () => {
    expect(await read(64500)).toEqual([
      ["Nairobi, Kenya", "a", 200, 3, 0],
      ["Nairobi, Kenya", "a", 200, 3, 1],
    ]);
    expect(await read(64999)).toEqual([["Nairobi, Kenya", "a", 200, 3, 0]]);
    expect(await read()).toEqual([["Nairobi, Kenya", "a", 200, 3, 0]]);
  });

  test("caches everyone's routes, but never a provider's", async () => {
    await read(64500);
    expect([...cached.keys()]).toEqual([`${SITE}/api/learned/everyone`]);
    await env.DB.batch([env.DB.prepare("DELETE FROM learned")]);
    expect(await read(64500)).toEqual([["Nairobi, Kenya", "a", 200, 3, 0]]);
    expect((await visit("/api/learned")).headers.get("Cache-Control")).toBe("no-store");
  });
});

describe("addresses", () => {
  test("other paths are left to the page", async () => {
    expect(await (await visit("/")).text()).toBe("the page");
  });

  test("anything else under /api/ doesn't exist", async () => {
    for (const [path, method] of [["/api/", "GET"], ["/api/games", "GET"], ["/api/learned", "POST"]]) {
      expect((await visit(path, { method })).status, `${method} ${path}`).toBe(404);
    }
  });

  test("answers can't be used as a page", async () => {
    const { headers } = await visit("/api/learned");
    expect(headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
  });
});

describe("checking requests", () => {
  const from = (headers: Record<string, string>) => isFromOurPage(new Request(`${SITE}/api/games`, { headers }));

  test("believes the browser about which site asked", () => {
    expect(from({ "Sec-Fetch-Site": "same-origin" })).toBe(true);
    expect(from({ "Sec-Fetch-Site": "same-site" })).toBe(false);
    expect(from({ "Sec-Fetch-Site": "cross-site", Origin: SITE })).toBe(false);
  });

  test("falls back to the origin for older browsers", () => {
    expect(from({ Origin: SITE })).toBe(true);
    expect(from({ Origin: "https://other.test" })).toBe(false);
    expect(from({})).toBe(false);
  });

  test("counts an IPv6 network as one address", () => {
    expect(networkOf("203.0.113.9")).toBe("203.0.113.9");
    expect(networkOf("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2");
    expect(networkOf("2001:db8:1:2::9")).toBe("2001:db8:1:2");
    expect(networkOf("2001:0db8:0001:0002::")).toBe("2001:db8:1:2");
    expect(networkOf("2001:db8::1")).toBe("2001:db8:0:0");
    expect(networkOf("::1")).toBe("0:0:0:0");
    expect(networkOf("::ffff:203.0.113.9")).toBe("::ffff:203.0.113.9");
  });

  test("stops reading a body that's too long", async () => {
    const body = (text: string) => new Request(SITE, { method: "POST", body: text });
    expect(await readBody(body("héllo"), 6)).toBe("héllo");
    expect(await readBody(body("héllo"), 5)).toBeNull();
    expect(await readBody(new Request(SITE), 5)).toBe("");
  });
});
