/**
 * - `too-long`: the data doesn't fit in the wave that was asked for.
 * - `not-found`: the image has no wave, or not all of it.
 * - `unreadable`: there is a wave, but too much of it is damaged or blurred.
 */
export type WaveProblem = 'too-long' | 'not-found' | 'unreadable';

/** Carries a `code`, so that each app can explain the problem in its own words. */
export class WaveError extends Error {
  code: WaveProblem;
  constructor(code: WaveProblem, message: string) {
    super(message);
    this.name = 'WaveError';
    this.code = code;
  }
}
