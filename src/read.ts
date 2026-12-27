// Finds and reads a wave in an image, even in a photo of a printed page.
//
// Four targets in the corners tell where the drawing is, and two rows near the
// middle hold a known pattern, which the reader follows along the curve of the
// page. There are two of them so that a scratch over one doesn't prevent reading,
// and for the same reason it manages when one of the targets is damaged or gone.
import {
  BAR,
  blocksOf,
  checksum,
  columns,
  CORE,
  dataSpots,
  dice,
  guideAt,
  GUIDES,
  HEAD,
  headRoom,
  headSize,
  headSpots,
  heightOf,
  MARK,
  rows,
  STEP,
  WAVE_SIZES,
} from './format.ts';
import type { Gray, Spot, WaveSize } from './format.ts';
import { WaveError } from './errors.ts';
import { protect, repair } from './reed-solomon.ts';

export interface Reading {
  /** What the bytes are: `VOICE`, `OPUS` or a kind of your own. */
  kind: number;
  bytes: Uint8Array;
  /** How many of the `room` bytes in the drawing had to be corrected. */
  mended: number;
  room: number;
  size: WaveSize;
}

type Point = [number, number];
interface Mark {
  x: number;
  y: number;
  size: number;
  hits: number;
}

/** Tells ink (1) from paper (0) by comparing each pixel with its surroundings. */
function inkOf({ width, height, data }: Gray) {
  const sum = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let line = 0;
    for (let x = 0; x < width; x++) {
      line += data[y * width + x];
      sum[(y + 1) * (width + 1) + x + 1] = sum[y * (width + 1) + x + 1] + line;
    }
  }
  const reach = Math.round(Math.max(width, height) / 25);
  const around = (x: number, y: number, by: number) => {
    const x0 = Math.max(0, x - by);
    const x1 = Math.min(width, x + by + 1);
    const y0 = Math.max(0, y - by) * (width + 1);
    const y1 = Math.min(height, y + by + 1) * (width + 1);
    const total = sum[y1 + x1] - sum[y0 + x1] - sum[y1 + x0] + sum[y0 + x0];
    return (total * (width + 1)) / ((x1 - x0) * (y1 - y0));
  };
  // Averaging 3 × 3 pixels removes the noise of photos taken in low light.
  const dark = new Uint8Array(width * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      dark[y * width + x] =
        around(x, y, 1) < around(x, y, reach) * 0.88 ? 1 : 0;
  return dark;
}

/** Looks for targets: dark and light runs in a 1:1:3:1:1 ratio, crosswise. */
function findMarks({ width, height }: Gray, dark: Uint8Array) {
  const fits = (r: number[]) => {
    const all = r[0] + r[1] + r[2] + r[3] + r[4];
    const unit = all / 7;
    return (
      unit >= 2 &&
      Math.abs(r[2] - 3 * unit) < 1.2 * unit &&
      [0, 1, 3, 4].every(i => Math.abs(r[i] - unit) < 0.6 * unit)
    );
  };
  /** Measures the five runs starting from a pixel inside the core. */
  const cross = (x: number, y: number, dx: number, dy: number) => {
    const walk = (sign: number) => {
      const out = [0, 0, 0];
      let i = sign > 0 ? 0 : 1;
      for (let part = 0; part < 3; part++)
        for (; ; i++) {
          const px = x + dx * i * sign;
          const py = y + dy * i * sign;
          if (px < 0 || py < 0 || px >= width || py >= height) break;
          if (dark[py * width + px] !== (part === 1 ? 0 : 1)) break;
          if (++out[part] > width) break;
        }
      return out;
    };
    const a = walk(-1);
    const b = walk(1);
    const runs = [a[2], a[1], a[0] + b[0], b[1], b[2]];
    if (!fits(runs)) return null;
    return {
      shift:
        (b[0] - 1 - a[0] + (b[0] + b[1] + b[2] - 1 - a[0] - a[1] - a[2])) / 4,
      size: runs.reduce((s, v) => s + v, 0),
    };
  };
  const marks: Mark[] = [];
  for (let y = 0; y < height; y++) {
    const runs = [0, 0, 0, 0, 0];
    let color = 0;
    for (let x = 0; x <= width; x++) {
      const now = x < width ? dark[y * width + x] : 2;
      if (now === color) {
        runs[4]++;
        continue;
      }
      if (color === 1 && fits(runs)) {
        const px = Math.round(x - runs[4] - runs[3] - runs[2] / 2);
        const down = cross(px, y, 0, 1);
        if (down) {
          const py = Math.round(y + down.shift);
          const side = cross(px, py, 1, 0);
          const slant = side && cross(px, py, 1, 1);
          if (
            side &&
            slant &&
            Math.max(side.size / down.size, down.size / side.size) < 1.7
          ) {
            const [cx, cy] = [px + side.shift, y + down.shift];
            const size = (side.size + down.size) / 2;
            const near = marks.find(
              m => Math.hypot(m.x - cx, m.y - cy) < size / 4,
            );
            if (near) {
              near.x = (near.x * near.hits + cx) / (near.hits + 1);
              near.y = (near.y * near.hits + cy) / (near.hits + 1);
              near.hits++;
            } else marks.push({ x: cx, y: cy, size, hits: 1 });
          }
        }
      }
      runs.shift();
      runs.push(1);
      color = now;
    }
  }
  return marks.sort((a, b) => b.hits - a.hits).slice(0, 9);
}

