// Finds the player: times the servers, shows progress, and works out the city.
import { bigCityNear } from "../data/cities.ts";
import { SERVERS } from "../data/servers.ts";
import { haversineKm } from "../geo.ts";
import { matchCity } from "../learn/match.ts";
import { PLANNED } from "../probe/choose.ts";
import { run, type Stage } from "../probe/index.ts";
import type { LatLon } from "../types.ts";
import { $ } from "../ui/dom.ts";
import { writeFacts } from "../ui/facts.ts";
import { clearScene, globe, setHeat } from "../ui/scene.ts";
import { setStatus, show } from "../ui/views.ts";
import { learned, ready } from "./assets.ts";
import { warmth, type Round } from "./round.ts";

const STAGES: Record<Stage, string> = {
  scouts: "Sweeping the world",
  nearby: "Getting warmer",
  steady: "Your connection is jumpy, so timing them again",
  refine: "Double-checking the closest servers",
};
/** The globe turns toward the guess once this many servers have answered. */
const FOLLOW_AFTER = 6;
const FOLLOW_KM = 1200;
/** Furthest we'll reach from the guess for a city people have heard of. */
export const NAME_WITHIN_KM = 150;
/** How far off we say we may be when the times match a city we know. */
const MATCH_KM = 40;

/** Plays the measuring part of a round. Null if no server answered. */
export async function findPlayer(): Promise<Round | null> {
  show("measuring");
  setStatus("Getting ready…");
  $("progress").style.setProperty("--done", "0");
  $("facts").replaceChildren();
  clearScene();
  await ready;

  let stage: Stage = "scouts";
  const heard = new Set<string>();
  const showStatus = () => {
    const counting = stage === "scouts" || stage === "nearby";
    setStatus(`${STAGES[stage]}…${counting ? ` ${heard.size} of ${PLANNED} servers, picked from ${SERVERS.length}` : ""}`);
  };
  let facing: LatLon | null = null;

  const { results, estimate } = await run({
    anchors: SERVERS,
    onStage(next) {
      stage = next;
      showStatus();
    },
    onReply(result, all, interim) {
      heard.add(result.anchor.id);
      showStatus();
      const done = Math.min(1, heard.size / PLANNED);
      $("progress").style.setProperty("--done", done.toFixed(3));
      setHeat(0.35 * done + 0.55 * done * warmth(interim.radiusKm));
      writeFacts(interim, bigCityNear(interim.center, Math.min(interim.radiusKm, NAME_WITHIN_KM)).city.name);
      globe.addReply(result);
      globe.setEstimate(all, interim, false);
      if (all.length >= FOLLOW_AFTER && (!facing || haversineKm(facing, interim.center) > FOLLOW_KM)) {
        facing = interim.center;
        globe.camera.flyTo(facing, 1.2);
      }
    },
  });
  if (!estimate) return null;

  const times = Object.fromEntries(results.map((r) => [r.anchor.id, r.rttMs]));
  const known = matchCity(learned, estimate.center, results.map((r) => r.anchor), times);
  if (known) {
    const sure = { ...estimate, center: { lat: known.lat, lon: known.lon }, radiusKm: MATCH_KM };
    return { results, times, estimate: sure, city: known, cityKm: 0, matched: true, current: true };
  }
  const { city, km } = bigCityNear(estimate.center, Math.min(estimate.radiusKm, NAME_WITHIN_KM));
  return { results, times, estimate, city, cityKm: km, matched: false, current: true };
}
