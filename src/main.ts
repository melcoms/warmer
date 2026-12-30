import "./style.css";
import { bigCityNear, cityKey, findCity, nearestCity } from "./cities.ts";
import { createCityPicker } from "./city-picker.ts";
import { decodePeople, setLand, setLearner, setPeople, warmPrior } from "./estimator.ts";
import { haversineKm } from "./geo.ts";
import { createGlobe } from "./globe.ts";
import { createMask, type LandFile } from "./land.ts";
import { createLearner, MAX_CITY_KM, type GameUpload, type LearnedRoute } from "./learn.ts";
import { run, type Stage } from "./probe/index.ts";
import { PLANNED } from "./probe/plan.ts";
import serverList from "./servers.json";
import type { Anchor, Estimate, LatLon, PingResult } from "./types.ts";

const anchors: Anchor[] = serverList;
const STAGES: Record<Stage, string> = {
  scouts: "Sweeping the world",
  nearby: "Getting warmer",
  refine: "Double-checking the closest servers",
};
/** The globe turns towards the guess once this many servers have answered. */
const FOLLOW_AFTER = 6;
const FOLLOW_KM = 1200;
/** Furthest we'll reach from the guess for a city people have heard of. */
const NAME_WITHIN_KM = 150;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const runButton = $<HTMLButtonElement>("run");
const status = $("status");
const answer = $("answer");
const detail = $("detail");
const form = $<HTMLFormElement>("confirm");
const cityInput = $<HTMLInputElement>("city");
const locateButton = $<HTMLButtonElement>("locate");
const vpnInput = $<HTMLInputElement>("vpn");
const submitButton = $<HTMLButtonElement>("submit");
const verdict = $("verdict");
const serversBox = $<HTMLDetailsElement>("servers");
const serversBody = serversBox.querySelector("tbody")!;

/** The city in the box came from the device and hasn't been changed since. */
let fromDevice = false;
let finished: { results: PingResult[]; estimate: Estimate } | null = null;

const globe = createGlobe($<HTMLCanvasElement>("globe"), (at) => {
  if (!finished || form.hidden || submitButton.disabled) return;
  fillCity(at);
});

/** Puts the nearest city in the box. False if there isn't one close enough. */
function fillCity(at: LatLon): boolean {
  fromDevice = false;
  const { city, km } = nearestCity(at);
  if (km > MAX_CITY_KM) {
    verdict.textContent = `There's no city on our list within ${MAX_CITY_KM} km of there.`;
    return false;
  }
  cityInput.value = cityKey(city);
  verdict.textContent = "";
  return true;
}

function useMyLocation() {
  const game = finished;
  locateButton.disabled = true;
  verdict.textContent = "Asking your device…";
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      if (finished !== game || submitButton.disabled) return;
      locateButton.disabled = false;
      // Only the city is kept. The position itself goes no further than this function.
      fromDevice = fillCity({ lat: coords.latitude, lon: coords.longitude });
    },
    (error) => {
      if (finished !== game || submitButton.disabled) return;
      locateButton.disabled = false;
      verdict.textContent =
        error.code === error.PERMISSION_DENIED
          ? "No problem. Pick your city instead."
          : "Your device couldn't tell. Pick your city instead.";
    },
    { enableHighAccuracy: false, timeout: 15_000, maximumAge: 600_000 },
  );
}

createCityPicker(cityInput, $<HTMLUListElement>("cities"), () => finished?.estimate.center ?? null, () => {
  fromDevice = false;
});
// Browsers only share a location with secure pages.
locateButton.hidden = !(isSecureContext && "geolocation" in navigator);

async function load<T>(path: string): Promise<T> {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
}

// Everything here is optional: if a file is missing, the guess just gets a little worse.
const ready = Promise.allSettled([
  load<LandFile>("/data/land.json").then((file) => {
    globe.setLand(createMask(file.land));
    setLand(createMask(file.coast));
  }),
  load<Parameters<typeof decodePeople>[0]>("/data/people.json").then((file) => setPeople(decodePeople(file))),
  load<{ cables: { lines: number[][] }[] }>("/data/cables.json").then((file) => globe.setCables(file.cables)),
  load<LearnedRoute[]>("/api/learned").then((routes) => setLearner(createLearner(routes))),
]).then((loaded) => {
  for (const l of loaded) if (l.status === "rejected") console.warn("Carrying on without:", l.reason);
  warmPrior();
});

const roundKm = (km: number) => (km < 100 ? Math.max(10, Math.round(km / 10) * 10) : Math.round(km / 50) * 50).toLocaleString("en");

