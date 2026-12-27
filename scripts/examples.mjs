// Remakes the pictures in examples/, with a made-up voice.
// The photo becomes a JPEG with `sips`, which only exists on a Mac.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { paintWave, waveSvg, writeVoice } from 'printed-voice';
import { takePhoto } from 'printed-voice/photo';
import { toPng } from './png.mjs';
import { fakeVoice } from './voice.mjs';

const wave = writeVoice(fakeVoice());
const folder = new URL('../examples/', import.meta.url);
mkdirSync(folder, { recursive: true });
writeFileSync(new URL('wave.svg', folder), waveSvg(wave));
writeFileSync(new URL('wave.png', folder), toPng(paintWave(wave, 4)));
const shot = {
  pixels: 5,
  yaw: 12,
  pitch: 10,
  roll: -4,
  curve: 0.05,
  blur: 1.2,
  noise: 5,
  shadow: 0.35,
};
writeFileSync(
  new URL('photo.png', folder),
  toPng(takePhoto(paintWave(wave, 4), 4, shot)),
);
const [png, jpg] = ['photo.png', 'photo.jpg'].map(n =>
  fileURLToPath(new URL(n, folder)),
);
execFileSync('sips', [
  '-s',
  'format',
  'jpeg',
  '-s',
  'formatOptions',
  '80',
  png,
  '--out',
  jpg,
]);
rmSync(png);
