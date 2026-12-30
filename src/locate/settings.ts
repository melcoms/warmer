// What the engine assumes about the internet. Tuned on half of 443 cities timed with RIPE Atlas, and
// checked on the other half.

/** How much longer than the straight line routes are. Each place may use whichever fits it best... */
export const STRETCHES = [1.15, 1.3, 1.45, 1.6, 1.8, 2.05];
/** ...but shorter ones are more likely. */
export const STRETCH_USUAL = 1.107;
export const STRETCH_SPREAD = 0.1325;
/** Two stretches are enough to see which parts of the world deserve a closer look. */
export const QUICK_STRETCHES = [1.35, 1.7];

/** Delay the player's own connection adds, ms. Up to the usual costs nothing, and more gets less likely. */
export const DELAY_USUAL = 6;
export const DELAY_SPREAD = 9.33;

/** Every route wanders this much further, km, reached gradually over the first DETOUR_REACH_KM or so. */
export const DETOUR_KM = 672;
export const DETOUR_REACH_KM = 1050;

/** How far a reply may stray from what's expected, ms per ms of travel. Late is common, early is rare. */
export const EARLY = 0.04;
export const LATE = 0.81;
/** Even the closest server's time is uncertain by this much, ms. */
export const NOISE_MS = 0.589;
/** Very late replies stop counting against a place beyond this. A busy server says nothing about distance. */
export const LATE_LIMIT = 4;

/** Servers this close together share most of their route, so each counts for less. */
export const CROWD_KM = 204;
export const CROWD_POWER = 0.222;

/** How far to believe the replies as a whole. Below 1, because their errors aren't independent. */
export const BELIEF = 0.331;
/** What being on land, and being in the brightest city lights, is worth. */
export const LAND_BONUS = 3.39;
export const LIGHT_BONUS = 2.2;

/** Fewer people live toward the poles, so places count for less there, by cos(latitude) to this power. */
export const LOW_LATITUDES = 1;

/** Where a route has been learned well, replies may stray this share of the usual. */
export const LEARNED_CALM = 0.75;
