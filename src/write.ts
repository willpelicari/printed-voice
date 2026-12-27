// Stores data in a drawing of a sound wave.
import {
  BAR,
  blocksOf,
  checksum,
  columns,
  dataSpots,
  dice,
  guideAt,
  GUIDES,
  HEAD,
  headRoom,
  headSize,
  headSpots,
  heightOf,
  LEVELS,
  MARK,
  QUIET,
  rows,
  STEP,
} from './format.ts';
import type { Gray, Spot, Wave, WaveSize } from './format.ts';
import { WaveError } from './errors.ts';
import { protect } from './reed-solomon.ts';

/** The outline of the wave: how loud the recording is at each bar, 0 to 15. */
export function levelsOf(samples: Float32Array, s: WaveSize) {
  const each = samples.length / s.bars;
  const loud = Array.from({ length: s.bars }, (_, i) => {
    const part = samples.subarray(Math.floor(i * each), (i + 1) * each);
    return Math.sqrt(part.reduce((sum, v) => sum + v * v, 0) / part.length);
  });
  const top = [...loud].sort((a, b) => b - a)[Math.floor(s.bars / 12)] || 1;
  return loud.map(v =>
    Math.round(LEVELS * Math.min(1, Math.pow(v / top, 0.55))),
  );
}

/** How many bytes fit in a wave with this outline. */
export function waveCapacity(s: WaveSize, levels: number[]) {
  const heights = levels.map((l, b) => heightOf(s, b, l));
  return blocksOf(dataSpots(s, heights).length >> 3).reduce(
    (sum, b) => sum + b.size - b.check,
    0,
  );
}

export function makeWave(
  kind: number,
  bytes: Uint8Array,
  s: WaveSize,
  levels: number[],
): Wave {
  if (bytes.length > waveCapacity(s, levels))
    throw new WaveError('too-long', 'The data does not fit in this wave');
  const heights = levels.map((l, b) => heightOf(s, b, l));
  const dark = Array.from(
    { length: rows(s) },
    () => new Uint8Array(columns(s)),
  );
  const write = (spots: Spot[], words: Uint8Array, seed: number) => {
    const roll = dice(seed);
    spots.forEach(([x, r], i) => {
      const bit = i >> 3 < words.length ? words[i >> 3] >> (7 - (i & 7)) : 0;
      dark[s.half + r][x] = (bit ^ (roll() >>> 9)) & 1;
    });
  };
  for (let b = 0; b < s.bars; b++)
    for (let i = 0; i < BAR; i++)
      GUIDES.forEach((r, line) => {
        dark[s.half + r][b * STEP + i] = guideAt(line, b, i);
      });

  const head = new Uint8Array(headSize(s));
  const crc = checksum(bytes);
  head.set([kind, bytes.length >> 8, bytes.length & 255, crc >> 8, crc & 255]);
  levels.forEach((l, b) => (head[HEAD + (b >> 1)] |= b & 1 ? l : l << 4));
  const top = headSpots(s);
  write(top, protect(head, headRoom(s) - head.length), 11);

  const spots = dataSpots(s, heights);
  const blocks = blocksOf(spots.length >> 3);
  let from = 0;
  const words = blocks.map(({ size, check }) => {
    const part = new Uint8Array(size - check);
    part.set(bytes.subarray(from, from + part.length));
    from += part.length;
    return protect(part, check);
  });
  // One byte of each block in turn: a stain then hurts every block a little.
  const mixed: number[] = [];
  for (let i = 0; i < 255; i++)
    for (const w of words) if (i < w.length) mixed.push(w[i]);
  write(spots, Uint8Array.from(mixed), 23);
  return { ...s, heights, dark };
}

/** Paints the wave, with its round targets and its white margin. */
export function paintWave(wave: Wave, scale: number): Gray {
  const cols = columns(wave);
  const lines = rows(wave);
  const width = (cols + QUIET * 2) * scale;
  const height = (lines + QUIET * 2) * scale;
  const data = new Uint8ClampedArray(width * height).fill(255);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / scale - QUIET;
      const v = (y + 0.5) / scale - QUIET;
      let on = wave.dark[Math.floor(v)]?.[Math.floor(u)] === 1;
      const far = Math.hypot(
        Math.min(u, cols - u) - MARK / 2,
        Math.min(v, lines - v) - MARK / 2,
      );
      if (far < MARK / 2) on = far < 3 || far >= 5;
      if (on) data[y * width + x] = 0;
    }
  return { width, height, data };
}

/**
 * The bars as an SVG path, one unit per dot, with the white margin included. The
 * four targets are left out, for apps that prefer to draw them as real circles.
 */
export function wavePath(wave: Wave) {
  const [w, h] = [columns(wave), rows(wave)];
  const inMark = (x: number, y: number) =>
    Math.hypot(
      Math.min(x + 0.5, w - x - 0.5) - MARK / 2,
      Math.min(y + 0.5, h - y - 0.5) - MARK / 2,
    ) <
    MARK / 2;
  let d = '';
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const from = x;
      while (x < w && wave.dark[y][x] === 1 && !inMark(x, y)) x++;
      if (x > from)
        d += `M${from + QUIET} ${y + QUIET}h${x - from}v1h${from - x}z`;
    }
  return d;
}

/** A complete SVG file, already in the size it should have on paper. */
export function waveSvg(wave: Wave, ink = '#000', paper = '#fff') {
  const w = columns(wave) + QUIET * 2;
  const h = rows(wave) + QUIET * 2;
  const near = QUIET + MARK / 2;
  const marks = [near, w - near].flatMap(x =>
    [near, h - near].map(
      y =>
        `<circle cx="${x}" cy="${y}" r="3" fill="${ink}"/>` +
        `<circle cx="${x}" cy="${y}" r="6" fill="none" stroke="${ink}" stroke-width="2"/>`,
    ),
  );
  const mm = (n: number) => Number((n * wave.mm).toFixed(2));
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${mm(w)}mm" height="${mm(
      h,
    )}mm" viewBox="0 0 ${w} ${h}">` +
    `<rect width="${w}" height="${h}" fill="${paper}"/>` +
    `<path d="${wavePath(
      wave,
    )}" fill="${ink}" shape-rendering="crispEdges"/>${marks.join('')}</svg>`
  );
}
