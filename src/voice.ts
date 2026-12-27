// Turns speech into a few bytes and back into sound. The voice becomes a picture
// (a spectrogram: time across, tones upwards), which is compressed like a JPEG,
// along with the pitch at each moment. On the way back the voice is rebuilt from
// that picture, so it resembles the original without being a copy of it.

import { WaveError } from './errors.ts';

export const RATE = 16000;
const HOP = 320; // 20 ms
const FFT = 1024;
const HALF = FFT / 2;
const BANDS = 24;
const BLOCK = 16; // frames per block of the picture
const PITCH_STEP = 2; // the pitch is stored every 2 frames
const F0_MIN = 70;
const F0_MAX = 500;
const PITCH_LEVELS = 128;
/** Up to which frequency the voice is voiced; above that it is breath. */
const CUTOFFS = [0, 1200, 3000, 5500];
const FLOOR = -4; // log10 of the lowest power stored, relative to the peak

// ---------------------------------------------------------------------- maths

function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const step = (-2 * Math.PI) / len;
    for (let k = 0; k < len / 2; k++) {
      const c = Math.cos(step * k);
      const s = Math.sin(step * k);
      for (let i = k; i < n; i += len) {
        const j = i + len / 2;
        const r = re[j] * c - im[j] * s;
        const m = re[j] * s + im[j] * c;
        re[j] = re[i] - r;
        im[j] = im[i] - m;
        re[i] += r;
        im[i] += m;
      }
    }
  }
}

const mel = (f: number) => 2595 * Math.log10(1 + f / 700);
const hertz = (m: number) => 700 * (10 ** (m / 2595) - 1);
const centers = Array.from({ length: BANDS }, (_, b) =>
  hertz(mel(80) + ((mel(7600) - mel(80)) * b) / (BANDS - 1)),
);

function dctTable(n: number) {
  return Array.from({ length: n }, (_, k) =>
    Float64Array.from(
      { length: n },
      (_v, i) =>
        Math.sqrt((k ? 2 : 1) / n) * Math.cos((Math.PI * (i + 0.5) * k) / n),
    ),
  );
}
const overBands = dctTable(BANDS);
const overTime = dctTable(BLOCK);

// ----------------------------------------------------------- arithmetic coder

/** Learns, while coding, how likely each answer is in each situation. */
class Odds {
  private seen = new Map<number, [number, number]>();
  of(context: number) {
    let odds = this.seen.get(context);
    if (!odds) this.seen.set(context, (odds = [0.5, 0.5]));
    return odds;
  }
  static chance([no, yes]: [number, number]) {
    const p = Math.round((4096 * no) / (no + yes));
    return Math.min(4064, Math.max(32, p));
  }
  static learn(odds: [number, number], bit: number) {
    odds[bit] += 1;
    if (odds[0] + odds[1] > 60) {
      odds[0] /= 2;
      odds[1] /= 2;
    }
  }
}

interface Coder {
  bit(context: number, value?: number): number;
}

class Writer implements Coder {
  private odds = new Odds();
  private low = 0;
  private range = 0xffffffff;
  private cache = 0;
  private pending = 0;
  private first = true;
  private out: number[] = [];

  bit(context: number, value = 0) {
    const odds = this.odds.of(context);
    const bound = (this.range >>> 12) * Odds.chance(odds);
    if (value) {
      this.low += bound;
      this.range -= bound;
    } else this.range = bound;
    Odds.learn(odds, value);
    while (this.range < 0x1000000) {
      this.range = (this.range * 256) >>> 0;
      this.shift();
    }
    return value;
  }

  private shift() {
    if (this.low < 0xff000000 || this.low > 0xffffffff) {
      const carry = this.low > 0xffffffff ? 1 : 0;
      if (!this.first) this.out.push((this.cache + carry) & 255);
      this.first = false;
      for (; this.pending; this.pending--) this.out.push((255 + carry) & 255);
      this.cache = Math.floor(this.low / 0x1000000) & 255;
    } else this.pending++;
    this.low = (this.low % 0x1000000) * 256;
  }

