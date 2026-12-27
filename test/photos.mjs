import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as voice from 'printed-voice';
import { takePhoto } from 'printed-voice/photo';
import { fakeVoice } from '../scripts/voice.mjs';

const pen = { thick: 3, pen: true };
const SHOTS = {
  'a good photo': { pixels: 6, yaw: 5, pitch: 4, roll: 3, blur: 1, noise: 5 },
  'a curved page': {
    pixels: 6,
    yaw: 12,
    pitch: 10,
    curve: 0.06,
    blur: 1.5,
    noise: 6,
    shadow: 0.4,
  },
  'low light, upside down': {
    pixels: 5,
    roll: 180,
    blur: 1.5,
    noise: 22,
    shadow: 0.6,
  },
  'a stain': { pixels: 6, yaw: 5, blur: 1.2, noise: 5, stain: 0.1 },
  'a pen stroke across it': {
    pixels: 5,
    yaw: 5,
    blur: 1,
    noise: 5,
    scratches: [{ from: [0, 0.1], to: [1, 0.9], ...pen }],
  },
  'a scratch along the middle': {
    pixels: 5,
    pitch: 5,
    blur: 1,
    noise: 5,
    scratches: [{ from: [0, 0.5], to: [1, 0.5], thick: 3 }],
  },
  'a missing target': {
    pixels: 5,
    yaw: 5,
    pitch: 5,
    blur: 1,
    noise: 5,
    scratches: [{ from: [0, 0], to: [0.04, 0.08], thick: 24 }],
  },
};

/** Reads one size of wave in every photo; each size has its own test file. */
export function checkPhotos(size) {
  const samples = fakeVoice(5);
  const levels = voice.levelsOf(samples, size);
  const bytes = voice.encodeVoice(samples, voice.waveCapacity(size, levels));
  const image = voice.paintWave(voice.makeWave(1, bytes, size, levels), 4);
  for (const [name, shot] of Object.entries(SHOTS))
    test(`${size.bars} bars, ${name}`, () =>
      assert.deepEqual(voice.readWave(takePhoto(image, 4, shot)).bytes, bytes));
}
