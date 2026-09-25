/**
 * Property-based test for hospital registration required-field completeness
 * (task 10.2).
 *
 * Feature: kuruthi-thozhan, Property 14: Hospital required-fields completeness.
 * Validates: Requirements 3.1.
 *
 * Property 14 (design.md): *For any* hospital registration draft, registration
 * is accepted only if name, registration number, address, phone, and email are
 * all present.
 *
 * This file isolates the *completeness* dimension of `register`. Each of the
 * five fields is independently generated as either present (a value that is
 * non-empty after trimming) or absent (empty / whitespace-only). When the
 * registration number is present it is given a value that matches
 * {@link REGISTRATION_NUMBER_PATTERN} so the format check (Property 18, task
 * 10.3) cannot leak into this completeness oracle.
 *
 * The oracle: `register(draft).ok === true` iff every one of the five fields is
 * present; and when it is rejected, `error.errors` lists *exactly* the set of
 * absent fields (every missing field is reported, and no present field is).
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  REGISTRATION_NUMBER_PATTERN,
  register,
  type RegistrationDetails,
  type RegistrationField,
} from './hospitalVerification.js';

/**
 * The five fields whose completeness `register` enforces (Req 3.1), in the
 * order they are declared in `hospitalVerification.ts`.
 */
const REQUIRED_FIELDS: readonly RegistrationField[] = [
  'name',
  'registrationNumber',
  'address',
  'phone',
  'email',
];

/**
 * Whether a field is supplied with a present value or left absent. Both an
 * empty string and a whitespace-only string count as absent for completeness.
 */
type Presence = 'present' | 'empty' | 'whitespace';

/** A baseline registration number that matches the registry pattern. */
const VALID_REGISTRATION_NUMBER = 'TN-123456';

/**
 * Arbitrary for one field's value given its presence choice.
 *
 * - `empty`      → the empty string.
 * - `whitespace` → a non-empty run of ASCII whitespace (trims to empty).
 * - `present`    → for `registrationNumber`, a fixed valid-format value so the
 *                  format check is isolated from completeness; for the other
 *                  fields, any string whose trimmed form is non-empty.
 */
function fieldValueArb(
  field: RegistrationField,
  presence: Presence,
): fc.Arbitrary<string> {
  if (presence === 'empty') {
    return fc.constant('');
  }
  if (presence === 'whitespace') {
    return fc
      .array(fc.constantFrom(' ', '\t', '\n', '\r'), {
        minLength: 1,
        maxLength: 5,
      })
      .map((chars) => chars.join(''));
  }
  // presence === 'present'
  if (field === 'registrationNumber') {
    return fc.constant(VALID_REGISTRATION_NUMBER);
  }
  return fc
    .string({ minLength: 1, maxLength: 40 })
    .filter((s) => s.trim().length > 0);
}

/** Build a full registration draft from a per-field presence map. */
function draftArb(
  presences: Record<RegistrationField, Presence>,
): fc.Arbitrary<RegistrationDetails> {
  return fc.record({
    name: fieldValueArb('name', presences.name),
    registrationNumber: fieldValueArb(
      'registrationNumber',
      presences.registrationNumber,
    ),
    address: fieldValueArb('address', presences.address),
    phone: fieldValueArb('phone', presences.phone),
    email: fieldValueArb('email', presences.email),
  });
}

/** Arbitrary over the per-field presence map for all five fields. */
const presencesArb: fc.Arbitrary<Record<RegistrationField, Presence>> =
  fc.record({
    name: fc.constantFrom<Presence>('present', 'empty', 'whitespace'),
    registrationNumber: fc.constantFrom<Presence>(
      'present',
      'empty',
      'whitespace',
    ),
    address: fc.constantFrom<Presence>('present', 'empty', 'whitespace'),
    phone: fc.constantFrom<Presence>('present', 'empty', 'whitespace'),
    email: fc.constantFrom<Presence>('present', 'empty', 'whitespace'),
  });

describe('Feature: kuruthi-thozhan, Property 14: Hospital required-fields completeness', () => {
  it('register succeeds iff all five fields are present; otherwise reports exactly the missing fields', () => {
    fc.assert(
      fc.property(
        presencesArb.chain((presences) =>
          draftArb(presences).map((draft) => ({ presences, draft })),
        ),
        ({ presences, draft }) => {
          const result = register(draft);

          // Oracle: a field is missing iff its presence is not 'present'. The
          // present registrationNumber is format-valid by construction, so a
          // format error can never be confused with a completeness failure.
          const missing = REQUIRED_FIELDS.filter(
            (f) => presences[f] !== 'present',
          );

          if (missing.length === 0) {
            // All five present → accepted.
            expect(result.ok).toBe(true);
          } else {
            // At least one absent → rejected, and the error must list exactly
            // the set of missing fields (every absent field, no present one).
            // Because a present registrationNumber is format-valid here, the
            // only errors `register` can emit are missing-required-field
            // errors, so the reported set must equal the missing set exactly.
            expect(result.ok).toBe(false);
            if (result.ok) return;

            const reported = new Set(result.error.errors.map((e) => e.field));

            // Every missing field is reported.
            for (const f of missing) {
              expect(reported.has(f)).toBe(true);
            }
            // No present field is reported (no spurious errors).
            for (const f of REQUIRED_FIELDS) {
              if (presences[f] === 'present') {
                expect(reported.has(f)).toBe(false);
              }
            }
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('a present registration number used for completeness is itself format-valid (oracle sanity)', () => {
    expect(REGISTRATION_NUMBER_PATTERN.test(VALID_REGISTRATION_NUMBER)).toBe(
      true,
    );
  });
});
