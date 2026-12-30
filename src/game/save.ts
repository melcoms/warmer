// Sends a confirmed game to be learned from, and says how that went.
import { cityKey } from "../data/cities.ts";
import type { GameUpload } from "../learn/routes.ts";
import type { Confirmed } from "./answer.ts";
import type { Round } from "./round.ts";

export interface Outcome {
  message: string;
  /** False if the player can't be where they said. */
  believed: boolean;
}

const NOT_SAVED: Outcome = { message: "This game couldn't be saved.", believed: true };

export async function saveGame(round: Round, { city, fromDevice }: Confirmed, missKm: number): Promise<Outcome> {
  const upload: GameUpload = {
    city: cityKey(city),
    missKm,
    fromDevice,
    times: Object.fromEntries(Object.entries(round.times).map(([id, ms]) => [id, Math.round(ms * 10) / 10])),
  };
  try {
    const response = await fetch("/api/games", { method: "POST", body: JSON.stringify(upload) });
    if (response.ok) return { message: "Thanks, games like this make guesses around here warmer.", believed: true };
    if (response.status === 429) return { message: "That's a lot of games in a row, so this one wasn't saved.", believed: true };
    const { error } = await response.json().catch(() => ({ error: "" }));
    if (error !== "impossible") return NOT_SAVED;
    return {
      message: `Nice try. Some servers answered too quickly for you to be in ${city.name}, unless you're on a VPN that comes out near ${round.city.name}.`,
      believed: false,
    };
  } catch {
    return NOT_SAVED;
  }
}
