// Sends a confirmed game to be learned from, and says how that went.
import { cityKey } from "../data/cities.ts";
import type { GameUpload } from "../learn/routes.ts";
import type { Confirmed } from "./answer.ts";
import type { Round } from "./round.ts";

const NOT_SAVED = "This game couldn't be saved.";

export async function saveGame(round: Round, { city, fromDevice }: Confirmed, missKm: number): Promise<string> {
  const upload: GameUpload = {
    city: cityKey(city),
    missKm,
    fromDevice,
    times: Object.fromEntries(Object.entries(round.times).map(([id, ms]) => [id, Math.round(ms * 10) / 10])),
  };
  try {
    const response = await fetch("/api/games", { method: "POST", body: JSON.stringify(upload) });
    if (response.ok) return "Thanks, games like this make guesses around here warmer.";
    if (response.status === 429) return "That's a lot of games in a row, so this one wasn't saved.";
    const { error } = await response.json().catch(() => ({ error: "" }));
    return error === "impossible"
      ? `Nice try. Some servers answered too quickly for you to be in ${city.name}, unless you're on a VPN that comes out near ${round.city.name}.`
      : NOT_SAVED;
  } catch {
    return NOT_SAVED;
  }
}
