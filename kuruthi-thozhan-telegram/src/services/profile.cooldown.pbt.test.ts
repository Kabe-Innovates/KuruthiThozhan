/**
 * Property-based test for Property 10: Cooldown end-date arithmetic
 * (task 7.2, validates Requirements 2.3).
 *
 * Subject under test: {@link computeCooldownEnd} in `profile.ts`, together with
 * the exported {@link COOLDOWN_DAYS} constant (56).
 *
 * Statement (design.md, Property 10): for any valid last-donation `Date`,
 * `computeCooldownEnd(date)` is exactly `date + 56 days`, where one day is
 * `24 * 60 * 60 * 1000` ms. Because the implementation works in absolute UTC
 * milliseconds, the result is the same instant 56 days later — so the
 * time-of-day (hours/minutes/seconds/milliseconds) component is preserved
 * exactly. The function is pure and must never mutate its input.
 *
 * `fc.date` generates the last-donation instants. The range is bounded to
 * 1970-01-01 .. 2100-01-01 UTC so every generated timestamp (and the +56-day
 * result) stays comfortably within what a JS `Date` can represent, avoiding
 * overflow to an Invalid Date while still spanning leap years and arbitrary
 * times of day. Each property runs with at least 100 cases.
 */

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { COOLDOWN_DAYS, computeCooldownEnd } from './profile.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const COOLDOWN_MS = COOLDOWN_DAYS * MS_PER_DAY;

/**
 * A broad but bounded range of valid last-donation Dates. The upper bound is
 * chosen so that even `max + 56 days` is far from the Date overflow limit, and
 * `noInvalidDate` guarantees only representable instants are produced.
 */
const lastDonationDate = fc.date({
  min: new Date('1970-01-01T00:00:00.000Z'),
  max: new Date('2100-01-01T00:00:00.000Z'),
  noInvalidDate: true,
});

describe('Feature: kuruthi-thozhan, Property 10: Cooldown end-date arithmetic', () => {
  it('computeCooldownEnd(date) is exactly date + 56 days in milliseconds', () => {
    fc.assert(
      fc.property(lastDonationDate, (date) => {
        const end = computeCooldownEnd(date);
        expect(end.getTime() - date.getTime()).toBe(COOLDOWN_MS);
      }),
      { numRuns: 100 },
    );
  });

  it('preserves the time-of-day component (same instant, 56 days later)', () => {
    fc.assert(
      fc.property(lastDonationDate, (date) => {
        const end = computeCooldownEnd(date);
        // Same instant shifted by whole days => identical UTC time-of-day.
        expect(end.getTime()).toBe(date.getTime() + COOLDOWN_MS);
        expect(end.getUTCHours()).toBe(date.getUTCHours());
        expect(end.getUTCMinutes()).toBe(date.getUTCMinutes());
        expect(end.getUTCSeconds()).toBe(date.getUTCSeconds());
        expect(end.getUTCMilliseconds()).toBe(date.getUTCMilliseconds());
      }),
      { numRuns: 100 },
    );
  });

  it('does not mutate the input date', () => {
    fc.assert(
      fc.property(lastDonationDate, (date) => {
        const before = date.getTime();
        const end = computeCooldownEnd(date);
        // Input unchanged, and the result is a distinct Date instance.
        expect(date.getTime()).toBe(before);
        expect(end).not.toBe(date);
      }),
      { numRuns: 100 },
    );
  });
});
