import "./style.css";
import { bigCityNear, cityKey, findCity, nearestCity } from "./cities.ts";
import { createCityPicker } from "./city-picker.ts";
import { decodePeople, setLand, setLearner, setPeople, warmPrior } from "./estimator.ts";
import { haversineKm } from "./geo.ts";
import { createGlobe, REVEAL_MS } from "./globe.ts";
import { createMask, type LandFile } from "./land.ts";
import { createLearner, matchCity, MAX_CITY_KM, type GameUpload, type LearnedRoute } from "./learn.ts";
import { run, type Stage } from "./probe/index.ts";
import { PLANNED } from "./probe/plan.ts";
import serverList from "./servers.json";
import type { Anchor, Estimate, LatLon, PingResult } from "./types.ts";

const anchors: Anchor[] = serverList;
const STAGES: Record<Stage, string> = {
  scouts: "Sweeping the world",
  nearby: "Getting warmer",
  steady: "Your connection is jumpy, so timing them again",
  refine: "Double-checking the closest servers",
};
/** The globe turns towards the guess once this many servers have answered. */
const FOLLOW_AFTER = 6;
const FOLLOW_KM = 1200;
/** Furthest we'll reach from the guess for a city people have heard of. */
const NAME_WITHIN_KM = 150;
/** How far off we say we may be when the times match a city we know. */
const MATCH_KM = 40;

/** The page shows one of these at a time. Parts of the page list the views they belong to in data-on. */
type View = "start" | "measuring" | "answer" | "result";
const RUN_LABEL: Record<View, string> = {
  start: "Find me",
  measuring: "Find me",
  answer: "Skip and play again",
  result: "Play again",
};
/** Being this close is as warm as it gets, and this far off is stone cold. */
const HOT_KM = 60;
const COLD_KM = 5000;

type Unit = "mi" | "km";
const UNIT_KEY = "unit";
const KM_PER_MILE = 1.609344;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const panel = $("panel");
const runButton = $<HTMLButtonElement>("run");
const status = $("status");
const progress = $("progress");
const place = $("place");
const region = $("region");
const margin = $("margin");
const result = $("result");
const miss = $("miss");
const truth = $("truth");
const form = $<HTMLFormElement>("confirm");
const cityInput = $<HTMLInputElement>("city");
const locateButton = $<HTMLButtonElement>("locate");
const vpnInput = $<HTMLInputElement>("vpn");
const submitButton = $<HTMLButtonElement>("submit");
const verdict = $("verdict");
const serversBox = $<HTMLDetailsElement>("servers");
const serversBody = serversBox.querySelector("tbody")!;
/** Phones get a sheet at the bottom instead of a side panel. Same width as in style.css. */
const PHONE = matchMedia("(max-width: 760px)");
const CALM = matchMedia("(prefers-reduced-motion: reduce)");
const PRESS = matchMedia("(pointer: coarse)").matches ? "tap" : "click";
cityInput.placeholder = `Your city, or ${PRESS} the globe`;

let learned: LearnedRoute[] = [];
/** The city in the box came from the device and hasn't been changed since. */
let fromDevice = false;
let finished: { results: PingResult[]; estimate: Estimate } | null = null;

const globe = createGlobe($<HTMLCanvasElement>("globe"), (at) => {
  if (!finished || form.hidden || submitButton.disabled) return;
  fillCity(at);
});

function show(view: View) {
  document.body.dataset.view = view;
  for (const part of document.querySelectorAll<HTMLElement>("[data-on]")) {
    part.hidden = !part.dataset.on!.split(" ").includes(view);
  }
  runButton.textContent = RUN_LABEL[view];
  panel.scrollTop = 0;
}

/** Colours the page and the globe, from 0 (cold) to 1 (hot). */
function setHeat(heat: number) {
  document.documentElement.style.setProperty("--heat", heat.toFixed(3));
  globe.setHeat(heat);
}

/** 0 at COLD_KM or more, 1 at HOT_KM or less. */
const warmth = (km: number) =>
  Math.min(1, Math.max(0, Math.log(COLD_KM / Math.max(HOT_KM, km)) / Math.log(COLD_KM / HOT_KM)));

/** Keeps the globe in the middle of whatever the panel leaves free. */
function placeGlobe() {
  if (document.body.classList.contains("searching")) return;
  const { top, right } = panel.getBoundingClientRect();
  if (PHONE.matches) globe.setCovered(0, innerHeight - top);
  else globe.setCovered(right, 0);
}
new ResizeObserver(placeGlobe).observe(panel);
addEventListener("resize", placeGlobe);
placeGlobe();