// Points of a target around its center: core, white ring, dark ring, outside.
const TARGET = [
  [0, 1, 1],
  [1.2, 6, 1],
  [2.2, 9, 1],
  [4, 16, 0],
  [6, 20, 1],
  [8, 20, 0],
].flatMap(([far, count, dark]) =>
  Array.from({ length: count }, (_, i) => {
    const turn = ((i + 0.5) / count) * 2 * Math.PI;
    return { x: far * Math.cos(turn), y: far * Math.sin(turn), dark };
  }),
);

/** Looks for damaged targets: it is enough that most of the shape matches. */
function seekMarks({ width, height }: Gray, dark: Uint8Array, cell: number) {
  const step = Math.max(1, Math.round(cell / 2));
  const spots = TARGET.map(t => ({
    at: Math.round(t.y * cell) * width + Math.round(t.x * cell),
    dark: t.dark,
  }));
  const edge = Math.ceil(8 * cell) + 1;
  const allowed = TARGET.length * 0.27;
  const found: (Mark & { wrong: number })[] = [];
  for (let y = edge; y < height - edge; y += step)
    for (let x = edge; x < width - edge; x += step) {
      let wrong = 0;
      for (const t of spots)
        if (dark[y * width + x + t.at] !== t.dark && ++wrong > allowed) break;
      if (wrong <= allowed)
        found.push({ x, y, size: cell * MARK, hits: 1, wrong });
    }
  found.sort((a, b) => a.wrong - b.wrong);
  const marks: typeof found = [];
  for (const spot of found) {
    if (marks.some(m => Math.hypot(m.x - spot.x, m.y - spot.y) < spot.size / 2))
      continue;
    // The center is the mean of the nearby places that matched as well.
    const same = found.filter(
      f =>
        f.wrong <= spot.wrong + 1 &&
        Math.hypot(f.x - spot.x, f.y - spot.y) < cell * 1.5,
    );
    const mean = (axis: 'x' | 'y') =>
      same.reduce((sum, f) => sum + f[axis], 0) / same.length;
    marks.push({ ...spot, x: mean('x'), y: mean('y') });
    if (marks.length === 9) break;
  }
  return marks;
}

function solve(m: number[][]) {
  const n = m.length;
  for (let i = 0; i < n; i++) {
    let best = i;
    for (let j = i + 1; j < n; j++)
      if (Math.abs(m[j][i]) > Math.abs(m[best][i])) best = j;
    [m[i], m[best]] = [m[best], m[i]];
    if (Math.abs(m[i][i]) < 1e-12) return null;
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const f = m[j][i] / m[i][i];
      for (let k = i; k <= n; k++) m[j][k] -= f * m[i][k];
    }
  }
  return m.map((line, i) => line[n] / line[i]);
}

