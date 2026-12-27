// Writes test/golden.json, the waves that every future version must keep reading.
// Run it only to ADD a case: waves on paper can't be printed again.
import { existsSync, writeFileSync } from 'node:fs';
import {
  decodeVoice,
  encodeVoice,
  levelsOf,
  makeWave,
  waveCapacity,
  WAVE_SIZES,
} from 'printed-voice';
import { loudness, print } from '../test/golden.mjs';
import { fakeVoice } from './voice.mjs';

const file = new URL('../test/golden.json', import.meta.url);
if (existsSync(file)) throw new Error('test/golden.json already exists');
const samples = fakeVoice(5);
const cases = WAVE_SIZES.map(size => {
  const levels = levelsOf(samples, size);
  const bytes = encodeVoice(samples, waveCapacity(size, levels));
  return {
    size,
    levels,
    bytes: Buffer.from(bytes).toString('base64'),
    drawing: print(makeWave(1, bytes, size, levels)),
    loudness: loudness(decodeVoice(bytes)),
  };
});
writeFileSync(file, JSON.stringify(cases, null, 1) + '\n');
