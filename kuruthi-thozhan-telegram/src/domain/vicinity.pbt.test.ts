import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  DEFAULT_RADIUS_KM,
  MAX_RADIUS_KM,
  RADIUS_STEP_KM,
  nextRadius,
} from './vicinity.js';

/**
 * Feature: kuruthi-thozhan, Property 23: Radius expansion sequence
 *
 * `nextRadius` advances the search radius by exactly {@link RADIUS_STEP_KM} (5 km)
 * on each step until it reaches the {@link MAX_RADIUS_KM} (50 km) ceiling, after
 * which it returns `null`. Starting from the {@link DEFAULT_RADIUS_KM} of 10 km
 * the full expansion sequence is 15, 20, 25, 30, 35, 40, 45, 50, then `null`.
 *
 * Generators below intentionally mix arbitrary integers, multiples of the step,
 * and out-of-range values to exercise the in-range, boundary, and ceiling cases.
 *
 * Validates: Requirements 4.7
 */
describe('Feature: kuruthi-thozhan, Property 23: Radius expansion sequence', () => {
  it('increments by exactly RADIUS_STEP_KM whenever another full step fits under MAX_RADIUS_KM', () => {
    // current < MAX and current + STEP <= MAX  ==>  nextRadius(current) === current + STEP
    const inRangeRadius = fc.oneof(
      // arbitrary in-range integers
      fc.integer({ min: 0, max: MAX_RADIUS_KM - RADIUS_STEP_KM }),
      // multiples of the step (the realistic operating values)
      fc
        .nat({ max: (MAX_RADIUS_KM - RADIUS_STEP_KM) / RADIUS_STEP_KM })
        .map((k) => k * RADIUS_STEP_KM),
    );

    fc.assert(
      fc.property(inRangeRadius, (current) => {
        expect(nextRadius(current)).toBe(current + RADIUS_STEP_KM);
      }),
      { numRuns: 200 },
    );
  });

  it('returns null below the ceiling when a full step would exceed MAX_RADIUS_KM', () => {
    // current < MAX and current + STEP > MAX  ==>  nextRadius(current) === null
    fc.assert(
      fc.property(
        fc.integer({
          min: MAX_RADIUS_KM - RADIUS_STEP_KM + 1,
          max: MAX_RADIUS_KM - 1,
        }),
        (current) => {
          expect(nextRadius(current)).toBeNull();
        },
      ),
      { numRuns: 100 },
    );
  });

  it('returns null once the current radius has reached or exceeded MAX_RADIUS_KM', () => {
    // current >= MAX  ==>  nextRadius(current) === null  (includes far out-of-range values)
    fc.assert(
      fc.property(
        fc.integer({ min: MAX_RADIUS_KM, max: MAX_RADIUS_KM * 1000 }),
        (current) => {
          expect(nextRadius(current)).toBeNull();
        },
      ),
      { numRuns: 200 },
    );
  });

  it('iterating from the 10 km default yields [15,20,25,30,35,40,45,50] then null', () => {
    fc.assert(
      fc.property(fc.constant(DEFAULT_RADIUS_KM), (start) => {
        const sequence: number[] = [];
        let current: number | null = start;
        while ((current = nextRadius(current)) !== null) {
          sequence.push(current);
        }
        expect(sequence).toEqual([15, 20, 25, 30, 35, 40, 45, 50]);
        // The terminal value is the ceiling, and one further step yields null.
        expect(sequence[sequence.length - 1]).toBe(MAX_RADIUS_KM);
        expect(nextRadius(MAX_RADIUS_KM)).toBeNull();
      }),
      { numRuns: 100 },
    );
  });
});
