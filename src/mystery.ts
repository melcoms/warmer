// The daily mystery city: real reply times from a hidden city, and six guesses to find it.
import { cityKey, findCity, nearestCity } from "./cities.ts";
import { createCityPicker } from "./city-picker.ts";
import { decodeBase64, haversineKm, MAX_FIBRE_KM_PER_MS } from "./geo.ts";
import { heatColor, type Globe } from "./globe.ts";
import type { Card } from "./share.ts";
import { LINK } from "./share.ts";
import type { City, LatLon } from "./types.ts";
import { roughly } from "./units.ts";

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

type Puzzle = [city: string, clues: [name: string, lat: number, lon: number, ms: number][]];
export interface MysteryTools {
  globe: Globe;
  show(view: "mystery" | "solved"): void;
  setHeat(heat: number): void;
  setBig(el: HTMLElement, text: string): void;
  share(card: Card, text: string): void;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const heatOf = (km: number) => Math.min(1, Math.max(0, Math.log(COLD_KM / Math.max(FOUND_KM, km)) / Math.log(COLD_KM / FOUND_KM)));
const wordFor = (km: number) => WORDS.find(([upTo]) => km <= upTo)![1];

/** Counts days in the player's own time zone. The first mystery was on 30 December 2026. */
function today(): number {
  const now = new Date();
  const day = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(1, Math.round((day - Date.UTC(2026, 11, 30)) / DAY_MS) + 1);
}

export function createMystery({ globe, show, setHeat, setBig, share }: MysteryTools) {
  const form = $<HTMLFormElement>("mystery-form");
  const input = $<HTMLInputElement>("mystery-city");
  const note = $("mystery-note");
  let number = 0;
  let clues: Puzzle[1] = [];
  let hidden: City | undefined;
  let guesses: City[] = [];
  let open = false;

  createCityPicker(input, $<HTMLUListElement>("mystery-cities"), () => null, () => (note.textContent = ""), () => {
    if (document.body.classList.contains("searching")) input.blur();
  });

  const off = (guess: LatLon) => haversineKm(guess, hidden!);
  const found = () => guesses.length > 0 && off(guesses[guesses.length - 1]) <= FOUND_KM;
  const over = () => found() || guesses.length >= GUESSES;

  function remember() {
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({ number, guesses: guesses.map(cityKey) }));
    } catch {
      // It just won't be there after a reload.
    }
  }

  function recall(): City[] {
    try {
      const saved = JSON.parse(localStorage.getItem(SAVE_KEY) ?? "null");
      if (saved?.number !== number || !Array.isArray(saved.guesses)) return [];
      return saved.guesses.map(findCity).filter((c: City | undefined) => c !== undefined).slice(0, GUESSES);
    } catch {
      return [];
    }
  }

  function draw() {
    const shown = clues.slice(0, over() ? clues.length : FIRST_CLUES + guesses.length);
    $("mystery-title").textContent = `Mystery city #${number}`;
    globe.setClues(shown.map(([name, lat, lon, ms]) => ({ at: { lat, lon }, name, km: (ms / 2) * MAX_FIBRE_KM_PER_MS })));
    globe.setPins(guesses.map((g) => ({ at: g, heat: heatOf(off(g)) })));
    $("mystery-clues").replaceChildren(
      ...shown.map(([name, , , ms]) => {
        const li = document.createElement("li");
        const time = document.createElement("b");
        time.textContent = `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`;
        li.append(name, " ", time);
        return li;
      }),
    );
    for (const list of document.querySelectorAll("[data-guesses]")) {
      list.replaceChildren(
        ...guesses.map((g, i) => {
          const km = off(g);
          const li = document.createElement("li");
          const spot = document.createElement("i");
          spot.style.backgroundColor = `rgb(${heatColor(heatOf(km))})`;
          const word = document.createElement("span");
          const before = i > 0 ? off(guesses[i - 1]) : undefined;
          word.textContent = wordFor(km) + (before === undefined || km <= FOUND_KM ? "" : km < before ? ", warmer" : km > before ? ", colder" : "");
          li.append(spot, g.name, word);
          return li;
        }),
      );
    }
    const left = GUESSES - guesses.length;
    $("mystery-left").textContent = `${left} ${left === 1 ? "guess" : "guesses"} left`;
    setHeat(guesses.length ? heatOf(off(guesses[guesses.length - 1])) : 0);
  }

  function describe() {
    if (!hidden || !over()) return;
    const best = Math.min(...guesses.map(off));
    $("mystery-how").textContent = found()
      ? `You found it in ${guesses.length === 1 ? "one guess" : `${guesses.length} guesses`}.`
      : `Your closest guess was ${roughly(best)} away.`;
  }

  function finish() {
    setBig($("mystery-answer"), hidden!.name);
    $("mystery-where").textContent = [hidden!.region, hidden!.country].filter(Boolean).join(", ");
    describe();
    globe.setAnswer(hidden!);
    globe.flyTo(hidden!, 1.8);
    show("solved");
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (over()) return;
    if (document.body.classList.contains("searching")) input.blur();
    const guess = findCity(input.value.trim());
    if (!guess) {
      note.textContent = "Pick a city from the list or on the globe.";
      return;
    }
    if (guesses.includes(guess)) {
      note.textContent = `You've already tried ${guess.name}.`;
      return;
    }
    guesses.push(guess);
    input.value = "";
    note.textContent = "";
    remember();
    draw();
    if (over()) finish();
  });

  $("mystery-share").addEventListener("click", () => {
    const won = found();
    const heats = guesses.map((g) => heatOf(off(g)));
    const squares = heats.map((h) => (h >= 1 ? "🔥" : h > 0.6 ? "🟧" : h > 0.3 ? "🟨" : "🟦")).join("");
    const count = `${guesses.length} ${guesses.length === 1 ? "guess" : "guesses"}`;
    share(
      {
        lead: `Mystery city #${number}`,
        big: won ? count : "Got away",
        sub: "Found only by how long servers take to answer",
        heat: won ? 1 - (guesses.length - 1) * 0.08 : 0.1,
        guesses: heats,
        allowed: GUESSES,
        ask: won ? "Can you beat me?" : "Can you find it?",
      },
      `Warmer mystery city #${number}: ${won ? count : "it got away"}\n${squares}\n${LINK}`,
    );
  });

  return {
    /** True while the globe should pick guesses. */
    isOpen: () => open && !over(),
    pick(at: LatLon) {
      input.value = cityKey(nearestCity(at).city);
      note.textContent = "";
    },
    /** Writes distances again after the unit changes. */
    describe,
    close() {
      open = false;
    },
    async start() {
      const response = await fetch("/data/mystery.json");
      if (!response.ok) throw new Error(`mystery.json: HTTP ${response.status}`);
      const puzzles: string[] = await response.json();
      number = today();
      const [key, itsClues] = JSON.parse(new TextDecoder().decode(decodeBase64(puzzles[(number - 1) % puzzles.length]))) as Puzzle;
      hidden = findCity(key);
      if (!hidden) throw new Error("Unknown mystery city");
      clues = itsClues;
      guesses = recall();
      open = true;
      input.value = "";
      note.textContent = "";
      globe.reset();
      draw();
      if (over()) finish();
      else show("mystery");
    },
  };
}
