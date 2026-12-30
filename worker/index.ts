// Saves confirmed games and hands back what they taught us. Everything else is a static file.
import { findCity } from "../src/cities.ts";
import { MAX_SURFACE_KM } from "../src/geo.ts";
import { extraDistances, isImpossible, MIN_SERVERS, type GameUpload, type LearnedRoute } from "../src/learn.ts";
import serverList from "../src/servers.json";
import type { Anchor } from "../src/types.ts";

interface Statement {
  bind(...values: unknown[]): Statement;
  all<T>(): Promise<{ results: T[] }>;
}
interface Env {
  DB: { prepare(sql: string): Statement; batch(statements: Statement[]): Promise<unknown> };
  GAME_LIMIT: { limit(options: { key: string }): Promise<{ success: boolean }> };
  ASSETS: { fetch(request: Request): Promise<Response> };
}
interface Context {
  waitUntil(promise: Promise<unknown>): void;
}
type CfRequest = Request & { cf?: { asn?: number; asOrganization?: string } };

const anchors: Anchor[] = serverList;
const MAX_BODY_BYTES = 10_000;
const MAX_RTT_MS = 6000;
/** Single games are deleted after this long. */
const KEEP_WEEKS = 4;
/** A route needs this many games before it is learned, so no route comes from a single game. */
const MIN_GAMES = 3;
/** A learned route is deleted when no new games have updated it for this long. */
const KEEP_LEARNED_WEEKS = 26;
/** How long Cloudflare keeps its copy of the routes for all providers. */
const LEARNED_CACHE_SECONDS = 300;
const API_HEADERS = {
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
};

const currentWeek = () => Math.floor(Date.now() / (7 * 24 * 60 * 60 * 1000));
const reject = (reason: string) => Response.json({ error: reason }, { status: 400 });

/** True if the request came from our own page. Browsers set these headers, and other sites can't change them. */
function isFromOurPage(request: Request): boolean {
  const site = request.headers.get("Sec-Fetch-Site");
  if (site !== null) return site === "same-origin";
  return request.headers.get("Origin") === new URL(request.url).origin;
}

/** One IPv6 connection has a whole /64 of addresses to use, so those count as one. */
function networkOf(ip: string): string {
  if (!ip.includes(":") || ip.includes(".")) return ip;
  const [left, right] = ip.split("::").map((half) => (half ? half.split(":") : []));
  const groups = right ? [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right] : left;
  return groups
    .slice(0, 4)
    .map((group) => parseInt(group, 16).toString(16))
    .join(":");
}

/** The request body as text, or null as soon as it passes the size limit. */
async function readBody(request: Request): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

function readUpload(text: string): GameUpload | null {
  try {
    const body = JSON.parse(text);
    if (typeof body?.city !== "string" || typeof body.times !== "object" || body.times === null) return null;
    if (typeof body.fromDevice !== "boolean") return null;
    if (typeof body.missKm !== "number" || !(body.missKm >= 0 && body.missKm <= MAX_SURFACE_KM)) return null;
    return body;
  } catch {
    return null;
  }
}

async function saveGame(request: CfRequest, env: Env): Promise<Response> {
  if (!isFromOurPage(request)) return Response.json({ error: "forbidden" }, { status: 403 });
  // The address is only used to count recent submissions. It is never stored.
  const { success } = await env.GAME_LIMIT.limit({ key: networkOf(request.headers.get("CF-Connecting-IP") ?? "unknown") });
  if (!success) return Response.json({ error: "too many" }, { status: 429 });

  const text = await readBody(request);
  if (text === null) return reject("too large");
  const upload = readUpload(text);
  if (!upload) return reject("bad request");
  const city = findCity(upload.city);
  if (!city) return reject("unknown city");

  const { times } = upload;
  const timed = anchors.filter((a) => {
    const rtt = Object.hasOwn(times, a.id) ? times[a.id] : null;
    return typeof rtt === "number" && rtt > 0 && rtt <= MAX_RTT_MS;
  });
  if (timed.length < MIN_SERVERS) return reject("not enough servers");
  if (isImpossible(city, timed, times)) return reject("impossible");

  const extra = extraDistances(city, timed, times);
  const rows = timed.map((a) => [a.id, times[a.id], extra.get(a.id)]);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO games (week, city, isp, isp_name, miss_km, from_device) VALUES (?, ?, ?, ?, ?, ?)").bind(
      currentWeek(),
      upload.city,
      request.cf?.asn ?? 0,
      request.cf?.asOrganization ?? "",
      Math.round(upload.missKm),
      upload.fromDevice ? 1 : 0,
    ),
    // A batch is one transaction, so the highest id is the game just added.
    env.DB.prepare(
      `INSERT INTO times (game, server, rtt_ms, extra_km)
       SELECT (SELECT MAX(id) FROM games), value ->> 0, value ->> 1, value ->> 2 FROM json_each(?)`,
    ).bind(JSON.stringify(rows)),
  ]);
  return new Response(null, { status: 204 });
}