/** The perspective that takes the four targets to their places in the photo. */
function perspective(from: Point[], to: Point[]) {
  const h = solve(
    from.flatMap(([u, v], i) => {
      const [x, y] = to[i];
      return [
        [u, v, 1, 0, 0, 0, -u * x, -v * x, x],
        [0, 0, 0, u, v, 1, -u * y, -v * y, y],
      ];
    }),
  );
  if (!h) return null;
  return (u: number, v: number): Point => {
    const w = h[6] * u + h[7] * v + 1;
    return [(h[0] * u + h[1] * v + h[2]) / w, (h[3] * u + h[4] * v + h[5]) / w];
  };
}

/** How white the paper is in each region, to cancel shadows and uneven light. */
function whiteness({ width, height, data }: Gray, cell: number) {
  const step = Math.max(8, Math.round(cell * 7));
  const cols = Math.ceil(width / step);
  const lines = Math.ceil(height / step);
  const raw = new Float32Array(cols * lines);
  for (let j = 0; j < lines; j++)
    for (let i = 0; i < cols; i++) {
      const some: number[] = [];
      const hop = Math.max(1, Math.floor(step / 14));
      for (let y = j * step; y < Math.min(height, (j + 1) * step); y += hop)
        for (let x = i * step; x < Math.min(width, (i + 1) * step); x += hop)
          some.push(data[y * width + x]);
      some.sort((a, b) => a - b);
      raw[j * cols + i] = some[Math.floor(some.length * 0.93)] || 1;
    }
  const get = (i: number, j: number) =>
    raw[
      Math.max(0, Math.min(lines - 1, j)) * cols +
        Math.max(0, Math.min(cols - 1, i))
    ];
  return (x: number, y: number) => {
    const u = x / step - 0.5;
    const v = y / step - 0.5;
    const i = Math.floor(u);
    const j = Math.floor(v);
    const [a, b] = [u - i, v - j];
    return (
      (get(i, j) * (1 - a) + get(i + 1, j) * a) * (1 - b) +
      (get(i, j + 1) * (1 - a) + get(i + 1, j + 1) * a) * b
    );
  };
}

/** The centers of the four targets, in dots of the drawing. */
function cornersOf(s: WaveSize): Point[] {
  const m = MARK / 2;
  const right = columns(s) - m;
  const down = s.half + 0.5 - m;
  return [
    [m, -down],
    [right, -down],
    [right, down],
    [m, down],
  ];
}

/**
 * Finds where a missing target would be: the place that makes the guide rows at
 * that end match the pattern. `corners` already holds a first guess for it.
 */
function guessCorner(
  { width, height, data }: Gray,
  corners: Point[],
  lost: number,
  s: WaveSize,
  white: (x: number, y: number) => number,
) {
  const from = cornersOf(s);
  const known = corners[3 - lost]; // the other target at the same end
  const cell =
    Math.hypot(corners[0][0] - corners[1][0], corners[0][1] - corners[1][1]) /
    (columns(s) - MARK);
  const reach = Math.ceil(columns(s) * 0.12);
  const [cx, cy] = corners[lost];
  // The brightness of the paper at that end, to compare tones with.
  const light = white((known[0] + cx) / 2, (known[1] + cy) / 2);
  const far = lost === 1 || lost === 2;
  let best = { fit: 0, at: corners[lost] };
  for (let ey = -reach; ey <= reach; ey++)
    for (let ex = -reach; ex <= reach; ex++) {
      const at: Point = [cx + ex * cell, cy + ey * cell];
      const place = perspective(
        from,
        corners.map((c, i) => (i === lost ? at : c)),
      );
      if (!place) continue;
      let fit = 0;
      GUIDES.forEach((r, line) => {
        let [on, off] = [0, 0];
        for (let k = 0; k < 10; k++) {
          const b = far ? s.bars - 1 - k : k;
          for (let i = 0; i < BAR; i++) {
            const [x, y] = place(b * STEP + i + 0.5, r);
            const [px, py] = [Math.floor(x), Math.floor(y)];
            if (px < 0 || py < 0 || px >= width || py >= height) continue;
            const tone = Math.min(1, data[py * width + px] / light);
            if (guideAt(line, b, i)) on += 1 - tone;
            else off += 1 - tone;
          }
        }
        fit += on - off;
      });
      if (fit > best.fit) best = { fit, at };
    }
  return corners.map((c, i) => (i === lost ? best.at : c));
}

