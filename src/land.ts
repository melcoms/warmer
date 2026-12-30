import { decodeBase64 } from "./geo.ts";

interface Grid {
  step: number;
  cols: number;
  rows: number;
  bits: string;
}

export interface LandFile {
  /** Land plus roughly 50 km of coastal water, so coastal cities never count as sea. */
  coast: Grid;
  /** Land only, for drawing. */
  land: Grid;
}

export interface LandMask {
  isLand(lat: number, lon: number): boolean;
}

export function createMask({ step, cols, rows, bits }: Grid): LandMask {
  const data = decodeBase64(bits);
  return {
    isLand(lat, lon) {
      const r = Math.min(rows - 1, Math.max(0, Math.floor((lat + 90) / step)));
      const c = ((Math.floor((lon + 180) / step) % cols) + cols) % cols;
      const i = r * cols + c;
      return ((data[i >> 3] >> (i & 7)) & 1) === 1;
    },
  };
}
