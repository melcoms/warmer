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
type CfRequest = Request & { cf?: { asn?: number; asOrganization?: string } };

const anchors: Anchor[] = serverList;
const MAX_BODY = 10_000;
const MAX_RTT_MS = 6000;
/** Single games are deleted after this long. Only the learned routes stay. */
const KEEP_WEEKS = 4;

const currentWeek = () => Math.floor(Date.now() / (7 * 24 * 60 * 60 * 1000));
const reject = (reason: string) => Response.json({ error: reason }, { status: 400 });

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
  // The address is only used to count recent submissions. It is never stored.
  const { success } = await env.GAME_LIMIT.limit({ key: request.headers.get("CF-Connecting-IP") ?? "unknown" });
  if (!success) return Response.json({ error: "too many" }, { status: 429 });

  const text = await request.text();
  if (text.length > MAX_BODY) return reject("too large");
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
async function getLearned(request: CfRequest, env: Env): Promise<Response> {
  const isp = request.cf?.asn ?? 0;
  const { results } = await env.DB.prepare(
    "SELECT city, server, extra_km, games, isp FROM learned WHERE isp IN (0, ?)",
  )
    .bind(isp)
    .all<{ city: string; server: string; extra_km: number; games: number; isp: number }>();
  const routes = results.map(
    (r): LearnedRoute => [r.city, r.server, Math.round(r.extra_km), r.games, r.isp === 0 ? 0 : 1],
  );
  return Response.json(routes, { headers: { "Cache-Control": "private, max-age=3600" } });
}

/** The middle value of recent games for each city and server, per provider or for all together. */
function learnStatement(env: Env, isp: "games.isp" | "0"): Statement {
  return env.DB.prepare(
    `INSERT INTO learned (city, isp, server, extra_km, games)
     SELECT city, isp, server, AVG(extra_km), MAX(total) FROM (
       SELECT city, isp, server, extra_km,
         ROW_NUMBER() OVER (PARTITION BY city, isp, server ORDER BY extra_km) AS place,
         COUNT(*) OVER (PARTITION BY city, isp, server) AS total
       FROM (
         SELECT games.city AS city, ${isp} AS isp, times.server AS server, times.extra_km AS extra_km
         FROM times JOIN games ON games.id = times.game
         WHERE games.week > ?${isp === "0" ? "" : " AND games.isp <> 0"}
       )
     )
     WHERE place IN ((total + 1) / 2, (total + 2) / 2)
     GROUP BY city, isp, server
     ON CONFLICT (city, isp, server) DO UPDATE SET extra_km = excluded.extra_km, games = excluded.games
     WHERE excluded.games >= MIN(learned.games, 5)`,
  ).bind(currentWeek() - KEEP_WEEKS);
}

async function learn(env: Env): Promise<void> {
  const cutoff = currentWeek() - KEEP_WEEKS;
  await env.DB.batch([
    learnStatement(env, "games.isp"),
    learnStatement(env, "0"),
    env.DB.prepare("DELETE FROM times WHERE game IN (SELECT id FROM games WHERE week <= ?)").bind(cutoff),
    env.DB.prepare("DELETE FROM games WHERE week <= ?").bind(cutoff),
  ]);
}

export default {
  async fetch(request: CfRequest, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/games" && request.method === "POST") return saveGame(request, env);
    if (pathname === "/api/learned" && request.method === "GET") return getLearned(request, env);
    if (pathname.startsWith("/api/")) return new Response("Not found", { status: 404 });
    return env.ASSETS.fetch(request);
  },
  async scheduled(_event: unknown, env: Env): Promise<void> {
    await learn(env);
  },
};
