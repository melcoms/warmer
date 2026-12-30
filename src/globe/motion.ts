// Timing shared by everything that moves.
export const CALM = matchMedia("(prefers-reduced-motion: reduce)");
/** How long the line from the guess to the real city takes to draw. */
export const REVEAL_MS = 1400;

export const ease = (t: number): number => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3;
/** How far along something is that started at `since`, from 0 to 1. Skips to the end when motion is reduced. */
export const progress = (now: number, since: number, lasts: number): number => (CALM.matches ? 1 : ease((now - since) / lasts));
