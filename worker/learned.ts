// Turns saved games into learned routes, and hands them out.
import type { LearnedRoute } from "../src/learn/routes.ts";
import type { CfRequest, Context, Env, Statement } from "./env.ts";
import { currentWeek } from "./week.ts";

/** Single games are deleted after this long. */
const KEEP_WEEKS = 4;
/** A route needs this many games before it is learned, so no route comes from a single game. */
const MIN_GAMES = 3;
/** A learned route is deleted when no new games have updated it for this long. */
const KEEP_LEARNED_WEEKS = 26;
/** How long Cloudflare keeps its copy of the routes for all providers. */
const LEARNED_CACHE_SECONDS = 300;

/** Learned routes for the visitor's own internet provider, plus those for all providers together. */
export async function getLearned(request: CfRequest, env: Env, ctx: Context): Promise<Response> {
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
export async function deleteOld(env: Env): Promise<void> {
  const cutoff = currentWeek() - KEEP_WEEKS;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM times WHERE game IN (SELECT id FROM games WHERE week <= ?)").bind(cutoff),
    env.DB.prepare("DELETE FROM games WHERE week <= ?").bind(cutoff),
    env.DB.prepare("DELETE FROM learned WHERE week <= ?").bind(currentWeek() - KEEP_LEARNED_WEEKS),
  ]);
}

export async function learn(env: Env): Promise<void> {
  await env.DB.batch([learnStatement(env, "games.isp"), learnStatement(env, "0")]);
}
