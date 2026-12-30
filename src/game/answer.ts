// Shows Warmer's guess, and asks where the player really is.
import { cityKey, findCity, nearestCity } from "../data/cities.ts";
import { MAX_CITY_KM } from "../learn/routes.ts";
import type { City, LatLon } from "../types.ts";
import { createCityPicker, leaveSearch } from "../ui/city-picker.ts";
import { $, PRESS, setBig } from "../ui/dom.ts";
import { globe, setHeat } from "../ui/scene.ts";
import { onUnitChange, roughly } from "../ui/units.ts";
import { setStatus, show } from "../ui/views.ts";
import { warmth, type Round } from "./round.ts";

export interface Confirmed {
  city: City;
  /** The device's own location gave the city, rather than the player typing or clicking it. */
  fromDevice: boolean;
  vpn: boolean;
}

export function createAnswer(onConfirm: (round: Round, confirmed: Confirmed) => void) {
  const form = $<HTMLFormElement>("confirm");
  const locate = $<HTMLButtonElement>("locate");
  const vpn = $<HTMLInputElement>("vpn");
  const verdict = $("verdict");
  let round: Round | null = null;
  /** The city in the box came from the device and hasn't been changed since. */
  let fromDevice = false;

  const input = createCityPicker(form.querySelector(".picker")!, {
    near: () => round?.estimate.center ?? null,
    onEdit: () => (fromDevice = false),
  });
  input.placeholder = `Your city, or ${PRESS} the globe`;
  // Browsers only share a location with secure pages.
  locate.hidden = !(isSecureContext && "geolocation" in navigator);

  /** Puts the nearest city in the box. False if there isn't one close enough. */
  function fill(at: LatLon): boolean {
    fromDevice = false;
    const { city, km } = nearestCity(at);
    if (km > MAX_CITY_KM) {
      verdict.textContent = `There's no city on our list within ${roughly(MAX_CITY_KM)} of there.`;
      return false;
    }
    input.value = cityKey(city);
    verdict.textContent = "";
    return true;
  }

  locate.addEventListener("click", () => {
    const asked = round;
    const answered = (use: () => void) => {
      if (round !== asked || !round) return;
      locate.disabled = false;
      use();
    };
    locate.disabled = true;
    verdict.textContent = "Asking your device…";
    navigator.geolocation.getCurrentPosition(
      // Only the city is kept. The position itself goes no further than this function.
      ({ coords }) => answered(() => (fromDevice = fill({ lat: coords.latitude, lon: coords.longitude }))),
      (error) =>
        answered(() => {
          verdict.textContent =
            error.code === error.PERMISSION_DENIED
              ? "No problem. Pick your city instead."
              : "Your device couldn't tell. Pick your city instead.";
        }),
      { enableHighAccuracy: false, timeout: 15_000, maximumAge: 600_000 },
    );
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!round) return;
    leaveSearch(input);
    const city = findCity(input.value.trim());
    if (!city) {
      verdict.textContent = `Pick a city from the list, or ${PRESS} the globe.`;
      return;
    }
    const confirmed = round;
    round = null;
    verdict.textContent = "";
    onConfirm(confirmed, { city, fromDevice, vpn: vpn.checked });
  });

  function describe() {
    if (!round) return;
    const { estimate, cityKm, matched } = round;
    const { overheadMs } = estimate;
    $("margin").textContent =
      `Give or take ${roughly(estimate.radiusKm + cityKm)}, from ${estimate.calibrated.length} servers.` +
      (matched ? " Your times match earlier games from there." : "") +
      (overheadMs === undefined ? "" : ` Your connection adds about ${Math.round(overheadMs)} ms to every reply.`);
  }
  onUnitChange(describe);

  return {
    /** The globe should fill in the player's city. */
    isOpen: () => round !== null,
    pick: fill,
    close() {
      round = null;
      verdict.textContent = "";
    },
    open(next: Round) {
      round = next;
      const { results, estimate, city } = next;
      globe.setEstimate(results, estimate, true);
      globe.camera.flyTo(estimate.center, estimate.radiusKm < 300 ? 4 : estimate.radiusKm < 800 ? 2.6 : 1.5);
      setHeat(0.35 + 0.55 * warmth(estimate.radiusKm));
      setStatus("");
      setBig($("place"), city.name);
      $("region").textContent = [city.region, city.country].filter(Boolean).join(", ");
      describe();
      input.value = "";
      fromDevice = false;
      locate.disabled = false;
      show("answer");
    },
  };
}