  finish() {
    for (let i = 0; i < 5; i++) this.shift();
    // The reader fills in with zeros, so trailing zeros can be left out.
    while (this.out.length && !this.out[this.out.length - 1]) this.out.pop();
    return Uint8Array.from(this.out);
  }
}

class Reader implements Coder {
  private odds = new Odds();
  private range = 0xffffffff;
  private code = 0;
  private at = 0;
  private bytes: Uint8Array;
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    for (let i = 0; i < 4; i++) this.next();
  }
  private next() {
    this.code = ((this.code * 256) >>> 0) + (this.bytes[this.at++] ?? 0);
  }
  bit(context: number) {
    const odds = this.odds.of(context);
    const bound = (this.range >>> 12) * Odds.chance(odds);
    const value = this.code >= bound ? 1 : 0;
    if (value) {
      this.code -= bound;
      this.range -= bound;
    } else this.range = bound;
    Odds.learn(odds, value);
    while (this.range < 0x1000000) {
      this.range = (this.range * 256) >>> 0;
      this.next();
    }
    return value;
  }
}

/** A signed integer: is it zero, its sign, and its size in unary. */
function integer(coder: Coder, context: number, value = 0) {
  const base = context * 32;
  if (!coder.bit(base, value ? 1 : 0)) return 0;
  const negative = coder.bit(base + 1, value < 0 ? 1 : 0);
  const size = Math.abs(value);
  let n = 1;
  while (coder.bit(base + 2 + Math.min(n, 20), n < size ? 1 : 0)) n++;
  return negative ? -n : n;
}

// ------------------------------------------------------------------- analysis

interface Frames {
  count: number;
  /** log10 of the power in each band, frame by frame. */
  picture: Float64Array;
  /** One value every PITCH_STEP frames; 0 means unvoiced. */
  pitch: number[];
  cutoff: number[];
}

const pitchOf = (level: number) =>
  F0_MIN * (F0_MAX / F0_MIN) ** (level / (PITCH_LEVELS - 1));

function trackPitch(x: Float32Array, frames: number) {
  // Normalised autocorrelation at 8 kHz, with the best path found by dynamic
  // programming, so that the pitch doesn't jump an octave inside a word.
  const half = new Float32Array(x.length >> 1);
  for (let i = 0; i < half.length; i++)
    half[i] = (x[2 * i] + (x[2 * i + 1] ?? 0)) / 2;
  const rate = RATE / 2;
  const width = 320;
  const steps = Math.ceil(frames / PITCH_STEP);
  const min = Math.floor(rate / F0_MAX);
  const max = Math.ceil(rate / F0_MIN);
  let loudest = 1e-9;
  const energies: number[] = [];
  const candidates: { lag: number; score: number }[][] = [];
  for (let s = 0; s < steps; s++) {
    const middle = ((s + 0.5) * PITCH_STEP * HOP) / 2;
    const start = Math.round(middle - (width + max) / 2);
    const at = (i: number) => half[start + i] ?? 0;
    let e0 = 0;
    for (let i = 0; i < width; i++) e0 += at(i) ** 2;
    energies.push(e0);
    loudest = Math.max(loudest, e0);
    const r = new Float64Array(max + 2);
    for (let lag = min - 1; lag <= max + 1; lag++) {
      let cross = 0;
      let e1 = 0;
      for (let i = 0; i < width; i++) {
        cross += at(i) * at(i + lag);
        e1 += at(i + lag) ** 2;
      }
      r[lag] = cross / Math.sqrt(e0 * e1 + 1e-9);
    }
    const found: { lag: number; score: number }[] = [];
    for (let lag = min; lag <= max; lag++)
      if (r[lag] > 0.3 && r[lag] >= r[lag - 1] && r[lag] > r[lag + 1]) {
        const bend = r[lag - 1] - 2 * r[lag] + r[lag + 1];
        const shift = bend ? (0.5 * (r[lag - 1] - r[lag + 1])) / bend : 0;
        // A slight push towards the shorter period avoids the octave below.
        found.push({ lag: lag + shift, score: r[lag] - (0.08 * lag) / max });
      }
    found.sort((a, b) => b.score - a.score);
    candidates.push(found.slice(0, 6));
  }
  const paths: { cost: number; from: number }[][] = [];
  candidates.forEach((list, s) => {
    const quiet = energies[s] < loudest * 3e-4;
    const options = [{ lag: 0, score: quiet ? 2 : 0.5 }, ...list];
    paths.push(
      options.map(option => {
        if (!s) return { cost: -option.score, from: 0 };
        const before = [{ lag: 0 }, ...candidates[s - 1]];
        let best = { cost: Infinity, from: 0 };
        before.forEach((b, from) => {
          const jump =
            b.lag && option.lag
              ? 0.9 * Math.abs(Math.log2(b.lag / option.lag))
              : b.lag || option.lag
              ? 0.15
              : 0;
          const cost = paths[s - 1][from].cost + jump - option.score;
          if (cost < best.cost) best = { cost, from };
        });
        return best;
      }),
    );
  });
  const pitch = new Array<number>(steps).fill(0);
  if (!steps) return pitch;
  let pick = paths[steps - 1].reduce(
    (best, p, i, all) => (p.cost < all[best].cost ? i : best),
    0,
  );
  for (let s = steps - 1; s >= 0; s--) {
    pitch[s] = pick ? rate / candidates[s][pick - 1].lag : 0;
    pick = paths[s][pick].from;
  }
  return pitch;
}