/** Large text shrinks to fit its longest word. */
function setBig(el: HTMLElement, text: string, extraLetters = 0) {
  el.textContent = text;
  const longest = Math.max(...text.split(/[\s-]+/).map((word) => word.length));
  el.closest<HTMLElement>(".big")!.style.setProperty("--letters", String(Math.max(6, longest + extraLetters)));
}

/** Puts the nearest city in the box. False if there isn't one close enough. */
function fillCity(at: LatLon): boolean {
  fromDevice = false;
  const { city, km } = nearestCity(at);
  if (km > MAX_CITY_KM) {
    verdict.textContent = `There's no city on our list within ${roughly(MAX_CITY_KM)} of there.`;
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
}, () => {
  if (PHONE.matches) cityInput.blur();
});
// On phones the search takes over the screen while the keyboard is up.
cityInput.addEventListener("focus", () => document.body.classList.toggle("searching", PHONE.matches));
cityInput.addEventListener("blur", () => {
  document.body.classList.remove("searching");
  placeGlobe();
});
$("cancel").addEventListener("click", () => cityInput.blur());
// Browsers only share a location with secure pages.
locateButton.hidden = !(isSecureContext && "geolocation" in navigator);

async function load<T>(path: string, cache?: RequestCache): Promise<T> {
  const response = await fetch(path, { cache });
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
  load<LearnedRoute[]>("/api/learned", "no-store").then((routes) => {
    learned = routes;
    setLearner(createLearner(routes));
  }),
]).then((loaded) => {
  for (const l of loaded) if (l.status === "rejected") console.warn("Carrying on without:", l.reason);
  warmPrior();
});

/** Miles unless the player picked kilometres here before. */
let unit: Unit = "mi";
try {
  if (localStorage.getItem(UNIT_KEY) === "km") unit = "km";
} catch {
  // Storage can be blocked. Miles it is.
}
const unitName = () => (unit === "mi" ? "miles" : "km");
/** A distance in the player's unit, rounded to 10 when small and to 50 from 100 up. */
function rounded(km: number): number {
  const d = unit === "mi" ? km / KM_PER_MILE : km;
  return d < 100 ? Math.max(10, Math.round(d / 10) * 10) : Math.round(d / 50) * 50;
}
function roughly(km: number): string {
  return `${rounded(km).toLocaleString("en")} ${unitName()}`;
}

/** What the page is showing, kept so that it can be written again in the other unit. */
let guessed: { km: number; servers: number; delayMs?: number; matched: boolean } | null = null;
let missed: { km: number; from: string } | null = null;
let count = 0;

function writeDistances() {
  for (const button of document.querySelectorAll<HTMLElement>("[data-unit]")) {
    button.setAttribute("aria-pressed", String(button.dataset.unit === unit));
  }
  for (const el of document.querySelectorAll<HTMLElement>("[data-mi]")) el.textContent = el.dataset[unit]!;
  $("unit").textContent = unitName();
  if (guessed) {
    margin.textContent =
      `Give or take ${roughly(guessed.km)}, from ${guessed.servers} servers.` +
      (guessed.matched ? " Your times match earlier games from there." : "") +
      (guessed.delayMs === undefined ? "" : ` Your connection adds about ${Math.round(guessed.delayMs)} ms to every reply.`);
  }
  if (missed) {
    result.setAttribute("aria-label", `The guess was ${roughly(missed.km)} from ${missed.from}.`);
    count++; // stops any count that is still running
    setBig(miss, rounded(missed.km).toLocaleString("en"), 3);
  }
}
$("units").addEventListener("click", (event) => {
  const picked = (event.target as HTMLElement).dataset.unit as Unit | undefined;
  if (!picked || picked === unit) return;
  unit = picked;
  try {
    localStorage.setItem(UNIT_KEY, unit);
  } catch {
    // It still changes for this visit.
  }
  writeDistances();
});
writeDistances();

