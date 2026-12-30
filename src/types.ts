export interface LatLon {
  lat: number;
  lon: number;
}

export interface City extends LatLon {
  name: string;
  /** State or province, where needed to tell places apart. */
  region: string;
  country: string;
}

/** A server we time. */
export interface Anchor extends LatLon {
  id: string;
  city: string;
  country: string;
  url: string;
  provider: string;
  /** How far the real machine may be from lat/lon, km. */
  uncertaintyKm: number;
  /** Network round trips one timed request costs, if the server doesn't keep connections open. */
  roundTrips?: number;
  /** Timed and saved, but kept out of the guess until saved games show that it helps. */
  trial?: boolean;
}

export interface PingResult {
  anchor: Anchor;
  /** Fastest round trip seen, ms. */
  rttMs: number;
  /** Hard physical limit: the visitor cannot be further than this. */
  maxKm: number;
  /** Most likely distance, after allowing for indirect routes and connection delay. */
  likelyKm: number;
  /** One standard deviation around likelyKm. */
  sigmaKm: number;
  /** True when the server allows exact browser timing. */
  tao?: boolean;
  /** Extra timing noise (ms) when the browser rounds its clock. */
  coarseMs?: number;
}

export interface Estimate {
  center: LatLon;
  /** Log-likelihood at the best point, used to scale confidence to 0..1. */
  peakLogL: number;
  /** Radius of the ~68% confidence area. */
  radiusKm: number;
  nearestCity: City;
  nearestCityKm: number;
  feasibleAreaKm2: number;
  /** Fixed delay of the visitor's own connection, ms. */
  overheadMs?: number;
  /** How much longer real routes are than a straight line. */
  inflation?: number;
  calibrated: PingResult[];
}