function analyse(x: Float32Array): Frames {
  const count = Math.max(1, Math.ceil(x.length / HOP));
  const pitch = trackPitch(x, count);
  const picture = new Float64Array(count * BANDS);
  const cutoff = pitch.map(() => 0);
  const votes = pitch.map(() => [0, 0, 0]);
  const size = 640;
  const window = Float64Array.from(
    { length: size },
    (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / size),
  );
  const energy = window.reduce((sum, w) => sum + w * w, 0);
  for (let f = 0; f < count; f++) {
    const re = new Float64Array(FFT);
    const im = new Float64Array(FFT);
    const start = Math.round((f + 0.5) * HOP - size / 2);
    for (let i = 0; i < size; i++) re[i] = (x[start + i] ?? 0) * window[i];
    fft(re, im);
    const power = new Float64Array(HALF + 1);
    for (let k = 0; k <= HALF; k++)
      power[k] = (re[k] ** 2 + im[k] ** 2) / energy;
    const step = Math.floor(f / PITCH_STEP);
    const f0 = pitch[step];
    // Averaging over the width of one harmonic erases the stripes of the voice
    // and leaves its outline, which is what changes from vowel to vowel.
    const sums = new Float64Array(HALF + 2);
    for (let k = 0; k <= HALF; k++) sums[k + 1] = sums[k] + power[k];
    const total = (upTo: number): number => {
      if (upTo < 0) return -total(-upTo);
      const at = Math.min(upTo, HALF);
      const whole = Math.floor(at);
      return sums[whole] + (at - whole) * power[Math.min(whole, HALF)];
    };
    for (let b = 0; b < BANDS; b++) {
      const near =
        centers[Math.min(b + 1, BANDS - 1)] - centers[Math.max(b - 1, 0)];
      const width = Math.max(f0 || 150, near / 2) / (RATE / FFT);
      const middle = centers[b] / (RATE / FFT) + 0.5;
      const from = middle - width / 2;
      const to = Math.min(middle + width / 2, HALF);
      picture[f * BANDS + b] = Math.log10(
        (total(to) - total(from)) / (to - from) + 1e-10,
      );
    }
    if (f0) {
      // In each part of the voice, compares the harmonic peaks with the valleys.
      [
        [300, 1200],
        [1200, 3000],
        [3000, 5500],
      ].forEach(([lo, hi], i) => {
        let peaks = 0;
        let valleys = 0;
        for (let h = Math.ceil(lo / f0); h * f0 < hi; h++) {
          const p = (h * f0 * FFT) / RATE;
          const v = ((h + 0.5) * f0 * FFT) / RATE;
          for (let d = -1; d <= 1; d++) {
            peaks += power[Math.round(p) + d];
            valleys += power[Math.min(HALF, Math.round(v) + d)];
          }
        }
        votes[step][i] += Math.log10((peaks + 1e-12) / (valleys + 1e-12));
      });
    }
  }
  pitch.forEach((f0, s) => {
    if (!f0) return;
    const mean = votes[s].map(v => v / PITCH_STEP);
    cutoff[s] = mean[1] < 0.35 ? 1 : mean[2] < 0.35 ? 2 : 3;
  });
  return { count, picture, pitch, cutoff };
}