function renderServers(results: PingResult[]) {
  serversBody.replaceChildren(
    ...[...results]
      .sort((a, b) => a.rttMs - b.rttMs)
      .map((r) => {
        const tr = document.createElement("tr");
        for (const text of [r.anchor.city, r.anchor.provider, r.rttMs.toFixed(r.rttMs < 10 ? 1 : 0)]) {
          tr.insertCell().textContent = text;
        }
        return tr;
      }),
  );
}

function setFormDisabled(disabled: boolean) {
  for (const el of [submitButton, cityInput, vpnInput, locateButton]) el.disabled = disabled;
}

async function play() {
  runButton.disabled = true;
  finished = null;
  form.hidden = serversBox.hidden = true;
  answer.textContent = detail.textContent = verdict.textContent = "";
  status.textContent = "Getting ready…";
  globe.reset();
  await ready;

  let stage: Stage = "scouts";
  const heard = new Set<string>();
  const showStatus = () => {
    status.textContent = `${STAGES[stage]}… ${heard.size} of about ${PLANNED} servers`;
  };
  let facing: Estimate["center"] | null = null;

  const { results, estimate } = await run({
    anchors,
    onStage(next) {
      stage = next;
      showStatus();
    },
    onReply(result, all, interim) {
      heard.add(result.anchor.id);
      showStatus();
      globe.addReply(result);
      globe.setEstimate(all, interim, false);
      if (all.length >= FOLLOW_AFTER && (!facing || haversineKm(facing, interim.center) > FOLLOW_KM)) {
        facing = interim.center;
        globe.flyTo(facing, 1.2);
      }
    },
  });

  runButton.disabled = false;
  runButton.textContent = "Play again";
  if (!estimate) {
    status.textContent = "No servers answered. Check your connection, or an ad blocker may be in the way.";
    return;
  }
  finished = { results, estimate };
  globe.setEstimate(results, estimate, true);
  globe.flyTo(estimate.center, estimate.radiusKm < 300 ? 4 : estimate.radiusKm < 800 ? 2.6 : 1.5);
  status.textContent = `${results.length} servers answered.`;
  const { center, radiusKm, overheadMs } = estimate;
  const { city: near, km: nearKm } = bigCityNear(center, Math.min(radiusKm, NAME_WITHIN_KM));
  answer.textContent = `You're somewhere near ${cityKey(near)}.`;
  detail.textContent =
    `Give or take ${roundKm(radiusKm + nearKm)} km.` +
    (overheadMs === undefined ? "" : ` Your connection adds about ${Math.round(overheadMs)} ms to every reply.`);
  renderServers(results);
  serversBox.hidden = form.hidden = false;
  setFormDisabled(false);
  cityInput.value = "";
  fromDevice = false;
}

async function confirmCity(event: SubmitEvent) {
  event.preventDefault();
  if (!finished) return;
  const city = findCity(cityInput.value.trim());
  if (!city) {
    verdict.textContent = "Pick a city from the list, or click the globe.";
    return;
  }
  const { results, estimate } = finished;
  setFormDisabled(true);
  globe.setTruth(city);
  const missKm = Math.round(haversineKm(estimate.center, city));
  const off = `The guess was ${roundKm(missKm)} km off.`;
  if (vpnInput.checked) {
    verdict.textContent = `${off} VPN games aren't used for learning, so nothing was saved.`;
    return;
  }
  verdict.textContent = off;
  const upload: GameUpload = {
    city: cityKey(city),
    missKm,
    fromDevice,
    times: Object.fromEntries(results.map((r) => [r.anchor.id, Math.round(r.rttMs * 10) / 10])),
  };
  try {
    const response = await fetch("/api/games", { method: "POST", body: JSON.stringify(upload) });
    if (response.ok) {
      verdict.textContent = `${off} Thanks, the next guess around here will be a little warmer.`;
      return;
    }
    const { error } = await response.json().catch(() => ({ error: "" }));
    verdict.textContent =
      error === "impossible"
        ? `Nice try. Some servers answered too quickly for you to be in ${city.name}, unless you're on a VPN.`
        : response.status === 429
          ? `${off} That's a lot of games in a row, so this one wasn't saved.`
          : `${off} It couldn't be saved.`;
  } catch {
    verdict.textContent = `${off} It couldn't be saved.`;
  }
}

runButton.addEventListener("click", () => {
  play().catch((error) => {
    console.error(error);
    status.textContent = "Something went wrong. Try again.";
    runButton.disabled = false;
  });
});
locateButton.addEventListener("click", useMyLocation);
form.addEventListener("submit", confirmCity);
