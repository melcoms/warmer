// The globe's colours. Cold, in between and hot are the same three as --accent in style.css.
/** Land, from unlikely to most likely. */
export const RAMP = ["#6b4a42", "#8a3d29", "#a63e22", "#d0592b", "#e98434", "#f4ab4a", "#fad188", "#fff3cf"];
export const COLOR = {
  seaLit: "#182130",
  sea: "#0a0e15",
  land: "#5d728f",
  ruledOut: "#3d4c62",
  cable: "rgba(96, 140, 190, 0.28)",
  pulse: "#a9cdf5",
  server: "#cfd6de",
  ring: "207, 214, 222",
  guess: "#ff9d5c",
  truth: "#5ce09a",
  route: "#c9a2ff",
};

const HEAT = [
  [111, 180, 255],
  [243, 209, 154],
  [255, 138, 76],
];

/** "r, g, b" for a warmth from 0 to 1. */
export function heatColor(heat: number): string {
  const at = Math.min(1, Math.max(0, heat)) * 2;
  const from = Math.min(1, Math.floor(at));
  return HEAT[from].map((c, i) => Math.round(c + (HEAT[from + 1][i] - c) * (at - from))).join(", ");
}