// ------------------------------------------------------ from picture to bytes

/** How far off each detail of the picture may be: fine ones more so. */
const roughness = (k: number, t: number) => 1 + k * 0.09 + t * 0.13;

/** Encodes or decodes, depending on the coder; both sides walk alike. */
function pass(
  coder: Coder,
  count: number,
  step: number,
  given?: Frames & { coefs: Float64Array },
) {
  const steps = Math.ceil(count / PITCH_STEP);
  const pitch: number[] = [];
  const cutoff: number[] = [];
  let last = 64;
  let was = 0;
  let slope = 0;
  for (let s = 0; s < steps; s++) {
    const target = given?.cutoff[s] ?? 0;
    const voiced = coder.bit(1 + (was ? 1 : 0), target ? 1 : 0);
    let level = 0;
    if (voiced) {
      const high = coder.bit(3 + was, target > 1 ? 1 : 0);
      level = high ? 2 + coder.bit(8 + was, target > 2 ? 1 : 0) : 1;
      const f0 = given?.pitch[s] ?? 0;
      const wanted = Math.round(
        (Math.log(Math.max(F0_MIN, Math.min(F0_MAX, f0 || F0_MIN)) / F0_MIN) /
          Math.log(F0_MAX / F0_MIN)) *
          (PITCH_LEVELS - 1),
      );
      const context = was ? 11 + Math.max(-1, Math.min(1, slope)) : 14;
      const delta = integer(coder, context, wanted - last);
      slope = was ? delta : 0;
      last += delta;
      pitch.push(pitchOf(last));
    } else pitch.push(0);
    cutoff.push(level);
    was = level;
  }
  const blocks = Math.ceil(count / BLOCK);
  const levels = new Int16Array(blocks * BLOCK * BANDS);
  for (let block = 0; block < blocks; block++) {
    const base = block * BLOCK * BANDS;
    for (let t = 0; t < BLOCK; t++) {
      for (let k = 0; k < BANDS; k++) {
        const at = base + t * BANDS + k;
        const around =
          2 * Math.abs(k ? levels[at - 1] : 0) +
          2 * Math.abs(t ? levels[at - BANDS] : 0) +
          Math.abs(k && t ? levels[at - BANDS - 1] : 0) +
          Math.abs(k > 1 ? levels[at - 2] : 0);
        const near = Math.min(4, around);
        const zone = Math.min(5, Math.floor(Math.log2(1 + k + 1.5 * t)));
        const context = 20 + zone * 5 + near;
        // The mean level of a block is predicted from the block before it.
        const guess = !t && !k && block ? levels[at - BLOCK * BANDS] : 0;
        let level = 0;
        if (given) {
          const value = given.coefs[at] / (step * roughness(k, t));
          // Rounds slightly towards zero: it costs less and is hardly audible.
          level =
            Math.sign(value) *
            Math.floor(Math.abs(value) + (t || k > 2 ? 0.4 : 0.5));
        }
        levels[at] =
          guess + integer(coder, !t && !k ? 60 : context, level - guess);
      }
    }
  }
  return { pitch, cutoff, levels };
}

function transform(picture: Float64Array, count: number) {
  const blocks = Math.ceil(count / BLOCK);
  const coefs = new Float64Array(blocks * BLOCK * BANDS);
  for (let block = 0; block < blocks; block++)
    for (let t = 0; t < BLOCK; t++)
      for (let k = 0; k < BANDS; k++) {
        let sum = 0;
        for (let i = 0; i < BLOCK; i++) {
          const frame = Math.min(count - 1, block * BLOCK + i);
          let row = 0;
          for (let b = 0; b < BANDS; b++)
            row += overBands[k][b] * picture[frame * BANDS + b];
          sum += overTime[t][i] * row;
        }
        coefs[(block * BLOCK + t) * BANDS + k] = sum;
      }
  return coefs;
}

const stepOf = (code: number) => 0.06 * 1.02 ** code;

