// Shows how close the guess was, or where a VPN comes out.
import { cityKey } from "../data/cities.ts";
import { haversineKm } from "../geo.ts";
import { CALM, REVEAL_MS } from "../globe/motion.ts";
import { strangestRoute } from "../learn/strangest.ts";
import type { City } from "../types.ts";
import { $, setBig } from "../ui/dom.ts";
import { globe, setHeat } from "../ui/scene.ts";
import { LINK, openShare } from "../ui/share-box.ts";
import { onUnitChange, rounded, roughly, unitName } from "../ui/units.ts";
import { show } from "../ui/views.ts";
import type { Confirmed } from "./answer.ts";
import { land } from "./assets.ts";
import { NAME_WITHIN_KM } from "./find.ts";
import { addToHistory } from "./history.ts";
import { SPOT_ON_KM, warmth, type Round } from "./round.ts";
import { saveGame } from "./save.ts";

interface Shown {
  round: Round;
  city: City;
  missKm: number;
  strange: ReturnType<typeof strangestRoute>;
}
let shown: Shown | null = null;
/** Goes up to stop a count that is still running. */
let counting = 0;

const isSpotOn = (missKm: number) => missKm < SPOT_ON_KM;

/** Counts up to the distance while the globe draws the line. */
function countUp(km: number): void {
  if (CALM.matches) return;
  const mine = ++counting;
  const total = rounded(km);
  const start = performance.now();
  const step = (now: number) => {
    if (counting !== mine) return;
    const t = Math.min(1, Math.max(0, now - start) / REVEAL_MS);
    $("miss").textContent = Math.round(total * (1 - (1 - t) ** 3)).toLocaleString("en");
    if (t < 1) requestAnimationFrame(step);
  };
  $("miss").textContent = "0";
  requestAnimationFrame(step);
}

function describe(): void {
  $("unit").textContent = unitName();
  if (!shown) return;
  const { round, city, missKm, strange } = shown;
  const name = cityKey(city);
  const spotOn = isSpotOn(missKm);
  counting++;
  $("result").setAttribute("aria-label", spotOn ? `Spot on: ${name}.` : `The guess was ${roughly(missKm)} from ${name}.`);
  $("truth").textContent = spotOn ? `It's ${name}.` : `from ${name}.`;
  $("unit").hidden = spotOn;
  setBig($("miss"), spotOn ? "Spot on" : rounded(missKm).toLocaleString("en"), spotOn ? 0 : 3);
  $("vpn-detail").textContent = `That's about ${roughly(missKm)} from ${city.name}. VPN games aren't saved.`;
  if (!strange) return;
  const { anchor, km, seemsKm } = strange;
  $("strange-text").textContent =
    `Your strangest route goes to ${anchor.city}. It's ${roughly(km)} away, but took ${Math.round(round.times[anchor.id])} ms to answer, ` +
    `as if it were ${roughly(seemsKm)} away.`;
}
onUnitChange(describe);
describe();

function writeServers(round: Round): void {
  $<HTMLDetailsElement>("servers").open = false;
  const fastestFirst = [...round.results].sort((a, b) => a.rttMs - b.rttMs);
  $("servers").querySelector("tbody")!.replaceChildren(
    ...fastestFirst.map(({ anchor, rttMs }) => {
      const row = document.createElement("tr");
      for (const text of [anchor.city, anchor.provider, rttMs.toFixed(rttMs < 10 ? 1 : 0)]) row.insertCell().textContent = text;
      return row;
    }),
  );
}

export const result = {
  writeServers,
  /** The player has said where they are: shows how far off the guess was, and saves the game unless a VPN was on. */
  async open(round: Round, confirmed: Confirmed): Promise<void> {
    const { city, vpn } = confirmed;
    const missKm = Math.round(haversineKm(round.estimate.center, city));
    const strange = vpn ? undefined : strangestRoute(city, round.results.map((r) => r.anchor), round.times);
    shown = { round, city, missKm, strange };
    $<HTMLDetailsElement>("servers").open = false;
    describe();
    globe.setTruth(city);
    setHeat(warmth(missKm));
    if (vpn) {
      setBig($("vpn-place"), round.city.name);
      show("vpn");
      $("vpn-result").focus({ preventScroll: true });
      return;
    }
    show("result");
    $("strange").hidden = !strange;
    if (!isSpotOn(missKm)) countUp(missKm);
    $("result").focus({ preventScroll: true });
    const { message, believed } = await saveGame(round, confirmed, missKm);
    if (believed) addToHistory(missKm, round.city, round.estimate.center, city);
    if (round.current) $("verdict").textContent = message;
  },
  close(): void {
    if (shown) shown.round.current = false;
    shown = null;
  },
};

$("strange-show").addEventListener("click", () => {
  if (shown?.strange) globe.route.show(shown.city, shown.strange.anchor);
});

$("share").addEventListener("click", () => {
  if (!shown) return;
  const { missKm } = shown;
  const spotOn = isSpotOn(missKm);
  const lead = spotOn ? "Warmer guessed my city" : missKm <= NAME_WITHIN_KM ? "Warmer missed me by only" : "Warmer missed me by";
  const big = spotOn ? "Spot on" : roughly(missKm);
  const sub = "just from how long servers took to answer";
  const text = `${lead}${spotOn ? "" : ` ${big}`}, ${sub}. Can it find you? ${LINK}`;
  void openShare({ lead, big, sub, heat: warmth(missKm), ask: "Can it find you?" }, text, land);
});