/** Counts up to the distance while the globe draws the line. */
function countUp(km: number) {
  if (CALM.matches) return;
  const mine = ++count;
  const total = rounded(km);
  const start = performance.now();
  const step = (now: number) => {
    if (count !== mine) return;
    const t = Math.min(1, Math.max(0, now - start) / REVEAL_MS);
    miss.textContent = Math.round(total * (1 - (1 - t) ** 3)).toLocaleString("en");
    if (t < 1) requestAnimationFrame(step);
  };
  miss.textContent = "0";
  requestAnimationFrame(step);
}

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
  show("measuring");
  verdict.textContent = "";
  status.textContent = "Getting ready…";
  progress.style.setProperty("--done", "0");
  globe.reset();
  setHeat(0);
  await ready;

  let stage: Stage = "scouts";
  const heard = new Set<string>();
  const showStatus = () => {
    const count = stage === "scouts" || stage === "nearby" ? ` ${heard.size} of ${PLANNED} servers, picked from ${anchors.length}` : "";
    status.textContent = `${STAGES[stage]}…${count}`;
  };
  let facing: Estimate["center"] | null = null;

  const { results, estimate: worked } = await run({
    anchors,
    onStage(next) {
      stage = next;
      showStatus();
    },
    onReply(result, all, interim) {
      heard.add(result.anchor.id);
      showStatus();
      const done = Math.min(1, heard.size / PLANNED);
      progress.style.setProperty("--done", done.toFixed(3));
      setHeat(0.35 * done + 0.55 * done * warmth(interim.radiusKm));
      globe.addReply(result);
      globe.setEstimate(all, interim, false);
      if (all.length >= FOLLOW_AFTER && (!facing || haversineKm(facing, interim.center) > FOLLOW_KM)) {
        facing = interim.center;
        globe.flyTo(facing, 1.2);
      }
    },
  });

  runButton.disabled = false;
  if (!worked) {
    show("start");
    status.textContent = "No servers answered. Check your connection, or an ad blocker may be in the way.";
    return;
  }
  const known = matchCity(
    learned,
    worked.center,
    results.map((r) => r.anchor),
    Object.fromEntries(results.map((r) => [r.anchor.id, r.rttMs])),
  );
  const estimate = known ? { ...worked, center: { lat: known.lat, lon: known.lon }, radiusKm: MATCH_KM } : worked;
  finished = { results, estimate };
  globe.setEstimate(results, estimate, true);
  globe.flyTo(estimate.center, estimate.radiusKm < 300 ? 4 : estimate.radiusKm < 800 ? 2.6 : 1.5);
  status.textContent = "";
  const { center, radiusKm, overheadMs } = estimate;
  const { city: near, km: nearKm } = known ? { city: known, km: 0 } : bigCityNear(center, Math.min(radiusKm, NAME_WITHIN_KM));
  setBig(place, near.name);
  region.textContent = [near.region, near.country].filter(Boolean).join(", ");
  guessed = { km: radiusKm + nearKm, servers: estimate.calibrated.length, delayMs: overheadMs, matched: known !== undefined };
  missed = null;
  writeDistances();
  setHeat(0.35 + 0.55 * warmth(radiusKm));
  renderServers(results);
  serversBox.open = false;
  setFormDisabled(false);
  show("answer");
  cityInput.value = "";
  fromDevice = false;
}

async function confirmCity(event: SubmitEvent) {
  event.preventDefault();
  if (!finished) return;
  if (PHONE.matches) cityInput.blur();
  const city = findCity(cityInput.value.trim());
  if (!city) {
    verdict.textContent = `Pick a city from the list, or ${PRESS} the globe.`;
    return;
  }
  const { results, estimate } = finished;
  setFormDisabled(true);
  globe.setTruth(city);
  const missKm = Math.round(haversineKm(estimate.center, city));
  truth.textContent = `from ${cityKey(city)}.`;
  missed = { km: missKm, from: cityKey(city) };
  writeDistances();
  verdict.textContent = "";
  serversBox.open = false;
  show("result");
  setHeat(warmth(missKm));
  countUp(missKm);
  result.focus({ preventScroll: true });
  const game = finished;
  // The answer from the server may arrive after the player has started another game.
  const say = (text: string) => {
    if (finished === game) verdict.textContent = text;
  };
  if (vpnInput.checked) {
    say("VPN games aren't used for learning, so nothing was saved.");
    return;
  }
  const upload: GameUpload = {
    city: cityKey(city),
    missKm,
    fromDevice,
    times: Object.fromEntries(results.map((r) => [r.anchor.id, Math.round(r.rttMs * 10) / 10])),
  };
  try {
    const response = await fetch("/api/games", { method: "POST", body: JSON.stringify(upload) });
    if (response.ok) {
      say("Thanks, games like this make guesses around here warmer.");
      return;
    }
    const { error } = await response.json().catch(() => ({ error: "" }));
    say(
      error === "impossible"
        ? `Nice try. Some servers answered too quickly for you to be in ${city.name}, unless you're on a VPN.`
        : response.status === 429
          ? "That's a lot of games in a row, so this one wasn't saved."
          : "This game couldn't be saved.",
    );
  } catch {
    say("This game couldn't be saved.");
  }
}

runButton.addEventListener("click", () => {
  play().catch((error) => {
    console.error(error);
    show("start");
    status.textContent = "Something went wrong. Try again.";
    runButton.disabled = false;
  });
});
locateButton.addEventListener("click", useMyLocation);
form.addEventListener("submit", confirmCity);
