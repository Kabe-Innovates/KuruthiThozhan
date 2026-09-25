import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

/**
 * Smoke test for the project toolchain. Confirms that Vitest runs and that
 * fast-check is wired up for property-based testing. This file is a placeholder
 * established by Task 1.1 and can be removed once real domain tests exist.
 */
describe('toolchain setup', () => {
  it('runs Vitest', () => {
    expect(1 + 1).toBe(2);
  });

  it('runs fast-check property tests', () => {
    fc.assert(
      fc.property(fc.integer(), fc.integer(), (a, b) => {
        return a + b === b + a;
      }),
    );
  });
});