/** Reads the drawing, assuming that the targets are at those four points. */
function readAt(
  image: Gray,
  corners: Point[],
  s: WaveSize,
  white: (x: number, y: number) => number,
) {
  const cols = columns(s);
  const { width, height, data } = image;
  const place = perspective(cornersOf(s), corners);
  if (!place) return null;
  // Here u is the column and v the row, with zero at the center of the middle row.
  const pixel = (x: number, y: number) => {
    const i = Math.floor(x);
    const j = Math.floor(y);
    if (i < 0 || j < 0 || i + 1 >= width || j + 1 >= height) return 255;
    const [a, b] = [x - i, y - j];
    const k = j * width + i;
    return (
      (data[k] * (1 - a) + data[k + 1] * a) * (1 - b) +
      (data[k + width] * (1 - a) + data[k + width + 1] * a) * b
    );
  };
  /** The tone of a dot: close to 1 on paper and to 0 on ink. */
  const tone = (u: number, v: number) => {
    let total = 0;
    for (const [a, b] of [
      [-0.2, -0.2],
      [0.2, -0.2],
      [-0.2, 0.2],
      [0.2, 0.2],
    ]) {
      const [x, y] = place(u + a, v + b);
      total += pixel(x - 0.5, y - 0.5);
    }
    const [x, y] = place(u, v);
    return total / 4 / white(x, y);
  };
  // Halfway between paper and ink, measured on the header rows.
  const probe: number[] = [];
  for (let b = 0; b < s.bars; b += b === 5 ? s.bars - 11 : 1)
    for (let i = 0; i < BAR; i++)
      for (let r = -CORE; r <= CORE; r++)
        probe.push(tone(b * STEP + i + 0.5, r));
  probe.sort((a, b) => a - b);
  const ink = probe[Math.floor(probe.length * 0.12)];
  const half = (ink + probe[Math.floor(probe.length * 0.88)]) / 2;

  /** How well the bar matches the guide pattern when shifted by this much. */
  const guideFit = (b: number, dx: number, dy: number) => {
    let fit = 0;
    for (let line = 0; line < 2; line++)
      for (let i = 0; i < BAR; i++) {
        const gap = tone(b * STEP + i + 0.5 + dx, GUIDES[line] + dy) - half;
        fit += (guideAt(line, b, i) ? -gap : gap) / 2;
      }
    return fit;
  };
  const openness = (b: number, dx: number, dy: number) => {
    let open = 0;
    for (let r = -CORE - 1; r <= CORE + 1; r++) {
      if (Math.abs(r) < CORE)
        for (let i = 0; i < BAR; i++)
          open += Math.abs(tone(b * STEP + i + 0.5 + dx, r + dy) - half);
      open += tone(b * STEP + BAR + 0.5 + dx, r + dy) - half;
    }
    return open;
  };

  // Starts at both ends, where the targets leave little doubt, and follows the
  // curve of the page to the middle.
  const dx = new Float64Array(s.bars);
  const dy = new Float64Array(s.bars);
  let agree = 0;
  for (const side of [1, -1]) {
    const first = side > 0 ? 0 : s.bars - 1;
    let best = { fit: -Infinity, x: 0, y: 0, slopeX: 0, slope: 0 };
    for (let x = -1; x <= 1; x += 0.4)
      for (let y = -1.5; y <= 1.5; y += 0.3)
        for (let slope = -1.2; slope <= 1.2; slope += 0.2)
          for (let slopeX = -0.6; slopeX <= 0.6; slopeX += 0.2) {
            let fit = 0;
            for (let k = 0; k < 6; k++)
              fit += guideFit(first + k * side, x + slopeX * k, y + slope * k);
            if (fit > best.fit) best = { fit, x, y, slopeX, slope };
          }
    agree += best.fit;
    let [slopeX, slopeY] = [best.slopeX, best.slope];
    let [x, y] = [best.x - slopeX, best.y - slopeY];
    for (let k = 0; k < Math.ceil(s.bars / 2); k++) {
      const b = first + k * side;
      const [px, py] = [x + slopeX, y + slopeY];
      let top = { fit: -Infinity, x: px, y: py };
      for (let ex = -0.4; ex <= 0.41; ex += 0.2)
        for (let ey = -0.6; ey <= 0.61; ey += 0.15) {
          const next = b + side;
          const fit =
            guideFit(b, px + ex, py + ey) +
            guideFit(next, px + ex + slopeX, py + ey + slopeY) +
            0.35 * openness(b, px + ex, py + ey) -
            0.8 * (ex * ex + ey * ey);
          if (fit > top.fit) top = { fit, x: px + ex, y: py + ey };
        }
      // There is nothing to follow under a stain, so it keeps its course.
      const clear =
        (guideFit(b, top.x, top.y) +
          guideFit(b + side, top.x + slopeX, top.y + slopeY)) /
        (2 * BAR * (half - ink));
      const trust = Math.max(0, Math.min(1, (clear - 0.2) / 0.25));
      const [gx, gy] = [trust * (top.x - px), trust * (top.y - py)];
      x = px + 0.6 * gx;
      y = py + 0.7 * gy;
      slopeX += 0.15 * gx;
      slopeY += 0.25 * gy;
      dx[b] = x;
      dy[b] = y;
    }
  }
  // Goes on only if the guide pattern is really there.
  const right = GUIDES.map((r, line) => {
    let count = 0;
    for (let b = 0; b < s.bars; b++)
      for (let i = 0; i < BAR; i++)
        if (
          tone(b * STEP + i + 0.5 + dx[b], r + dy[b]) < half ===
          !!guideAt(line, b, i)
        )
          count++;
    return count;
  });
  const match = Math.max(...right) / (s.bars * BAR);
  if (match < 0.72) return { match, agree };

  const unpack = (
    count: number,
    spots: Spot[],
    seed: number,
    v: (p: Spot) => number,
  ) => {
    const roll = dice(seed);
    const words = new Uint8Array(count);
    const sure = new Float32Array(count).fill(1);
    for (let i = 0; i < count * 8; i++) {
      const value = v(spots[i]);
      const bit = (value < 0 ? 1 : 0) ^ ((roll() >>> 9) & 1);
      words[i >> 3] |= bit << (7 - (i & 7));
      sure[i >> 3] = Math.min(sure[i >> 3], Math.abs(value));
    }
    return { words, sure };
  };
  const mend = (word: Uint8Array, sure: number[], check: number) => {
    const order = sure.map((_, i) => i).sort((a, b) => sure[a] - sure[b]);
    for (const share of [0, 0.3, 0.5, 0.7]) {
      const fixed = repair(
        word,
        check,
        order.slice(0, Math.floor(check * share)),
      );
      if (fixed) return fixed;
    }
    return null;
  };

  const top = headSpots(s);
  const count = headRoom(s);
  const raw = unpack(count, top, 11, ([x, r]) => {
    const b = Math.floor(x / STEP);
    return tone(x + 0.5 + dx[b], r + dy[b]) - half;
  });
  const spare = count - headSize(s);
  let head = mend(raw.words, [...raw.sure], spare);
  // A horizontal scratch wipes out whole rows: tries without one, two or three.
  const lines = CORE * 2 - 1;
  const each = (s.bars * BAR) / 8;
  for (let n = 1; n <= 3 && !head; n++)
    for (let r = 0; r + n <= lines && !head; r++) {
      const doubt: number[] = [];
      for (
        let i = Math.floor(r * each);
        i < Math.min(count, (r + n) * each);
        i++
      )
        doubt.push(i);
      if (doubt.length <= spare) head = repair(raw.words, spare, doubt);
    }
  if (!head) return { match, agree };
  const heights = Array.from({ length: s.bars }, (_, b) =>
    heightOf(
      s,
      b,
      b & 1 ? head[HEAD + (b >> 1)] & 15 : head[HEAD + (b >> 1)] >> 4,
    ),
  );

  // From the middle outwards, band by band, corrects the shift that is left.
  const BAND = 6;
  const bands = Math.ceil((s.half + 1) / BAND);
  const shift: Record<string, [Float64Array, Float64Array]> = {};
  for (const side of [1, -1]) {
    let [ax, ay] = [dx, dy];
    let [bx, by] = [dx, dy];
    for (let k = 0; k < bands; k++) {
      const px = ax.map((v, b) => v + 0.7 * (v - bx[b]));
      const py = ay.map((v, b) => v + 0.7 * (v - by[b]));
      const fixes = heights.map((h, b) => {
        const lines: number[] = [];
        for (let i = 0; i < BAND; i++)
          if (k * BAND + i + 1 < h) lines.push((k * BAND + i + 1) * side);
        if (lines.length < 3) return null;
        let best = { fit: -Infinity, x: 0, y: 0 };
        for (let ex = -0.4; ex <= 0.41; ex += 0.2)
          for (let ey = -0.4; ey <= 0.41; ey += 0.2) {
            let fit = -1.5 * (ex * ex + ey * ey);
            for (const r of lines) {
              for (let i = 0; i < BAR; i++)
                fit += Math.abs(
                  tone(b * STEP + i + 0.5 + px[b] + ex, r + py[b] + ey) - half,
                );
              fit +=
                tone(b * STEP + BAR + 0.5 + px[b] + ex, r + py[b] + ey) +
                tone(b * STEP - 0.5 + px[b] + ex, r + py[b] + ey) -
                2 * half;
            }
            if (fit > best.fit) best = { fit, x: ex, y: ey };
          }
        return best;
      });
      const smooth = (axis: 'x' | 'y') =>
        Float64Array.from(heights, (_, b) => {
          let [total, weight] = [0, 0.3];
          for (let i = -3; i <= 3; i++) {
            const fix = fixes[b + i];
            if (!fix) continue;
            const w = 1 / (1 + Math.abs(i));
            total += w * fix[axis];
            weight += w;
          }
          return total / weight;
        });
      const [fx, fy] = [smooth('x'), smooth('y')];
      const nx = px.map((v, b) => v + fx[b]);
      const ny = py.map((v, b) => v + fy[b]);
      shift[`${side * (k + 1)}`] = [nx, ny];
      [bx, by] = [ax, ay];
      [ax, ay] = [nx, ny];
    }
  }

  // A grid with the tone of every dot, surrounded by white that is known.
  const wide = cols + 2;
  const grid = new Float32Array(wide * (rows(s) + 2));
  const cellAt = (x: number, r: number) => (r + s.half + 1) * wide + x + 1;
  const known = new Int8Array(grid.length);
  heights.forEach((h, b) => {
    for (let r = -h - 1; r <= h + 1; r++) {
      const k = Math.max(1, Math.ceil(Math.abs(r) / BAND)) * (r < 0 ? -1 : 1);
      const [sx, sy] = shift[`${k}`] ?? shift[`${bands * Math.sign(k)}`];
      for (let i = b ? 0 : -1; i <= BAR; i++) {
        const x = b * STEP + i;
        const t = tone(x + 0.5 + sx[b], r + sy[b]) - half;
        grid[cellAt(x, r)] = t;
        const trim = Math.abs(r) === h && (i === 0 || i === BAR - 1);
        if (i < 0 || i === BAR || Math.abs(r) > h || trim)
          known[cellAt(x, r)] = 1;
      }
    }
  });
  // Where the next bar is shorter nothing was measured: that is paper.
  const paper = 1 - half;
  const seen = Uint8Array.from(grid, v => (v ? 1 : 0));
  grid.forEach((_, i) => {
    if (!seen[i]) grid[i] = paper;
  });

  // Learns how much each dot blurs into its neighbours here and undoes it.
  const spots = dataSpots(s, heights);
  const near = [
    -wide - 1,
    -wide,
    -wide + 1,
    -1,
    0,
    1,
    wide - 1,
    wide,
    wide + 1,
  ];
  let clean = grid;
  for (let turn = 0; turn < 3; turn++) {
    const table = Array.from({ length: 10 }, () =>
      new Array<number>(11).fill(0),
    );
    for (const [x, r] of spots) {
      const c = cellAt(x, r);
      const goal = clean[c] < 0 ? -1 : 1;
      const line = [...near.map(n => grid[c + n]), 1, goal];
      for (let i = 0; i < 10; i++)
        for (let j = 0; j < 11; j++) table[i][j] += line[i] * line[j];
    }
    for (let i = 0; i < 10; i++) table[i][i] += spots.length * 1e-3;
    const w = solve(table);
    if (!w) break;
    const next = grid.slice();
    for (const [x, r] of spots) {
      const c = cellAt(x, r);
      next[c] = near.reduce((sum, n, i) => sum + w[i] * grid[c + n], w[9]);
    }
    clean = next;
  }

  const room = spots.length >> 3;
  const got = unpack(room, spots, 23, ([x, r]) => clean[cellAt(x, r)]);
  const blocks = blocksOf(room);
  const words = blocks.map(b => new Uint8Array(b.size));
  const sure = blocks.map(b => new Array<number>(b.size).fill(0));
  let from = 0;
  for (let i = 0; i < 255; i++)
    blocks.forEach((b, j) => {
      if (i >= b.size) return;
      words[j][i] = got.words[from];
      sure[j][i] = got.sure[from++];
    });
  const parts: number[] = [];
  let mended = 0;
  let broken = 0;
  blocks.forEach((b, j) => {
    const fixed = mend(words[j], sure[j], b.check);
    if (!fixed) broken++;
    else {
      protect(fixed, b.check).forEach((v, i) => {
        if (v !== words[j][i]) mended++;
      });
      parts.push(...fixed);
    }
  });
  if (broken) return { match, agree, broken, blocks: blocks.length };
  const bytes = Uint8Array.from(parts).subarray(0, (head[1] << 8) | head[2]);
  if (checksum(bytes) !== ((head[3] << 8) | head[4])) return { match, agree };
  return { match, agree, kind: head[0], bytes, mended, room, size: s };
}

