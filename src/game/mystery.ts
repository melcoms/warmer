// The daily mystery city: real reply times from a hidden city, and six guesses to find it.
import { cityKey, findCity, nearestCity } from "../data/cities.ts";
import { decodeBase64, haversineKm, MAX_FIBRE_KM_PER_MS } from "../geo.ts";
import { heatColor } from "../globe/colors.ts";
import type { City, LatLon } from "../types.ts";
import { createCityPicker, leaveSearch } from "../ui/city-picker.ts";
import { $, PRESS, setBig } from "../ui/dom.ts";
import { clearScene, globe, setHeat } from "../ui/scene.ts";
import { LINK, openShare } from "../ui/share-box.ts";
import { onUnitChange, roughly } from "../ui/units.ts";
import { show } from "../ui/views.ts";
import { land, loadMystery } from "./assets.ts";
import { warmth } from "./round.ts";

const GUESSES = 6;
/** Clues shown at the start. Every wrong guess adds one, each closer than the last. */
const FIRST_CLUES = 3;
/** Close enough to count as found. */
const FOUND_KM = 80;
const COLD_KM = 8000;
const SAVE_KEY = "mystery";
const DAY_MS = 24 * 60 * 60 * 1000;
const WORDS: [upToKm: number, word: string][] = [
  [FOUND_KM, "Found it"],
  [250, "Burning"],
  [600, "Hot"],
  [1200, "Warm"],
  [2500, "Cool"],
  [5000, "Cold"],
  [Infinity, "Freezing"],
];

/** How mystery.json holds each day's city, base64-encoded. */
type Puzzle = [city: string, clues: [server: string, lat: number, lon: number, ms: number][]];

const heatOf = (km: number) => warmth(km, FOUND_KM, COLD_KM);
const wordFor = (km: number) => WORDS.find(([upTo]) => km <= upTo)![1];
const countOf = (guesses: number) => `${guesses} ${guesses === 1 ? "guess" : "guesses"}`;

/** Counts days in the player's own time zone. The first mystery was on 30 December 2026. */
function today(): number {
  const now = new Date();
  const day = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(1, Math.round((day - Date.UTC(2026, 11, 30)) / DAY_MS) + 1);
}

/** One day's game, without the page: the clues, the guesses and whether it's over. */
class Mystery {
  readonly guesses: City[];

  private constructor(
    readonly number: number,
    readonly city: City,
    private clues: Puzzle[1],
  ) {
    this.guesses = this.recall();
  }

  static async load(): Promise<Mystery> {
    const puzzles = await loadMystery();
    const number = today();
    const text = new TextDecoder().decode(decodeBase64(puzzles[(number - 1) % puzzles.length]));
    const [key, clues] = JSON.parse(text) as Puzzle;
    const city = findCity(key);
    if (!city) throw new Error("Unknown mystery city");
    return new Mystery(number, city, clues);
  }

  /** How far a guess is from the hidden city, km. */
  off(guess: LatLon): number {
    return haversineKm(guess, this.city);
  }
  get last(): City | undefined {
    return this.guesses[this.guesses.length - 1];
  }
  get found(): boolean {
    return this.last !== undefined && this.off(this.last) <= FOUND_KM;
  }
  get over(): boolean {
    return this.found || this.guesses.length >= GUESSES;
  }
  get shownClues(): Puzzle[1] {
    return this.over ? this.clues : this.clues.slice(0, FIRST_CLUES + this.guesses.length);
  }

  guess(city: City): void {
    this.guesses.push(city);
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({ number: this.number, guesses: this.guesses.map(cityKey) }));
    } catch {
      // It just won't be there after a reload.
    }
  }

  /** Today's guesses from before a reload. */
  private recall(): City[] {
    try {
      const saved = JSON.parse(localStorage.getItem(SAVE_KEY) ?? "null");
      if (saved?.number !== this.number || !Array.isArray(saved.guesses)) return [];
      return saved.guesses.map(findCity).filter((c: City | undefined) => c !== undefined).slice(0, GUESSES);
    } catch {
      return [];
    }
  }
}

const form = $<HTMLFormElement>("mystery-form");
const note = $("mystery-note");
const input = createCityPicker(form.querySelector(".picker")!, { onEdit: () => (note.textContent = "") });
input.placeholder = `Which city? Or ${PRESS} the globe`;
let game: Mystery | null = null;