/** Compresses speech (mono, 16 kHz) at the best quality that fits in `limit`. */
export function encodeVoice(samples: Float32Array, limit: number): Uint8Array {
  const frames = analyse(samples);
  let peak = -Infinity;
  for (const v of frames.picture) peak = Math.max(peak, v);
  // Whatever is far quieter than the voice becomes silence and costs nothing.
  frames.picture.forEach((v, i) => {
    frames.picture[i] = Math.max(v - peak, FLOOR);
  });
  const given = { ...frames, coefs: transform(frames.picture, frames.count) };
  const attempt = (code: number) => {
    const writer = new Writer();
    pass(writer, frames.count, stepOf(code), given);
    const body = writer.finish();
    const out = new Uint8Array(body.length + 4);
    out[0] = frames.count >> 8;
    out[1] = frames.count & 255;
    out[2] = code;
    out[3] = Math.max(0, Math.min(255, Math.round((peak + 8) * 20)));
    out.set(body, 4);
    return out;
  };
  let lo = 0;
  let hi = 200;
  let best = attempt(hi);
  if (best.length > limit)
    throw new WaveError('too-long', 'The recording is too long for this room');
  while (lo < hi) {
    const middle = (lo + hi) >> 1;
    const tried = attempt(middle);
    if (tried.length <= limit) {
      best = tried;
      hi = middle;
    } else lo = middle + 1;
  }
  return best;
}

// ------------------------------------------------------------------ synthesis

export function decodeVoice(bytes: Uint8Array): Float32Array {
  const count = bytes[0] * 256 + bytes[1];
  const step = stepOf(bytes[2]);
  const peak = bytes[3] / 20 - 8;
  const { pitch, cutoff, levels } = pass(
    new Reader(bytes.subarray(4)),
    count,
    step,
  );
  const picture = new Float64Array(count * BANDS);
  for (let f = 0; f < count; f++) {
    const base = (f - (f % BLOCK)) * BANDS;
    for (let k = 0; k < BANDS; k++) {
      let value = 0;
      for (let t = 0; t < BLOCK; t++) {
        const level = levels[base + t * BANDS + k];
        if (level)
          value += level * step * roughness(k, t) * overTime[t][f % BLOCK];
      }
      // Compression shrank the fine details; gives some of the relief back.
      if (k > 1) value *= 1.12;
      for (let b = 0; b < BANDS; b++)
        picture[f * BANDS + b] += value * overBands[k][b];
    }
  }
  return synthesise({ count, picture, pitch, cutoff }, peak);
}