interface Try {
  corners: Point[];
  area: number;
  cell: number;
  lost?: number;
}

/** Sorts the points clockwise around their center. */
function around(marks: Mark[]) {
  const cx = marks.reduce((sum, m) => sum + m.x, 0) / marks.length;
  const cy = marks.reduce((sum, m) => sum + m.y, 0) / marks.length;
  return [...marks].sort(
    (p, q) => Math.atan2(p.y - cy, p.x - cx) - Math.atan2(q.y - cy, q.x - cx),
  );
}
const alike = (marks: Mark[]) => {
  const sizes = marks.map(m => m.size);
  return Math.max(...sizes) <= 2 * Math.min(...sizes);
};
const cellOf = (marks: Mark[]) =>
  marks.reduce((sum, m) => sum + m.size, 0) / marks.length / MARK;
const cornerTurn = (p: Point, q: Point, o: Point) =>
  (q[0] - p[0]) * (o[1] - q[1]) - (q[1] - p[1]) * (o[0] - q[0]);

/** Groups of four targets that could be the corners, largest first. */
function foursOf(marks: Mark[]) {
  const tries: Try[] = [];
  const n = marks.length;
  for (let a = 0; a < n; a++)
    for (let b = a + 1; b < n; b++)
      for (let c = b + 1; c < n; c++)
        for (let d = c + 1; d < n; d++) {
          const four = around([marks[a], marks[b], marks[c], marks[d]]);
          if (!alike(four)) continue;
          const corners = four.map((m): Point => [m.x, m.y]);
          const turns = corners.map((p, i) =>
            cornerTurn(p, corners[(i + 1) % 4], corners[(i + 2) % 4]),
          );
          if (turns.some(t => t <= 0)) continue;
          tries.push({
            corners,
            area: turns.reduce((sum, t) => sum + t, 0),
            cell: cellOf(four),
          });
        }
  return tries.sort((a, b) => b.area - a.area).slice(0, 12);
}

