// Saves confirmed games and hands back what they taught us. Everything else is a static file.
import type { CfRequest, Context, Env } from "./env.ts";
import { saveGame } from "./games.ts";
import { deleteOld, getLearned, learn } from "./learned.ts";

const API_HEADERS = {
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
};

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
