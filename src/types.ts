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

/** A server's fastest reply. */
export interface PingResult {
  anchor: Anchor;
  /** Fastest round trip seen, ms. */
  rttMs: number;
  /** The player can't be further from the server than this. Nothing is faster than light. */
  maxKm: number;
  /** The server allows exact timing in the browser. */
  tao?: boolean;
  /** Extra uncertainty when the browser rounds its clock, ms. */
  coarseMs?: number;
}

export interface Estimate {
  center: LatLon;
  /** The circle around the center that should hold the player about two times out of three. */
  radiusKm: number;
  /** Delay the player's own connection seems to add to every reply, ms. */
  delayMs: number;
  /** Share of the world that light couldn't have reached in time, 0 to 1. */
  ruledOut: number;
  /** The replies this is based on. */
  replies: PingResult[];
  /** How likely a spot is: 1 at the best fit, and -1 where the player can't be. */
  heatAt(at: LatLon): number;
}
