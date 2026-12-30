// The player's own games, from cold to hot. Kept in their browser and never sent anywhere.
import { heatColor } from "../globe/colors.ts";
import { median } from "../stats.ts";
import { $ } from "../ui/dom.ts";
import { onUnitChange, roughly } from "../ui/units.ts";
import { SPOT_ON_KM, warmth } from "./round.ts";

const SAVE_KEY = "history";
const KEEP = 50;
/** How far off each game was, km, oldest first. */
let games: number[] = read();

function read(): number[] {
  try {
    const saved = JSON.parse(localStorage.getItem(SAVE_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((km) => Number.isFinite(km) && km >= 0).slice(-KEEP) : [];
  } catch {
    return [];
  }
}

const distance = (km: number) => (km < SPOT_ON_KM ? "spot on" : roughly(km));

function draw(): void {
  $("history").hidden = games.length === 0;
  if (games.length === 0) return;
  $("history-dots").replaceChildren(
    ...games.map((km, i) => {
      const dot = document.createElement("li");
      const label = `Game ${i + 1}: ${distance(km)}${km < SPOT_ON_KM ? "" : " off"}`;
      dot.title = label;
      dot.setAttribute("aria-label", label);
      dot.style.setProperty("--dot", heatColor(warmth(km)));
      return dot;
    }),
  );
  const count = `${games.length} ${games.length === 1 ? "game" : "games"}`;
  $("history-text").textContent = `${count} · best ${distance(Math.min(...games))} · typical ${distance(median(games))}`;
  $("history-clear").textContent = "Clear";
}
onUnitChange(draw);
draw();

function save(next: number[]): void {
  games = next.slice(-KEEP);
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(games));
  } catch {
    // It lasts until the page is closed.
  }
  draw();
}

export const addToHistory = (missKm: number): void => save([...games, missKm]);

// Asks once more, on the button itself.
$("history-clear").addEventListener("click", (event) => {
  const button = event.currentTarget as HTMLElement;
  if (button.textContent === "Clear") button.textContent = "Clear all games?";
  else save([]);
});