/** Groups of three targets, with a guess for the fourth, which is missing. */
function threesOf(marks: Mark[]) {
  const tries: Try[] = [];
  const n = marks.length;
  for (let a = 0; a < n; a++)
    for (let b = a + 1; b < n; b++)
      for (let c = b + 1; c < n; c++) {
        const three = around([marks[a], marks[b], marks[c]]);
        if (!alike(three)) continue;
        const p = three.map((m): Point => [m.x, m.y]);
        const area = cornerTurn(p[0], p[1], p[2]);
        // The missing corner is opposite the angle that is closest to square.
        const straight = p.map((q, i) => {
          const [u, v] = [p[(i + 1) % 3], p[(i + 2) % 3]];
          const [ux, uy] = [u[0] - q[0], u[1] - q[1]];
          const [vx, vy] = [v[0] - q[0], v[1] - q[1]];
          return (
            Math.abs(ux * vx + uy * vy) /
            (Math.hypot(ux, uy) * Math.hypot(vx, vy))
          );
        });
        const i = straight.indexOf(Math.min(...straight));
        if (area <= 0 || straight[i] > 0.6) continue;
        const [q, u, v] = [p[i], p[(i + 1) % 3], p[(i + 2) % 3]];
        tries.push({
          corners: [q, u, [u[0] + v[0] - q[0], u[1] + v[1] - q[1]], v],
          area,
          cell: cellOf(three),
          lost: 2,
        });
      }
  return tries.sort((a, b) => b.area - a.area).slice(0, 4);
}

