// Reed-Solomon error correction, the same family used by QR codes and CDs. It
// fixes `check / 2` wrong bytes, or up to `check` when the doubtful ones are known.

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ ((x >> 7) * 0x11d);
}
const mul = (a: number, b: number) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
const inv = (a: number) => EXP[255 - LOG[a]];

// In these polynomials, position i is the coefficient of x^i.
function product(a: number[], b: number[]) {
  const out = new Array<number>(a.length + b.length - 1).fill(0);
  a.forEach((x, i) => b.forEach((y, j) => (out[i + j] ^= mul(x, y))));
  return out;
}
const at = (p: number[], x: number) =>
  p.reduceRight((sum, c) => mul(sum, x) ^ c, 0);

/** Returns the data followed by the correction bytes. At most 255 in all. */
export function protect(data: Uint8Array, check: number) {
  let divisor = [1];
  for (let i = 0; i < check; i++) divisor = product([EXP[i], 1], divisor);
  const rest = new Uint8Array(check);
  for (const b of data) {
    const factor = b ^ rest[0];
    rest.copyWithin(0, 1);
    rest[check - 1] = 0;
    for (let j = 0; j < check; j++)
      rest[j] ^= mul(divisor[check - 1 - j], factor);
  }
  const out = new Uint8Array(data.length + check);
  out.set(data);
  out.set(rest, data.length);
  return out;
}

/** The corrected data, or null when there are too many errors. */
export function repair(word: Uint8Array, check: number, doubt: number[] = []) {
  const n = word.length;
  const syndromes = Array.from({ length: check }, (_, i) =>
    word.reduce((sum, b) => mul(sum, EXP[i]) ^ b, 0),
  );
  if (syndromes.every(s => !s)) return word.slice(0, n - check);
  // Berlekamp-Massey, starting from the bytes already known to be doubtful.
  let locator = [1];
  for (const i of doubt) locator = product(locator, [1, EXP[n - 1 - i]]);
  let last = locator.slice();
  let errors = doubt.length;
  for (let r = doubt.length; r < check; r++) {
    let gap = 0;
    locator.forEach((c, i) => (gap ^= i <= r ? mul(c, syndromes[r - i]) : 0));
    last = [0, ...last];
    if (!gap) continue;
    const next = Array.from(
      { length: Math.max(locator.length, last.length) },
      (_, i) => (locator[i] ?? 0) ^ mul(gap, last[i] ?? 0),
    );
    if (2 * errors <= r + doubt.length) {
      errors = r + 1 + doubt.length - errors;
      last = locator.map(c => mul(c, inv(gap)));
    }
    locator = next;
  }
  while (locator.length > 1 && !locator[locator.length - 1]) locator.pop();
  if (2 * (locator.length - 1) - doubt.length > check) return null;
  const values = product(syndromes, locator).slice(0, check);
  const slope = locator.map((c, i) => (i % 2 ? c : 0)).slice(1);
  const out = word.slice();
  let found = 0;
  for (let i = 0; i < n; i++) {
    const power = n - 1 - i;
    const x = EXP[(255 - power) % 255];
    if (at(locator, x)) continue;
    const under = at(slope, x);
    if (!under) return null;
    found++;
    out[i] ^= mul(EXP[power], mul(at(values, x), inv(under)));
  }
  if (found !== locator.length - 1) return null;
  for (let i = 0; i < check; i++)
    if (out.reduce((sum, b) => mul(sum, EXP[i]) ^ b, 0)) return null;
  return out.slice(0, n - check);
}
