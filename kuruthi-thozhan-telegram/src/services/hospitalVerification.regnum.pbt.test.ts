/**
 * Property-based test for hospital registration-number format validation
 * (task 10.3).
 *
 * Property 18: Registration-number format validation (Req 3.7).
 *
 * With all other required fields present and valid, a candidate
 * registration number is accepted by {@link register} iff — after trimming —
 * it matches the expected registry pattern
 * {@link REGISTRATION_NUMBER_PATTERN} (`/^[A-Z]{2,4}-\d{4,10}$/`): a 2-4 letter
 * uppercase registry code, a hyphen, then 4-10 digits.
 *
 * The expected outcome is derived independently on each run by testing the
 * trimmed candidate against the pattern, and `register(...).ok` is asserted to
 * agree. The generators cover both directions of the iff:
 *   - well-formed numbers built from char classes (always match), optionally
 *     surrounded by whitespace to exercise trimming tolerance;
 *   - arbitrary fast-check strings whose expected result is computed from the
 *     pattern, covering malformed cases (wrong case, missing hyphen, too
 *     few/many digits/letters, extra characters, etc.).
 */

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import {
  REGISTRATION_NUMBER_PATTERN,
  register,
  type RegistrationDetails,
} from './hospitalVerification.js';

/**
 * A baseline draft whose four non-registration fields are fixed to known-good
 * values, so any acceptance/rejection by {@link register} is attributable to
 * the registration-number field alone.
 */
function baselineDraft(registrationNumber: string): RegistrationDetails {
  return {
    name: 'City General Hospital',
    registrationNumber,
    address: '12 Marina Road, Chennai',
    phone: '+914412345678',
    email: 'admin@citygeneral.example',
  };
}

describe('Feature: kuruthi-thozhan, Property 18: Registration-number format validation', () => {
  // 2-4 uppercase letters, a hyphen, then 4-10 digits. Built from char classes
  // so every generated value matches REGISTRATION_NUMBER_PATTERN by construction.
  const uppercaseLetter = fc.constantFrom(
    ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''),
  );
  const digit = fc.constantFrom(...'0123456789'.split(''));

  const wellFormed: fc.Arbitrary<string> = fc
    .tuple(
      fc.array(uppercaseLetter, { minLength: 2, maxLength: 4 }),
      fc.array(digit, { minLength: 4, maxLength: 10 }),
    )
    .map(([letters, digits]) => `${letters.join('')}-${digits.join('')}`);

  // A run of ASCII whitespace used to pad well-formed values; trimming must
  // tolerate it.
  const whitespaceRun: fc.Arbitrary<string> = fc
    .array(fc.constantFrom(' ', '\t', '\n', '\r'), { minLength: 1, maxLength: 4 })
    .map((chars) => chars.join(''));

  // Well-formed number surrounded by whitespace on both sides (matches after
  // trimming).
  const whitespacePaddedWellFormed: fc.Arbitrary<string> = fc
    .tuple(whitespaceRun, wellFormed, whitespaceRun)
    .map(([before, num, after]) => `${before}${num}${after}`);

  // Arbitrary candidate strings. These are mostly malformed but a few may, by
  // chance, be well-formed; the oracle below derives the expected result from
  // the pattern rather than assuming malformed, so either way is handled.
  const arbitraryCandidate: fc.Arbitrary<string> = fc.string({
    minLength: 0,
    maxLength: 30,
  });

  it('accepts a candidate iff (after trimming) it matches REGISTRATION_NUMBER_PATTERN', () => {
    fc.assert(
      fc.property(
        fc.oneof(wellFormed, whitespacePaddedWellFormed, arbitraryCandidate),
        (registrationNumber) => {
          const result = register(baselineDraft(registrationNumber));

          // Independently-derived expectation: the candidate is acceptable iff
          // its trimmed form matches the registry pattern.
          const expected = REGISTRATION_NUMBER_PATTERN.test(
            registrationNumber.trim(),
          );

          expect(result.ok).toBe(expected);

          if (expected) {
            // On success the stored value is the trimmed candidate.
            if (result.ok) {
              expect(result.value.registrationNumber).toBe(
                registrationNumber.trim(),
              );
            }
          } else {
            // On rejection the offending field set must include the
            // registration number (a format error, or a missing-field error
            // when the value is empty/whitespace).
            if (!result.ok) {
              const offenders = result.error.errors.map((e) => e.field);
              expect(offenders).toContain('registrationNumber');
            }
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it('accepts every well-formed registration number', () => {
    fc.assert(
      fc.property(wellFormed, (registrationNumber) => {
        expect(register(baselineDraft(registrationNumber)).ok).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it('rejects malformed registration numbers with a registration-number error', () => {
    // Arbitrary strings filtered to the malformed subset (trimmed value does
    // not match the pattern).
    const malformed = arbitraryCandidate.filter(
      (s) => !REGISTRATION_NUMBER_PATTERN.test(s.trim()),
    );

    fc.assert(
      fc.property(malformed, (registrationNumber) => {
        const result = register(baselineDraft(registrationNumber));
        expect(result.ok).toBe(false);
        if (result.ok) return;
        const offenders = result.error.errors.map((e) => e.field);
        expect(offenders).toContain('registrationNumber');
      }),
      { numRuns: 100 },
    );
  });
});
