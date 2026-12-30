// Saves confirmed games.
import { findCity } from "../src/data/cities.ts";
import { SERVERS } from "../src/data/servers.ts";
import { MAX_SURFACE_KM } from "../src/geo.ts";
import { extraDistances, isImpossible, MIN_SERVERS, type GameUpload } from "../src/learn/routes.ts";
import type { CfRequest, Env } from "./env.ts";
import { isFromOurPage, networkOf, readBody } from "./request.ts";
import { currentWeek } from "./week.ts";

const MAX_BODY_BYTES = 10_000;
const MAX_RTT_MS = 6000;

const reject = (reason: string, status = 400) => Response.json({ error: reason }, { status });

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

export async function saveGame(request: CfRequest, env: Env): Promise<Response> {
  if (!isFromOurPage(request)) return reject("forbidden", 403);
  // The address is only used to count recent submissions. It is never stored.
  const { success } = await env.GAME_LIMIT.limit({ key: networkOf(request.headers.get("CF-Connecting-IP") ?? "unknown") });
  if (!success) return reject("too many", 429);

  const text = await readBody(request, MAX_BODY_BYTES);
  if (text === null) return reject("too large");
  const upload = readUpload(text);
  if (!upload) return reject("bad request");
  const city = findCity(upload.city);
  if (!city) return reject("unknown city");

  const { times } = upload;
  const timed = SERVERS.filter((a) => {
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
