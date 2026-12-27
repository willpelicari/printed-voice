/** A made-up "voice" that says a few vowels, so that no real person is needed. */
export function fakeVoice(seconds = 6, rate = 16000) {
  const vowels = [
    [730, 1090, 2440],
    [270, 2290, 3010],
    [570, 840, 2410],
    [530, 1840, 2480],
  ];
  const out = new Float32Array(Math.round(seconds * rate));
  let turn = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    const beat = t * 2.5;
    const loud =
      Math.sin(Math.PI * (beat % 1)) ** 0.7 *
      (Math.floor(beat) % 6 === 5 ? 0 : 0.5 + 0.5 * Math.sin(t * 1.7) ** 2);
    const f0 = 210 + 45 * Math.sin(t * 2.1) + 6 * Math.sin(t * 34);
    turn += f0 / rate;
    const shape = vowels[Math.floor(beat) % vowels.length];
    let v = 0;
    for (let h = 1; h * f0 < 5000; h++) {
      const gain = shape.reduce(
        (sum, f, k) => sum + 0.6 ** k / (1 + ((h * f0 - f) / 110) ** 2),
        0.01,
      );
      v += (gain * Math.sin(2 * Math.PI * h * turn)) / Math.sqrt(h);
    }
    out[i] = 0.35 * loud * v;
  }
  return out;
}