/** Learned routes for the visitor's own internet provider, plus those for all providers together. */
async function getLearned(request: CfRequest, env: Env, ctx: Context): Promise<Response> {
  const isp = request.cf?.asn ?? 0;
  const [everyone, own] = await Promise.all([
    routesForEveryone(request, env, ctx),
    isp === 0 ? [] : readRoutes(env, isp),
  ]);
  return Response.json([...everyone, ...own], {
    headers: { "Cache-Control": "no-store" },
  });
}

async function readRoutes(env: Env, isp: number): Promise<LearnedRoute[]> {
  const { results } = await env.DB.prepare("SELECT city, server, extra_km, games FROM learned WHERE isp = ?")
    .bind(isp)
    .all<{ city: string; server: string; extra_km: number; games: number }>();
  return results.map((r) => [r.city, r.server, Math.round(r.extra_km), r.games, isp === 0 ? 0 : 1]);
}

/** Every visitor needs the routes for all providers together, so Cloudflare keeps a copy between visits. */
async function routesForEveryone(request: Request, env: Env, ctx: Context): Promise<LearnedRoute[]> {
  const cache = (caches as CacheStorage & { default: Cache }).default;
  const key = new URL("/api/learned/everyone", request.url).href;
  const saved = await cache.match(key);
  if (saved) return saved.json();
  const routes = await readRoutes(env, 0);
  const copy = Response.json(routes, { headers: { "Cache-Control": `public, max-age=${LEARNED_CACHE_SECONDS}` } });
  ctx.waitUntil(cache.put(key, copy));
  return routes;
}

/** The middle value of recent games for each city and server, per provider or for all together. */
function learnStatement(env: Env, isp: "games.isp" | "0"): Statement {
  return env.DB.prepare(
    `INSERT INTO learned (city, isp, server, extra_km, games, week)
     SELECT city, isp, server, AVG(extra_km), MAX(total), ?2 FROM (
       SELECT city, isp, server, extra_km,
         ROW_NUMBER() OVER (PARTITION BY city, isp, server ORDER BY extra_km) AS place,
         COUNT(*) OVER (PARTITION BY city, isp, server) AS total
       FROM (
         SELECT games.city AS city, ${isp} AS isp, times.server AS server, times.extra_km AS extra_km
         FROM times JOIN games ON games.id = times.game
         WHERE games.week > ?1${isp === "0" ? "" : " AND games.isp <> 0"}
       )
     )
     WHERE total >= ${MIN_GAMES} AND place IN ((total + 1) / 2, (total + 2) / 2)
     GROUP BY city, isp, server
     ON CONFLICT (city, isp, server) DO UPDATE SET extra_km = excluded.extra_km, games = excluded.games, week = excluded.week
     WHERE excluded.games >= MIN(learned.games, 5)`,
  ).bind(currentWeek() - KEEP_WEEKS, currentWeek());
}

/** Kept apart from learning, so a failure there can't stop old games being deleted. */
async function deleteOld(env: Env): Promise<void> {
  const cutoff = currentWeek() - KEEP_WEEKS;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM times WHERE game IN (SELECT id FROM games WHERE week <= ?)").bind(cutoff),
    env.DB.prepare("DELETE FROM games WHERE week <= ?").bind(cutoff),
    env.DB.prepare("DELETE FROM learned WHERE week <= ?").bind(currentWeek() - KEEP_LEARNED_WEEKS),
  ]);
}

async function learn(env: Env): Promise<void> {
  await env.DB.batch([learnStatement(env, "games.isp"), learnStatement(env, "0")]);
}

async function handleApi(request: CfRequest, env: Env, ctx: Context, pathname: string): Promise<Response> {
  if (pathname === "/api/games" && request.method === "POST") return saveGame(request, env);
  if (pathname === "/api/learned" && request.method === "GET") return getLearned(request, env, ctx);
  return new Response("Not found", { status: 404 });
}

export default {
  async fetch(request: CfRequest, env: Env, ctx: Context): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    const response = await handleApi(request, env, ctx, pathname);
    for (const [name, value] of Object.entries(API_HEADERS)) response.headers.set(name, value);
    return response;
  },
  async scheduled(_event: unknown, env: Env): Promise<void> {
    await deleteOld(env);
    await learn(env);
  },
};
