import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import * as voice from 'printed-voice';
import { fakeVoice } from '../scripts/voice.mjs';
import { loudness, print } from './golden.mjs';

const golden = JSON.parse(
  readFileSync(new URL('golden.json', import.meta.url), 'utf8'),
);

test('draws and reads the waves that are already on paper', () => {
  for (const { size, levels, bytes, drawing, loudness: loud } of golden) {
    const data = new Uint8Array(Buffer.from(bytes, 'base64'));
    const wave = voice.makeWave(voice.VOICE, data, size, levels);
    assert.equal(print(wave), drawing);
    const read = voice.readWave(voice.paintWave(wave, 4));
    assert.deepEqual(read.bytes, data);
    assert.equal(read.kind, voice.VOICE);
    loudness(voice.decodeVoice(read.bytes)).forEach((v, i) =>
      assert.ok(Math.abs(v - loud[i]) < 0.001),
    );
  }
});

test('writes a voice and gives it back as a sound file', () => {
  const samples = fakeVoice(5);
  const image = voice.paintWave(voice.writeVoice(samples), 4);
  const { file, type } = voice.readSound(image);
  assert.equal(type, 'audio/wav');
  assert.equal(String.fromCharCode(...file.subarray(0, 4)), 'RIFF');
  const sound = new Int16Array(file.slice(44).buffer);
  assert.ok(Math.abs(sound.length - samples.length) <= 320);
  const power = x => x.reduce((sum, v) => sum + v * v, 0) / x.length;
  const heard = power(Float32Array.from(sound, v => v / 32767));
  assert.ok(Math.abs(10 * Math.log10(heard / power(samples))) < 3);
});

test('takes Opus packets out of an Ogg file and puts them back', () => {
  const packets = [40, 127, 128, 300, 1].map((n, k) =>
    Array.from({ length: n }, (_, i) => (i * 31 + k) & 255),
  );
  const bytes = Uint8Array.from(
    packets.flatMap(p => [
      ...(p.length < 128
        ? [p.length]
        : [128 | (p.length >> 8), p.length & 255]),
      ...p,
    ]),
  );
  assert.deepEqual(voice.fromOgg(voice.toOgg(bytes)), bytes);
});

test('explains each problem with a code', () => {
  const code = wanted => error =>
    error instanceof voice.WaveError && error.code === wanted;
  const [size] = voice.WAVE_SIZES;
  const levels = Array(size.bars).fill(8);
  const room = voice.waveCapacity(size, levels);
  assert.throws(
    () => voice.makeWave(1, new Uint8Array(room + 1), size, levels),
    code('too-long'),
  );
  assert.throws(() => voice.encodeVoice(fakeVoice(30), 200), code('too-long'));
  const blank = {
    width: 300,
    height: 200,
    data: new Uint8Array(6e4).fill(200),
  };
  assert.throws(() => voice.readWave(blank), code('not-found'));
});

test('keeps any other data and says which kind it is', () => {
  const [size] = voice.WAVE_SIZES;
  const levels = Array.from({ length: size.bars }, (_, i) => (i * 5) % 16);
  const bytes = Uint8Array.from({ length: 200 }, (_, i) => (i * i) & 255);
  const image = voice.paintWave(voice.makeWave(200, bytes, size, levels), 4);
  const read = voice.readWave(image);
  assert.equal(read.kind, 200);
  assert.deepEqual(read.bytes, bytes);
  assert.throws(() => voice.readSound(image), /kind 200/);
});

test('works with require too', () => {
  const same = createRequire(import.meta.url)('printed-voice');
  assert.deepEqual(Object.keys(same).sort(), Object.keys(voice).sort());
});
