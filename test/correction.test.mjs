import assert from 'node:assert/strict';
import { test } from 'node:test';
import { protect, repair } from '../dist/esm/reed-solomon.js';

test('repairs up to the promised limit, with and without hints', () => {
  for (let t = 0; t < 200; t++) {
    const check = 2 + (t % 60);
    const data = Uint8Array.from({ length: 1 + (t % 150) }, (_, i) => i * t);
    const word = protect(data, check);
    const spots = Array.from({ length: word.length }, (_, i) => i)
      .sort((a, b) => ((a * 37 + t) % 101) - ((b * 37 + t) % 101))
      .slice(0, check);
    const damaged = count => {
      const out = word.slice();
      for (const i of spots.slice(0, count)) out[i] ^= 1 + ((i * 7 + t) % 255);
      return out;
    };
    assert.deepEqual(repair(damaged(Math.floor(check / 2)), check), data);
    assert.deepEqual(repair(damaged(check), check, spots), data);
  }
});
