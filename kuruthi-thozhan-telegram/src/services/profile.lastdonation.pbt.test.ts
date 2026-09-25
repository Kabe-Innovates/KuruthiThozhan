/**
 * Property-based test for {@link validateLastDonationDate} (task 7.3).
 *
 * Property 11: Last-donation date validation (Req 2.4).
 *
 * A candidate last-donation `date` is acceptable relative to `now` iff it is
 * within the inclusive window `[now - 56 days, now]`:
 *   - not in the future (`date <= now`), and
 *   - not more than 56 days in the past (`date >= now - 56 days`).
 * Both boundaries are inclusive: 0 days past and exactly 56 days past are
 * valid, while any future date or a date 57+ days in the past is invalid.
 */

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { validateLastDonationDate, COOLDOWN_DAYS } from './profile.js';

/** Milliseconds in one day (UTC), mirroring profile.ts's internal arithmetic. */
const MS_PER_DAY = 24 * 60 * 60 * 1000;
/** The cooldown window in milliseconds (56 days). */
const COOLDOWN_MS = COOLDOWN_DAYS * MS_PER_DAY;

describe('Feature: kuruthi-thozhan, Property 11: Last-donation date validation', () => {
  // `now` is constrained well inside the representable Date range so that
  // applying any offset below keeps the resulting Date valid (and lets the
  // expected result be derived purely from the offset).
  const now = fc.date({
    min: new Date('1971-01-01T00:00:00.000Z'),
    max: new Date('2200-01-01T00:00:00.000Z'),
  });

  // A millisecond offset together with the category it represents and the
  // independently-derived expected validity. `date = now + offsetMs`, so a
  // negative offset is in the past and a positive offset is in the future.
  //
  // valid iff -COOLDOWN_MS <= offsetMs <= 0.
  type Sample = { readonly offsetMs: number; readonly expected: boolean };

  // Future dates (offset > 0): always invalid.
  const futureOffset: fc.Arbitrary<Sample> = fc
    .integer({ min: 1, max: 10 * COOLDOWN_MS })
    .map((offsetMs) => ({ offsetMs, expected: false }));

  // 0..56 days in the past (offset in [-COOLDOWN_MS, 0]): always valid.
  const validPastOffset: fc.Arbitrary<Sample> = fc
    .integer({ min: -COOLDOWN_MS, max: 0 })
    .map((offsetMs) => ({ offsetMs, expected: true }));

  // More than 56 days in the past (offset < -COOLDOWN_MS): always invalid.
  const tooFarPastOffset: fc.Arbitrary<Sample> = fc
    .integer({ min: -10 * COOLDOWN_MS, max: -COOLDOWN_MS - 1 })
    .map((offsetMs) => ({ offsetMs, expected: false }));

  // The exact boundaries: now (0 days, valid) and exactly 56 days past (valid),
  // plus the first invalid millisecond on each side.
  const boundaryOffset: fc.Arbitrary<Sample> = fc.constantFrom<Sample>(
    { offsetMs: 0, expected: true }, // exactly now — inclusive
    { offsetMs: -COOLDOWN_MS, expected: true }, // exactly 56 days past — inclusive
    { offsetMs: 1, expected: false }, // 1 ms into the future
    { offsetMs: -COOLDOWN_MS - 1, expected: false }, // 1 ms past 56 days
  );

  const sample: fc.Arbitrary<Sample> = fc.oneof(
    futureOffset,
    validPastOffset,
    tooFarPastOffset,
    boundaryOffset,
  );

  it('accepts a date iff it lies within [now - 56 days, now] inclusive', () => {
    fc.assert(
      fc.property(now, sample, (nowDate, { offsetMs, expected }) => {
        const date = new Date(nowDate.getTime() + offsetMs);
        expect(validateLastDonationDate(date, nowDate)).toBe(expected);
      }),
      { numRuns: 500 },
    );
  });
});
