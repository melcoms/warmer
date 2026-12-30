import cityRows from "./cities.json";
import { haversineKm } from "../geo.ts";
import type { City, LatLon } from "../types.ts";

// Natural Earth's populated places, largest first. Saved games refer to cities by cityKey, so
// renaming one here orphans what was learned about it.
type CityRow = [name: string, region: string, country: string, lat: number, lon: number];

export const CITIES: City[] = (cityRows as CityRow[]).map(([name, region, country, lat, lon]) => ({
  name,
  region,
  country,
  lat,
  lon,
}));

/** How a city is written in the search box and stored in the database. */
export const cityKey = (c: City): string => [c.name, c.region, c.country].filter(Boolean).join(", ");

const byKey = new Map(CITIES.map((c) => [cityKey(c), c]));
export const findCity = (key: string): City | undefined => byKey.get(key);

/** The biggest city within `maxKm`, or the nearest one if there is none. For naming a place people know. */
export function bigCityNear(p: LatLon, maxKm: number): { city: City; km: number } {
  for (const city of CITIES) {
    const km = haversineKm(p, city);
    if (km <= maxKm) return { city, km }; // the list runs from largest to smallest
  }
  return nearestCity(p);
}

export function nearestCity(p: LatLon): { city: City; km: number } {
  let city = CITIES[0];
  let km = Infinity;
  for (const c of CITIES) {
    const d = haversineKm(p, c);
    if (d < km) {
      km = d;
      city = c;
    }
  }
  return { city, km };
}
