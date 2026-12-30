// The player's own games, from cold to hot. Kept in their browser and never sent anywhere.
import { cityKey, findCity } from "../data/cities.ts";
import { COLOR, heatColor } from "../globe/colors.ts";
import { median } from "../stats.ts";
import type { City, LatLon } from "../types.ts";
import { $ } from "../ui/dom.ts";
import { globe, setHeat } from "../ui/scene.ts";
import { onUnitChange, roughly } from "../ui/units.ts";
import { SPOT_ON_KM, warmth } from "./round.ts";

const SAVE_KEY = "history";
const KEEP = 50;
const DAY_MS = 24 * 60 * 60 * 1000;

interface Game {
  /** How far off the guess was. */
  km: number;
  /** The rest is missing from games played before it was kept. */
  details?: {
    /** When, in ms since 1970. */
    when: number;
    /** City keys. */
    guess: string;
    city: string;
    /** The middle of the guess, which can be some way from the city it was named after. */
    lat: number;
    lon: number;
  };
}
/** Oldest first. */
let games: Game[] = read();

function read(): Game[] {
  try {
    const saved = JSON.parse(localStorage.getItem(SAVE_KEY) ?? "[]");
    if (!Array.isArray(saved)) return [];
    // At first only the distance was kept.
    const all: Game[] = saved.map((g) => (typeof g === "number" ? { km: g } : g));
    return all.filter((g) => Number.isFinite(g?.km) && g.km >= 0).slice(-KEEP);
  } catch {
    return [];
  }
}

const isSpotOn = (km: number) => km < SPOT_ON_KM;
const distance = (km: number) => (isSpotOn(km) ? "spot on" : roughly(km));

function whenText(ms: number): string {
  const then = new Date(ms);
  const time = then.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const daysAgo = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / DAY_MS);
  if (daysAgo === 0) return `Today, ${time}`;
  if (daysAgo === 1) return `Yesterday, ${time}`;
  return `${then.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
}

/** Shows a past guess and the real city on the globe, with the line between them. */
function showOnGlobe({ km, details }: Game): void {
  const city = details && findCity(details.city);
  if (!city) return;
  globe.reset();
  setHeat(warmth(km));
  globe.route.show(city, details, COLOR.guess);
}

function dotFor({ km }: Game): HTMLElement {
  const dot = document.createElement("i");
  dot.className = "dot";
  dot.style.setProperty("--dot", heatColor(warmth(km)));
  return dot;
}

function rowFor(game: Game): HTMLLIElement {
  const { km, details } = game;
  const li = document.createElement("li");
  const row = document.createElement("button");
  row.type = "button";
  const guess = document.createElement("span");
  const when = document.createElement("small");
  const off = document.createElement("b");
  guess.textContent = details ? (findCity(details.guess)?.name ?? details.guess) : "Not kept";
  when.textContent = details ? whenText(details.when) : "An earlier game";
  off.textContent = isSpotOn(km) ? "Spot on" : roughly(km);
  guess.append(when);
  row.append(dotFor(game), guess, off);
  row.disabled = !details;
  row.addEventListener("click", () => showOnGlobe(game));
  li.append(row);
  return li;
}

function draw(): void {
  $("history").hidden = games.length === 0;
  if (games.length === 0) return;
  const misses = games.map((g) => g.km);
  const count = `${games.length} ${games.length === 1 ? "game" : "games"}`;
  $("history-text").textContent = `${count} · best ${distance(Math.min(...misses))} · typical ${distance(median(misses))}`;
  $("history-dots").replaceChildren(...games.map(dotFor));
  $("history-rows").replaceChildren(...[...games].reverse().map(rowFor));
  $("history-clear").textContent = "Clear";
}
onUnitChange(draw);
draw();

function save(next: Game[]): void {
  games = next.slice(-KEEP);
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(games));
  } catch {
    // It lasts until the page is closed.
  }
  draw();
}

export function addToHistory(km: number, guess: City, center: LatLon, city: City): void {
  const round = (degrees: number) => Math.round(degrees * 100) / 100;
  const details = { when: Date.now(), guess: cityKey(guess), city: cityKey(city), lat: round(center.lat), lon: round(center.lon) };
  save([...games, { km, details }]);
}

$("history-dots").addEventListener("click", () => {
  const list = $<HTMLDetailsElement>("history-list");
  list.open = !list.open;
});

// Asks once more, on the button itself.
$("history-clear").addEventListener("click", (event) => {
  const button = event.currentTarget as HTMLElement;
  if (button.textContent === "Clear") button.textContent = "Clear all games?";
  else save([]);
});
