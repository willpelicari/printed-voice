// Fakes the photo of a printed page: angle, curve of the book, shadow, blur, ink
// that isn't quite black, and noise. It tests the reader without printing.
import type { Gray } from './format.ts';

export interface Shot {
  /** Photo pixels for each dot of the drawing. */
  pixels: number;
  /** Tilt sideways and backwards, and rotation, in degrees. */
  yaw?: number;
  pitch?: number;
  roll?: number;
  /** How far the middle of the page rises, relative to the drawing's width. */
  curve?: number;
  /** Blur, in photo pixels, and noise, in tones from 0 to 255. */
  blur?: number;
  noise?: number;
  /** How much a shadow darkens one side, from 0 to 1. */
  shadow?: number;
  /** A round stain on the paper, relative to the drawing's width. */
  stain?: number;
  /** Straight scratches: both ends, 0 to 1 in the drawing, and width in dots. */
  scratches?: {
    from: [number, number];
    to: [number, number];
    thick: number;
    /** Dark pen or, without it, ink torn off so that the paper shows. */
    pen?: boolean;
  }[];
  seed?: number;
}

/** `scale` is how many pixels the original image has for each dot. */
export function takePhoto(image: Gray, scale: number, shot: Shot): Gray {
  const { width: w, height: h, data } = image;
  const rad = Math.PI / 180;
  const [a, b, c] = [shot.yaw, shot.pitch, shot.roll].map(v => (v ?? 0) * rad);
  const k = shot.pixels / scale;
  const far = w * 1.5; // distance to the camera
  const turn = ([x, y, z]: number[]) => {
    [x, z] = [
      x * Math.cos(a) + z * Math.sin(a),
      z * Math.cos(a) - x * Math.sin(a),
    ];
    [y, z] = [
      y * Math.cos(b) + z * Math.sin(b),
      z * Math.cos(b) - y * Math.sin(b),
    ];
    return [
      x * Math.cos(c) - y * Math.sin(c),
      x * Math.sin(c) + y * Math.cos(c),
      z,
    ];
  };
  const curve = (shot.curve ?? 0) * w;
  const project = (x: number, y: number) => {
    const bend = curve * (1 - (2 * x) / w) * (1 + (2 * x) / w);
    const [u, v, z] = turn([x, y, bend]);
    const zoom = (far / (far - z)) * k;
    return [u * zoom, v * zoom];
  };
  const edges: number[][] = [];
  for (let i = 0; i <= 20; i++)
    for (const y of [-h / 2, h / 2]) edges.push(project((i / 20 - 0.5) * w, y));
  const pad = 0.05 * w * k;
  const left = Math.min(...edges.map(e => e[0])) - pad;
  const top = Math.min(...edges.map(e => e[1])) - pad;
  const width = Math.ceil(Math.max(...edges.map(e => e[0])) + pad - left);
  const height = Math.ceil(Math.max(...edges.map(e => e[1])) + pad - top);

  // For each pixel of the photo, finds the spot of paper that lands there.
  const paper = (px: number, py: number, start: number[]) => {
    let [x, y] = start;
    for (let i = 0; i < 4; i++) {
      const [u, v] = project(x, y);
      const [ux, vx] = project(x + 1, y);
      const [uy, vy] = project(x, y + 1);
      const [m, n, o, p] = [ux - u, uy - u, vx - v, vy - v];
      const det = m * p - n * o;
      const [eu, ev] = [px - u, py - v];
      const sx = (p * eu - n * ev) / det;
      const sy = (m * ev - o * eu) / det;
      x += sx;
      y += sy;
      if (Math.abs(sx) + Math.abs(sy) < 0.02) break;
    }
    return [x, y];
  };
  const sharp = new Float32Array(width * height);
  let row = [0, 0];
  for (let y = 0; y < height; y++) {
    let spot = row;
    for (let x = 0; x < width; x++) {
      spot = paper(x + left + 0.5, y + top + 0.5, spot);
      if (!x) row = spot;
      const [ex, ey] = [0.25 / k, 0.25 / k];
      let total = 0;
      for (const [i, j] of [
        [-ex, -ey],
        [ex, -ey],
        [-ex, ey],
        [ex, ey],
      ]) {
        const sx = Math.floor(spot[0] + i + w / 2);
        const sy = Math.floor(spot[1] + j + h / 2);
        total +=
          sx < 0 || sy < 0 || sx >= w || sy >= h ? 255 : data[sy * w + sx];
      }
      sharp[y * width + x] = total / 4;
      for (const line of shot.scratches ?? []) {
        const [ax, ay] = [line.from[0] * w, line.from[1] * h];
        const [bx, by] = [line.to[0] * w - ax, line.to[1] * h - ay];
        const [qx, qy] = [spot[0] + w / 2 - ax, spot[1] + h / 2 - ay];
        const along = (qx * bx + qy * by) / (bx * bx + by * by);
        const near = Math.max(0, Math.min(1, along));
        if (
          Math.hypot(qx - near * bx, qy - near * by) <
          (line.thick * scale) / 2
        )
          sharp[y * width + x] = line.pen ? 0 : 255;
      }
      if (
        shot.stain &&
        Math.hypot(spot[0] - w * 0.12, spot[1] + h * 0.1) < (shot.stain * w) / 2
      )
        sharp[y * width + x] = 120;
    }
  }

  const sigma = shot.blur ?? 0;
  const size = Math.ceil(sigma * 3);
  const kernel = Array.from({ length: size * 2 + 1 }, (_, i) =>
    Math.exp(-((i - size) ** 2) / (2 * sigma * sigma || 1)),
  );
  const sum = kernel.reduce((s, v) => s + v, 0);
  const smooth = (from: Float32Array, dx: number, dy: number) => {
    const out = new Float32Array(from.length);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        let total = 0;
        for (let i = -size; i <= size; i++) {
          const sx = Math.max(0, Math.min(width - 1, x + i * dx));
          const sy = Math.max(0, Math.min(height - 1, y + i * dy));
          total += kernel[i + size] * from[sy * width + sx];
        }
        out[y * width + x] = total / sum;
      }
    return out;
  };
  const soft = size ? smooth(smooth(sharp, 1, 0), 0, 1) : sharp;

  let seed = shot.seed ?? 1;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    return (seed >>> 0) / 2 ** 32;
  };
  const out = new Uint8ClampedArray(width * height);
  soft.forEach((v, i) => {
    const light =
      1 -
      (shot.shadow ?? 0) *
        (0.5 +
          0.5 * Math.sin(((i % width) / width) * 5 + (i / width / height) * 2));
    const grain =
      (shot.noise ?? 0) *
      Math.sqrt(-2 * Math.log(random() || 1e-9)) *
      Math.cos(2 * Math.PI * random());
    out[i] = (45 + (v / 255) * 175) * light + grain;
  });
  return { width, height, data: out };
}