function synthesise({ count, picture, pitch, cutoff }: Frames, peak: number) {
  const out = new Float32Array(count * HOP);
  const bin = RATE / FFT;
  // For each frame: amplitude by frequency and the minimum phase that goes with
  // it, which keeps each pulse of the voice short, like that of a real throat.
  const spots = Array.from({ length: HALF + 1 }, (_, k) => {
    const f = k * bin;
    if (f <= centers[0]) return [0, 0, 0];
    let b = 0;
    while (b < BANDS - 2 && centers[b + 1] < f) b++;
    return [
      b,
      b + 1,
      Math.min(
        1,
        (mel(f) - mel(centers[b])) / (mel(centers[b + 1]) - mel(centers[b])),
      ),
    ];
  });
  const gains: Float64Array[] = [];
  const phases: Float64Array[] = [];
  for (let f = 0; f < count; f++) {
    const re = new Float64Array(FFT);
    const im = new Float64Array(FFT);
    const gain = new Float64Array(HALF + 1);
    for (let k = 0; k <= HALF; k++) {
      const [a, b, w] = spots[k];
      const level =
        picture[f * BANDS + a] * (1 - w) + picture[f * BANDS + b] * w;
      const quiet = level < FLOOR + 0.25 ? -2 : 0;
      const log = (Math.LN10 / 2) * (level + peak + quiet);
      gain[k] = Math.exp(log);
      re[k] = log;
      if (k && k < HALF) re[FFT - k] = log;
    }
    fft(re, im);
    for (let i = 1; i < HALF; i++) {
      re[i] *= 2 / FFT;
      re[FFT - i] = 0;
    }
    re[0] /= FFT;
    re[HALF] /= FFT;
    im.fill(0);
    fft(re, im);
    gains.push(gain);
    phases.push(im.slice(0, HALF + 1));
  }

  const at = (list: number[], f: number) =>
    list[Math.max(0, Math.min(list.length - 1, Math.floor(f / PITCH_STEP)))];
  /** The share of the energy that is voiced at each frequency. */
  const sung = (f: number, hz: number) => {
    const limit = CUTOFFS[at(cutoff, f)];
    if (!limit) return 0;
    return 0.97 / (1 + Math.exp((hz - limit * 1.15) / 250));
  };

  // Voiced part: one sine per harmonic, with its phase continuous across frames.
  let turn = 0;
  for (let f = 0; f <= count; f++) {
    const a = Math.max(0, f - 1);
    const b = Math.min(count - 1, f);
    let fa = at(pitch, a);
    let fb = at(pitch, b);
    if (!fa && !fb) continue;
    const start = Math.round((f - 0.5) * HOP);
    // Each stored pitch covers two frames; smooths the step between pairs.
    if (fa && fb && a % PITCH_STEP === PITCH_STEP - 1) fa = fb = (fa + fb) / 2;
    fa ||= fb;
    fb ||= fa;
    const harmonics = Math.floor(7800 / Math.max(fa, fb));
    const turns = new Float64Array(HOP);
    for (let i = 0; i < HOP; i++) {
      turn += (fa + ((fb - fa) * (i + 0.5)) / HOP) / RATE;
      turns[i] = turn;
    }
    turn %= 1;
    for (let h = 1; h <= harmonics; h++) {
      const ka = Math.min(HALF, Math.round((h * fa) / bin));
      const kb = Math.min(HALF, Math.round((h * fb) / bin));
      // Power per FFT bin → amplitude of the sine for a whole harmonic.
      const amp = (frame: number, k: number, f0: number) =>
        gains[frame][k] *
        Math.sqrt(sung(frame, k * bin)) *
        Math.sqrt((4 * f0) / RATE);
      const first = f ? amp(a, ka, fa) : 0;
      const second = f < count ? amp(b, kb, fb) : 0;
      if (first + second < 1e-6) continue;
      const pa = phases[a][ka];
      let pb = phases[b][kb];
      pb -= 2 * Math.PI * Math.round((pb - pa) / (2 * Math.PI));
      for (let i = 0; i < HOP; i++) {
        const j = start + i;
        if (j < 0 || j >= out.length) continue;
        const w = (i + 0.5) / HOP;
        out[j] +=
          (first * (1 - w) + second * w) *
          Math.cos(2 * Math.PI * h * turns[i] + pa + (pb - pa) * w);
      }
    }
  }

  // Breath: white noise shaped by the same picture. The draw never changes, so
  // the same wave always gives the same sound.
  let seed = 1;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2147483648 - 1;
  };
  const noise = Float64Array.from(
    { length: (count + 2) * HOP },
    () => random() * Math.sqrt(3),
  );
  for (let f = 0; f < count; f++) {
    const re = new Float64Array(FFT);
    const im = new Float64Array(FFT);
    const shape = (i: number) => Math.sin((Math.PI * (i + 0.5)) / (2 * HOP));
    for (let i = 0; i < 2 * HOP; i++) re[i] = noise[f * HOP + i] * shape(i);
    fft(re, im);
    for (let k = 0; k <= HALF; k++) {
      const g = (gains[f][k] * Math.sqrt(1 - sung(f, k * bin))) / FFT;
      re[k] *= g;
      im[k] *= -g; // conjugate: the forward FFT then acts as the inverse
      if (k && k < HALF) {
        re[FFT - k] = re[k];
        im[FFT - k] = -im[k];
      }
    }
    fft(re, im);
    const start = Math.round((f - 0.5) * HOP);
    for (let i = 0; i < 2 * HOP; i++) {
      const j = start + i;
      if (j >= 0 && j < out.length) out[j] += re[i] * shape(i);
    }
  }
  let loudest = 0;
  for (const v of out) loudest = Math.max(loudest, Math.abs(v));
  if (loudest > 0.98)
    for (let i = 0; i < out.length; i++) out[i] *= 0.98 / loudest;
  return out;
}