/**
 * Finds and reads a wave in an image, clean or photographed. Throws a `WaveError`
 * when there is none or when it can't be read. `trace` receives debugging notes.
 */
export function readWave(image: Gray, trace?: (text: string) => void): Reading {
  let broken = false;
  const attempt = ({ corners, cell, lost }: Try): Reading | null => {
    const white = whiteness(image, cell);
    const side = (i: number) =>
      Math.hypot(
        corners[i][0] - corners[(i + 1) % 4][0],
        corners[i][1] - corners[(i + 1) % 4][1],
      );
    for (let turn = 0; turn < 4; turn++) {
      const long = side(turn) + side((turn + 2) % 4);
      const short = side((turn + 1) % 4) + side((turn + 3) % 4);
      const turned = [0, 1, 2, 3].map(i => corners[(i + turn) % 4]);
      for (const s of WAVE_SIZES) {
        const shape = (columns(s) - MARK) / (rows(s) - MARK);
        const seen = long / short / shape;
        if (seen < 0.6 || seen > 1.7) continue;
        const four =
          lost === undefined
            ? turned
            : guessCorner(image, turned, (lost - turn + 4) % 4, s, white);
        const read = readAt(image, four, s, white);
        if (!read) continue;
        trace?.(
          `${s.bars} bars, turn ${turn}, missing ${
            lost ?? 'none'
          }: ${JSON.stringify({ ...read, bytes: undefined })}`,
        );
        if (read.bytes) {
          const { kind, bytes, mended, room, size } = read;
          return { kind, bytes, mended, room, size };
        }
        if (read.match >= 0.72) broken = true;
      }
    }
    return null;
  };
  const first = <T>(list: T[], run: (item: T) => Reading | null) => {
    for (const item of list) {
      const read = run(item);
      if (read) return read;
    }
    return null;
  };

  const dark = inkOf(image);
  const strict = findMarks(image, dark);
  trace?.(`targets: ${JSON.stringify(strict)}`);
  const easy = first(foursOf(strict), attempt);
  if (easy) return easy;

  // Some target is damaged: searches again, tolerating defects.
  const cells = strict.length
    ? [strict[0].size / MARK]
    : [2.5, 3.2, 4, 5, 6.3, 8, 10];
  for (const cell of cells) {
    const marks = seekMarks(image, dark, cell);
    trace?.(`damaged targets: ${JSON.stringify(marks)}`);
    const read =
      first(foursOf(marks), attempt) ?? first(threesOf(marks), attempt);
    if (read) return read;
  }
  throw broken
    ? new WaveError('unreadable', 'Found a wave, but too much of it is missing')
    : new WaveError('not-found', 'There is no wave in this image');
}
