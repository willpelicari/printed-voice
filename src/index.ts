// Prints a voice as a sound wave and plays it back from a photo of the page.
import { WAVE_SIZES } from './format.ts';
import type { Gray, WaveSize } from './format.ts';
import { toOgg } from './opus.ts';
import { readWave } from './read.ts';
import type { Reading } from './read.ts';
import { decodeVoice, encodeVoice } from './voice.ts';
import { toWav } from './wav.ts';
import { levelsOf, makeWave, waveCapacity } from './write.ts';

/** The bytes are speech compressed by `encodeVoice`. */
export const VOICE = 1;
/** The bytes are Opus packets, as `fromOgg` returns them. */
export const OPUS = 2;

/** Turns a recording (mono, 16 kHz, from -1 to 1) into a wave ready to print. */
export function writeVoice(
  samples: Float32Array,
  size: WaveSize = WAVE_SIZES[1],
) {
  const levels = levelsOf(samples, size);
  const bytes = encodeVoice(samples, waveCapacity(size, levels));
  return makeWave(VOICE, bytes, size, levels);
}

export interface Sound {
  /** A whole audio file, ready to be saved or played. */
  file: Uint8Array;
  type: 'audio/wav' | 'audio/ogg';
  reading: Reading;
}

/** Finds the wave in an image and gives back the sound that it holds. */
export function readSound(image: Gray): Sound {
  const reading = readWave(image);
  if (reading.kind === VOICE)
    return {
      file: toWav(decodeVoice(reading.bytes)),
      type: 'audio/wav',
      reading,
    };
  if (reading.kind === OPUS)
    return { file: toOgg(reading.bytes), type: 'audio/ogg', reading };
  throw new Error(`This wave holds data of kind ${reading.kind}, not a sound`);
}

export { columns, MARK, QUIET, rows, WAVE_SIZES } from './format.ts';
export type { Gray, Wave, WaveSize } from './format.ts';
export { WaveError } from './errors.ts';
export type { WaveProblem } from './errors.ts';
export { fromOgg, toOgg } from './opus.ts';
export { readWave } from './read.ts';
export type { Reading } from './read.ts';
export { decodeVoice, encodeVoice, RATE } from './voice.ts';
export { toWav } from './wav.ts';
export {
  levelsOf,
  makeWave,
  paintWave,
  waveCapacity,
  wavePath,
  waveSvg,
} from './write.ts';
