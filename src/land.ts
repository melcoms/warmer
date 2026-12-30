// Where there is land, from a small file with one bit for each square of the world.
import { decodeBase64 } from "./geo.ts";

interface Squares {
  /** Size of a square, degrees. */
  step: number;
  cols: number;
  rows: number;
  /** Base64, from the south pole up and from 180 degrees west. The lowest bit of a byte comes first. */
  bits: string;
}

export interface LandFile {
  /** Land and about 50 km of sea around it, so that a city on the coast never counts as sea. */
  coast: Squares;
  /** Only land, for drawing. */
  land: Squares;
}

export interface LandMask {
  isLand(lat: number, lon: number): boolean;
}

export function createMask({ step, cols, rows, bits }: Squares): LandMask {
  const bytes = decodeBase64(bits);
  return {
    isLand(lat, lon) {
      const up = Math.min(rows - 1, Math.max(0, Math.floor((lat + 90) / step)));
      const across = ((Math.floor((lon + 180) / step) % cols) + cols) % cols;
      const square = up * cols + across;
      return (bytes[Math.floor(square / 8)] & (1 << (square % 8))) !== 0;
    },
  };
}
