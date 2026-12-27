// The shape of the drawing, shared by the writer and the reader. SPEC.md describes
// it in full. Changing anything here breaks the waves that are already on paper.
export const BAR = 5; // dots wide, plus one dot of space between bars
export const STEP = BAR + 1;
export const CORE = 3; // rows of the core, above and below the middle
export const GUIDES = [-CORE, CORE]; // the two guide rows; the header sits between them
export const MIN = 4; // half height of the shortest bar
export const LEVELS = 15;
export const MARK = 14; // dots across a target
export const CHECK = 0.25; // share of the room spent on error correction
export const HEAD = 5; // kind, length and checksum
export const QUIET = 4; // white margin around the drawing

export interface WaveSize {
  bars: number;
  half: number; // half height, in dots
  mm: number; // width of one dot on paper
}
export const WAVE_SIZES: WaveSize[] = [
  { bars: 42, half: 50, mm: 0.4 },
  { bars: 56, half: 56, mm: 0.4 },
  { bars: 66, half: 75, mm: 0.4 },
  { bars: 88, half: 135, mm: 0.3 }, // has room for 10 s of Opus
];
export interface Wave extends WaveSize {
  heights: number[];
  dark: Uint8Array[]; // [row][column]
}
/** A grayscale image, from 0 (black) to 255 (white). */
export interface Gray {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray | Float32Array;
}

export const columns = (s: WaveSize) => s.bars * STEP - 1;
export const rows = (s: WaveSize) => s.half * 2 + 1;

/** Always the same draw, for the guide pattern and for scrambling the data. */
export function dice(seed: number) {
  let x = seed;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return x >>> 0;
  };
}
const guide = (() => {
  const roll = dice(77);
  return Array.from({ length: 200 * BAR }, () => (roll() >>> 9) & 1);
})();
/** What the pattern holds on guide row `line`, at that bar and dot. */
export const guideAt = (line: number, bar: number, i: number) =>
  guide[(line * 100 + bar) * BAR + i];

export function checksum(bytes: Uint8Array) {
  let crc = 0xffff;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++)
      crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
  }
  return crc;
}

/** Bars near both ends are shorter, so they stay clear of the targets. */
export function tallest(s: WaveSize, bar: number) {
  const fromEnd = Math.min(bar, s.bars - 1 - bar);
  return fromEnd * STEP < MARK + 2 ? s.half - MARK - 2 : s.half;
}
export const heightOf = (s: WaveSize, bar: number, level: number) =>
  Math.round(MIN + (level / LEVELS) * (tallest(s, bar) - MIN));

export type Spot = [number, number]; // column, row counted from the middle
export function headSpots(s: WaveSize) {
  const out: Spot[] = [];
  // Row by row, so that a horizontal scratch damages neighbouring bytes.
  for (let r = 1 - CORE; r < CORE; r++)
    for (let b = 0; b < s.bars; b++)
      for (let i = 0; i < BAR; i++) out.push([b * STEP + i, r]);
  return out;
}
export function dataSpots(s: WaveSize, heights: number[]) {
  const out: Spot[] = [];
  heights.forEach((h, b) => {
    for (let r = -h; r <= h; r++) {
      if (Math.abs(r) <= CORE) continue;
      // The tip of a bar is narrower, so that it looks rounded.
      const trim = Math.abs(r) === h ? 1 : 0;
      for (let i = trim; i < BAR - trim; i++) out.push([b * STEP + i, r]);
    }
  });
  return out;
}

/** How the data splits into blocks, each with its own error correction. */
export function blocksOf(room: number) {
  const count = Math.ceil(room / 255);
  return Array.from({ length: count }, (_, i) => {
    const size = Math.floor((room + i) / count);
    const check = Math.round((size * CHECK) / 2) * 2;
    return { size, check };
  });
}
export const headRoom = (s: WaveSize) =>
  Math.min(255, headSpots(s).length >> 3);
export const headSize = (s: WaveSize) => HEAD + Math.ceil(s.bars / 2);
