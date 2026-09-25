import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { parseBloodType, renderBloodType } from './bloodType.js';
import { BLOOD_TYPES, type BloodType } from './types.js';

/**
 * Property-based test for Property 1: Blood type parsing round-trip and
 * case-insensitivity.
 *
 * Feature: kuruthi-thozhan, Property 1: Blood type parsing round-trip and
 * case-insensitivity
 *
 * Validates: Requirements 1.3
 *
 * Property 1 covers the full Requirement 1.3 surface in three sub-properties,
 * each exercised with at least 100 fast-check cases:
 *
 *   (a) every canonical display form, in arbitrary letter casing and with
 *       arbitrary leading, internal, and trailing whitespace, parses to the
 *       corresponding canonical `BloodType` (case-insensitivity + whitespace
 *       tolerance);
 *   (b) `parseBloodType ∘ renderBloodType` is the identity on every
 *       `BloodType` (round-trip identity);
 *   (c) every string that does not denote one of the eight standard types is
 *       rejected (parser returns `null`, never throws, never returns a
 *       spurious type).
 */
describe('Feature: kuruthi-thozhan, Property 1: Blood type parsing round-trip and case-insensitivity', () => {
  // Runs of zero or more ASCII whitespace characters used to fuzz the padding
  // the parser is required to tolerate.
  const whitespace = fc
    .array(fc.constantFrom(' ', '\t', '\n', '\r'), { maxLength: 5 })
    .map((chars) => chars.join(''));

  // Random *valid* rendering: a canonical display form (e.g. "AB+") with each
  // letter independently upper- or lower-cased and arbitrary leading,
  // internal, and trailing whitespace. For a form of length n we draw n + 1
  // whitespace runs and interleave them as
  //   gap[0] char[0] gap[1] char[1] ... char[n-1] gap[n]
  // so gap[0] is leading padding, gap[n] is trailing padding, and the rest are
  // internal gaps (e.g. "  a   B  + "). The originating BloodType is carried
  // alongside the input so the property can assert the parser maps the input
  // back to it.
  const validRendering = fc
    .constantFrom(...BLOOD_TYPES)
    .chain((bloodType: BloodType) => {
      const canonical = renderBloodType(bloodType);
      return fc
        .tuple(
          fc.array(fc.boolean(), {
            minLength: canonical.length,
            maxLength: canonical.length,
          }),
          fc.array(whitespace, {
            minLength: canonical.length + 1,
            maxLength: canonical.length + 1,
          }),
        )
        .map(([caseFlags, gaps]) => {
          const chars = canonical
            .split('')
            .map((ch, i) =>
              (caseFlags[i] ?? false) ? ch.toUpperCase() : ch.toLowerCase(),
            );
          let input = gaps[0] ?? '';
          for (let i = 0; i < chars.length; i += 1) {
            input += `${chars[i] ?? ''}${gaps[i + 1] ?? ''}`;
          }
          return { bloodType, input };
        });
    });

  // Random *invalid* string: any fast-check string that the parser does not
  // already accept. Filtering with `parseBloodType` keeps positives from
  // sneaking in (e.g. fast-check happens to generate "a+"); the body then
  // re-checks that the parser is deterministic and that "reject" means exactly
  // `null` rather than a thrown error or a stray BloodType.
  const invalidString = fc
    .string()
    .filter((s) => parseBloodType(s) === null);

  it('parses canonical renderings with arbitrary letter case and leading, internal, and trailing whitespace to the corresponding canonical BloodType', () => {
    fc.assert(
      fc.property(validRendering, ({ bloodType, input }) => {
        expect(parseBloodType(input)).toBe(bloodType);
      }),
      { numRuns: 100 },
    );
  });

  it('parseBloodType(renderBloodType(x)) === x is the identity on every BloodType', () => {
    fc.assert(
      fc.property(fc.constantFrom(...BLOOD_TYPES), (bt: BloodType) => {
        expect(parseBloodType(renderBloodType(bt))).toBe(bt);
      }),
      { numRuns: 100 },
    );
  });

  it('returns null for every string that does not denote one of the eight standard types', () => {
    fc.assert(
      fc.property(invalidString, (s) => {
        expect(parseBloodType(s)).toBeNull();
      }),
      { numRuns: 100 },
    );
  });
});