function clueItem([server, , , ms]: Puzzle[1][number]): HTMLLIElement {
  const li = document.createElement("li");
  const time = document.createElement("b");
  time.textContent = `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`;
  li.append(server, " ", time);
  return li;
}

/** A guess with its colour, its word, and whether it was warmer than the one before. */
function guessItem(guess: City, km: number, before?: number): HTMLLIElement {
  const li = document.createElement("li");
  const spot = document.createElement("i");
  spot.style.backgroundColor = `rgb(${heatColor(heatOf(km))})`;
  const word = document.createElement("span");
  let trend = "";
  if (before !== undefined && km > FOUND_KM && km !== before) trend = km < before ? ", warmer" : ", colder";
  word.textContent = wordFor(km) + trend;
  li.append(spot, guess.name, word);
  return li;
}

function draw(m: Mystery): void {
  const clues = m.shownClues;
  globe.clues.set(clues.map(([name, lat, lon, ms]) => ({ at: { lat, lon }, name, km: (ms / 2) * MAX_FIBRE_KM_PER_MS })));
  globe.clues.setPins(m.guesses.map((g) => ({ at: g, heat: heatOf(m.off(g)) })));
  setHeat(m.last ? heatOf(m.off(m.last)) : 0);
  $("mystery-title").textContent = `Mystery city #${m.number}`;
  $("mystery-clues").replaceChildren(...clues.map(clueItem));
  for (const list of document.querySelectorAll("[data-guesses]")) {
    list.replaceChildren(...m.guesses.map((g, i) => guessItem(g, m.off(g), i > 0 ? m.off(m.guesses[i - 1]) : undefined)));
  }
  $("mystery-left").textContent = `${countOf(GUESSES - m.guesses.length)} left`;
}

function describe(): void {
  if (!game?.over) return;
  const { guesses, found } = game;
  $("mystery-how").textContent = found
    ? `You found it in ${guesses.length === 1 ? "one guess" : countOf(guesses.length)}.`
    : `Your closest guess was ${roughly(Math.min(...guesses.map((g) => game!.off(g))))} away.`;
}
onUnitChange(describe);

function reveal({ city }: Mystery): void {
  setBig($("mystery-answer"), city.name);
  $("mystery-where").textContent = [city.region, city.country].filter(Boolean).join(", ");
  describe();
  globe.clues.setAnswer(city);
  globe.camera.flyTo(city, 1.8);
  show("solved");
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!game || game.over) return;
  leaveSearch(input);
  const guess = findCity(input.value.trim());
  if (!guess) {
    note.textContent = "Pick a city from the list or on the globe.";
    return;
  }
  if (game.guesses.includes(guess)) {
    note.textContent = `You've already tried ${guess.name}.`;
    return;
  }
  game.guess(guess);
  input.value = "";
  note.textContent = "";
  draw(game);
  if (game.over) reveal(game);
});

$("mystery-share").addEventListener("click", () => {
  if (!game) return;
  const { number, guesses, found } = game;
  const heats = guesses.map((g) => heatOf(game!.off(g)));
  const squares = heats.map((h) => (h >= 1 ? "🔥" : h > 0.6 ? "🟧" : h > 0.3 ? "🟨" : "🟦")).join("");
  const count = countOf(guesses.length);
  const card = {
    lead: `Mystery city #${number}`,
    big: found ? count : "Got away",
    sub: "Found only by how long servers take to answer",
    heat: found ? 1 - (guesses.length - 1) * 0.08 : 0.1,
    guesses: heats,
    allowed: GUESSES,
    ask: found ? "Can you beat me?" : "Can you find it?",
  };
  void openShare(card, `Warmer mystery city #${number}: ${found ? count : "it got away"}\n${squares}\n${LINK}`, land);
});

export const mystery = {
  /** The globe should pick guesses. */
  isOpen: () => game !== null && !game.over,
  pick(at: LatLon): void {
    input.value = cityKey(nearestCity(at).city);
    note.textContent = "";
  },
  async open(): Promise<void> {
    const loaded = await Mystery.load();
    game = loaded;
    input.value = "";
    note.textContent = "";
    clearScene();
    draw(loaded);
    if (loaded.over) reveal(loaded);
    else show("mystery");
  },
  close(): void {
    game = null;
  },
};
