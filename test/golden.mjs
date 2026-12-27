import { createHash } from 'node:crypto';

/** A fingerprint of every dot in the drawing. */
export const print = wave =>
  createHash('sha256')
    .update(wave.dark.map(row => row.join('')).join('\n'))
    .digest('hex');

/** How loud the sound is every 100 ms, which tells two voices apart well enough. */
export const loudness = samples =>
  Array.from({ length: Math.floor(samples.length / 1600) }, (_, i) => {
    const part = samples.subarray(i * 1600, (i + 1) * 1600);
    return Number(
      Math.sqrt(part.reduce((sum, v) => sum + v * v, 0) / 1600).toFixed(4),
    );
  });
