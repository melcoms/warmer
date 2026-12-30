// Picks the route worth telling the player about.
import { haversineKm } from "../geo.ts";
import type { Anchor, LatLon } from "../types.ts";
import { extraDistances, type Times } from "./routes.ts";

/** A route has to look this much longer than usual before it's worth telling the player about, km. */
const STRANGE_KM = 1500;

/** The server whose route seems to wander furthest, and how far away its reply time makes it look. */
export function strangestRoute(from: LatLon, anchors: Anchor[], times: Times): { anchor: Anchor; km: number; seemsKm: number } | undefined {
  const extra = extraDistances(from, anchors, times);
  let strangest: { anchor: Anchor; km: number; seemsKm: number } | undefined;
  let most = STRANGE_KM;
  for (const anchor of anchors) {
    const more = extra.get(anchor.id)!;
    if (anchor.trial || more < most) continue;
    most = more;
    const km = haversineKm(from, anchor);
    strangest = { anchor, km, seemsKm: km + more };
  }
  return strangest;
}
