/**
 * Unit tests for hospital registration (task 10.1).
 *
 * Covers required-field completeness (Req 3.1) and registration-number format
 * validation at input time (Req 3.7). Property-based coverage of these rules
 * lives in the optional tasks 10.2 / 10.3.
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { Hospital, HospitalId } from '../domain/entities.js';

import {
  REGISTRATION_NUMBER_FORMAT_HINT,
  REGISTRATION_NUMBER_PATTERN,
  TOKEN_VALIDITY_DAYS,
  canBroadcast,
  issueToken,
  register,
  verify,
  type PendingVerification,
  type RegistrationDetails,
  type RegistrationField,
  type VerificationDecision,
} from './hospitalVerification.js';

/** A fully valid registration draft used as a baseline for edits. */
function validDetails(): RegistrationDetails {
  return {
    name: 'City General Hospital',
    registrationNumber: 'TN-123456',
    address: '12 Marina Road, Chennai',
    phone: '+914412345678',
    email: 'admin@citygeneral.example',
  };
}

/** Collect the offending field names from a failed registration result. */
function offendingFields(details: RegistrationDetails): RegistrationField[] {
  const result = register(details);
  expect(result.ok).toBe(false);
  if (result.ok) {
    throw new Error('expected registration to fail');
  }
  return result.error.errors.map((e) => e.field);
}

describe('register - success', () => {
  it('accepts a complete, well-formed draft and yields a PENDING record', () => {
    const result = register(validDetails());

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.verificationStatus).toBe('PENDING');
    expect(result.value.name).toBe('City General Hospital');
    expect(result.value.registrationNumber).toBe('TN-123456');
  });

  it('trims surrounding whitespace on all stored fields', () => {
    const result = register({
      name: '  City General  ',
      registrationNumber: '  TN-123456  ',
      address: '  12 Marina Road  ',
      phone: '  +914412345678  ',
      email: '  admin@citygeneral.example  ',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.name).toBe('City General');
    expect(result.value.registrationNumber).toBe('TN-123456');
    expect(result.value.address).toBe('12 Marina Road');
    expect(result.value.phone).toBe('+914412345678');
    expect(result.value.email).toBe('admin@citygeneral.example');
  });

  it('accepts boundary-length registry codes and digit runs', () => {
    expect(register({ ...validDetails(), registrationNumber: 'AB-1234' }).ok).toBe(
      true,
    );
    expect(
      register({ ...validDetails(), registrationNumber: 'ABCD-1234567890' }).ok,
    ).toBe(true);
  });
});

describe('register - required-field completeness (Req 3.1)', () => {
  const fields: RegistrationField[] = [
    'name',
    'registrationNumber',
    'address',
    'phone',
    'email',
  ];

  for (const field of fields) {
    it(`rejects an empty ${field}`, () => {
      const details = { ...validDetails(), [field]: '' };
      expect(offendingFields(details)).toContain(field);
    });

    it(`rejects a whitespace-only ${field}`, () => {
      const details = { ...validDetails(), [field]: '   ' };
      expect(offendingFields(details)).toContain(field);
    });
  }

  it('lists every offending field when several are missing', () => {
    const fieldsOut = offendingFields({
      name: '',
      registrationNumber: 'TN-123456',
      address: '',
      phone: '',
      email: 'admin@citygeneral.example',
    });
    expect(fieldsOut).toEqual(
      expect.arrayContaining(['name', 'address', 'phone']),
    );
    expect(fieldsOut).not.toContain('email');
    expect(fieldsOut).not.toContain('registrationNumber');
  });

  it('does not emit a format error for a missing registration number', () => {
    const result = register({ ...validDetails(), registrationNumber: '' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const regErrors = result.error.errors.filter(
      (e) => e.field === 'registrationNumber',
    );
    // Exactly one error (the required-field one), not also a format error.
    expect(regErrors).toHaveLength(1);
    expect(regErrors[0]?.message).not.toBe(REGISTRATION_NUMBER_FORMAT_HINT);
  });
});

describe('register - registration-number format (Req 3.7)', () => {
  const invalid = [
    '123456', // no registry code
    'TN123456', // missing hyphen
    'TN-12', // too few digits
    'TOOLONG-123456', // registry code too long
    'tn-123456', // lower-case code
    'TN-123456 extra', // trailing content
    'TN-123abc', // non-digits in number
  ];

  for (const registrationNumber of invalid) {
    it(`rejects malformed number "${registrationNumber}" with a format hint`, () => {
      const result = register({ ...validDetails(), registrationNumber });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      const regError = result.error.errors.find(
        (e) => e.field === 'registrationNumber',
      );
      expect(regError?.message).toBe(REGISTRATION_NUMBER_FORMAT_HINT);
    });
  }

  it('accepts a well-formed number that is otherwise surrounded by spaces', () => {
    const result = register({
      ...validDetails(),
      registrationNumber: '  REG-12345  ',
    });
    expect(result.ok).toBe(true);
  });
});

/** A pending-verification record derived from a valid registration draft. */
function validPending(): PendingVerification {
  const result = register(validDetails());
  expect(result.ok).toBe(true);
  if (!result.ok) {
    throw new Error('expected registration to succeed');
  }
  return result.value;
}

const TEST_ID = 'hospital-1' as HospitalId;

/** A baseline VERIFIED, non-suspended hospital with no token. */
function verifiedHospital(): Hospital {
  const outcome = verify(validPending(), TEST_ID, () => ({ approved: true }));
  expect(outcome.status).toBe('VERIFIED');
  if (outcome.status !== 'VERIFIED') {
    throw new Error('expected verification to succeed');
  }
  return outcome.hospital;
}

describe('verify (Req 3.3)', () => {
  it('promotes a pending hospital to VERIFIED when the decider approves', () => {
    const outcome = verify(validPending(), TEST_ID, () => ({ approved: true }));

    expect(outcome.status).toBe('VERIFIED');
    if (outcome.status !== 'VERIFIED') return;
    expect(outcome.hospital.id).toBe(TEST_ID);
    expect(outcome.hospital.verificationStatus).toBe('VERIFIED');
    expect(outcome.hospital.suspended).toBe(false);
    expect(outcome.hospital.token).toBeUndefined();
    expect(outcome.hospital.tokenExpiry).toBeUndefined();
    expect(outcome.hospital.registrationNumber).toBe('TN-123456');
  });

  it('rejects with the supplied reason when the decider declines', () => {
    const decision: VerificationDecision = {
      approved: false,
      reason: 'Registration number not found in registry.',
    };
    const outcome = verify(validPending(), TEST_ID, () => decision);

    expect(outcome.status).toBe('REJECTED');
    if (outcome.status !== 'REJECTED') return;
    expect(outcome.reason).toBe('Registration number not found in registry.');
  });

  it('supplies a default reason when a rejection omits one', () => {
    const outcome = verify(validPending(), TEST_ID, () => ({ approved: false }));

    expect(outcome.status).toBe('REJECTED');
    if (outcome.status !== 'REJECTED') return;
    expect(outcome.reason.length).toBeGreaterThan(0);
  });

  it('passes the pending record to the decider for inspection', () => {
    let seen: PendingVerification | undefined;
    verify(validPending(), TEST_ID, (pending) => {
      seen = pending;
      return { approved: true };
    });
    expect(seen?.registrationNumber).toBe('TN-123456');
  });
});

describe('issueToken (Req 3.5, Property 16)', () => {
  it('sets tokenExpiry to exactly issuedAt + 365 days', () => {
    const issuedAt = new Date('2024-01-01T00:00:00.000Z');
    const updated = issueToken(verifiedHospital(), issuedAt);

    expect(updated.tokenExpiry).toBeDefined();
    const expectedMs =
      issuedAt.getTime() + TOKEN_VALIDITY_DAYS * 24 * 60 * 60 * 1000;
    expect(updated.tokenExpiry?.getTime()).toBe(expectedMs);
  });

  it('issues a non-empty token value and does not mutate the input', () => {
    const hospital = verifiedHospital();
    const updated = issueToken(hospital, new Date('2024-06-15T12:00:00.000Z'));

    expect(updated.token).toBeDefined();
    expect((updated.token as string).length).toBeGreaterThan(0);
    // The original hospital is untouched.
    expect(hospital.token).toBeUndefined();
    expect(hospital.tokenExpiry).toBeUndefined();
  });

  it('generates a distinct token value on each issuance', () => {
    const issuedAt = new Date('2024-01-01T00:00:00.000Z');
    const a = issueToken(verifiedHospital(), issuedAt);
    const b = issueToken(verifiedHospital(), issuedAt);
    expect(a.token).not.toBe(b.token);
  });
});

describe('canBroadcast (Req 3.2, 9.7, Property 15)', () => {
  it('allows a VERIFIED, non-suspended hospital to broadcast', () => {
    expect(canBroadcast(verifiedHospital())).toBe(true);
  });

  it('rejects a hospital that is not VERIFIED', () => {
    const pendingHospital: Hospital = {
      ...verifiedHospital(),
      verificationStatus: 'PENDING',
    };
    expect(canBroadcast(pendingHospital)).toBe(false);

    const rejectedHospital: Hospital = {
      ...verifiedHospital(),
      verificationStatus: 'REJECTED',
    };
    expect(canBroadcast(rejectedHospital)).toBe(false);
  });

  it('rejects a suspended hospital even when VERIFIED', () => {
    const suspended: Hospital = { ...verifiedHospital(), suspended: true };
    expect(canBroadcast(suspended)).toBe(false);
  });

  it('rejects a VERIFIED hospital whose token has expired at the reference time', () => {
    const issuedAt = new Date('2024-01-01T00:00:00.000Z');
    const withToken = issueToken(verifiedHospital(), issuedAt);
    const afterExpiry = new Date(
      issuedAt.getTime() + (TOKEN_VALIDITY_DAYS + 1) * 24 * 60 * 60 * 1000,
    );
    expect(canBroadcast(withToken, afterExpiry)).toBe(false);
  });

  it('allows a VERIFIED hospital with a still-valid token at the reference time', () => {
    const issuedAt = new Date('2024-01-01T00:00:00.000Z');
    const withToken = issueToken(verifiedHospital(), issuedAt);
    const beforeExpiry = new Date(
      issuedAt.getTime() + (TOKEN_VALIDITY_DAYS - 1) * 24 * 60 * 60 * 1000,
    );
    expect(canBroadcast(withToken, beforeExpiry)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Property-based tests
// ---------------------------------------------------------------------------
//
// Property 14 (required-field completeness, task 10.2) lives in the dedicated
// co-located file `hospitalVerification.fields.pbt.test.ts`.

/**
 * Property 18 (design.md): for any candidate registration number, `register`
 * accepts the submission at input time iff (after trimming) the candidate
 * matches `REGISTRATION_NUMBER_PATTERN` — assuming all other fields are
 * present and valid (Req 3.7).
 *
 * The test fixes a baseline valid draft (name, address, phone, email all
 * filled) and varies only the registration-number field, drawing from three
 * disjoint generators that together cover the input space:
 *
 *   (a) `wellFormedRegNumber`         - random uppercase 2-4 letter registry
 *                                       code, hyphen, random 4-10 digit body
 *                                       (every value matches the pattern);
 *   (b) `malformedRegNumber`          - arbitrary fast-check strings filtered
 *                                       so the trimmed value does NOT match
 *                                       (every value violates the pattern);
 *   (c) `whitespacePaddedWellFormed`  - case (a) surrounded by ASCII
 *                                       whitespace, exercising trimming
 *                                       tolerance (every value matches after
 *                                       trimming).
 *
 * For every generated candidate, the property asserts the equivalence
 * `register(...).ok === REGISTRATION_NUMBER_PATTERN.test(trimmed)`, so both
 * directions of the iff are checked on each run. Trimming tolerance is
 * additionally checked as its own sub-property to make the surface explicit.
 * Each sub-property runs with at least 100 fast-check cases.
 */
describe('Feature: kuruthi-thozhan, Property 18: Registration-number format validation', () => {
  // Baseline draft: every field except registrationNumber is fixed to a known
  // good value, so any rejection from `register` must be attributable to the
  // registration-number field alone.
  const baselineDraft = (registrationNumber: string): RegistrationDetails => ({
    name: 'City General Hospital',
    registrationNumber,
    address: '12 Marina Road, Chennai',
    phone: '+914412345678',
    email: 'admin@citygeneral.example',
  });

  // 2-4 uppercase letters, hyphen, 4-10 digits — by construction every value
  // matches REGISTRATION_NUMBER_PATTERN exactly (no surrounding padding).
  const wellFormedRegNumber = fc
    .tuple(
      fc.array(
        fc.constantFrom(
          'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M',
          'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z',
        ),
        { minLength: 2, maxLength: 4 },
      ),
      fc.array(
        fc.constantFrom('0', '1', '2', '3', '4', '5', '6', '7', '8', '9'),
        { minLength: 4, maxLength: 10 },
      ),
    )
    .map(([letters, digits]) => `${letters.join('')}-${digits.join('')}`);

  // Arbitrary fast-check strings, filtered so the *trimmed* value does not
  // match the pattern. Filtering on the trimmed form prevents an
  // accidentally-padded well-formed candidate from being mis-classified as
  // malformed for the purposes of this generator.
  const malformedRegNumber = fc
    .string({ minLength: 0, maxLength: 30 })
    .filter((s) => !REGISTRATION_NUMBER_PATTERN.test(s.trim()));

  // Runs of ASCII whitespace of length 1-5 used to fuzz the surrounding
  // padding the trimming step is required to tolerate.
  const whitespaceRun = fc
    .array(fc.constantFrom(' ', '\t', '\n', '\r'), {
      minLength: 1,
      maxLength: 5,
    })
    .map((chars) => chars.join(''));

  // Well-formed registration number with non-empty whitespace on both sides.
  // After trimming these values match the pattern, so `register` must accept
  // them (Req 3.7 trimming tolerance).
  const whitespacePaddedWellFormed = fc
    .tuple(whitespaceRun, wellFormedRegNumber, whitespaceRun)
    .map(([before, num, after]) => `${before}${num}${after}`);

  it('accepts well-formed registration numbers', () => {
    fc.assert(
      fc.property(wellFormedRegNumber, (registrationNumber) => {
        const result = register(baselineDraft(registrationNumber));
        expect(result.ok).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it('rejects malformed registration numbers with a format error', () => {
    fc.assert(
      fc.property(malformedRegNumber, (registrationNumber) => {
        const result = register(baselineDraft(registrationNumber));
        expect(result.ok).toBe(false);
        if (result.ok) return;
        // The only field that varies is registrationNumber, so any error must
        // be attributable to it (either as a missing-required-field error when
        // the value is empty/whitespace, or as a format error otherwise).
        const offenders = result.error.errors.map((e) => e.field);
        expect(offenders).toContain('registrationNumber');
      }),
      { numRuns: 100 },
    );
  });

  it('register(...).ok === REGISTRATION_NUMBER_PATTERN.test(trimmed) for any candidate', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          wellFormedRegNumber,
          malformedRegNumber,
          whitespacePaddedWellFormed,
        ),
        (registrationNumber) => {
          const result = register(baselineDraft(registrationNumber));
          const matchesPattern = REGISTRATION_NUMBER_PATTERN.test(
            registrationNumber.trim(),
          );
          expect(result.ok).toBe(matchesPattern);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('accepts well-formed registration numbers surrounded by whitespace (trimming tolerance)', () => {
    fc.assert(
      fc.property(whitespacePaddedWellFormed, (registrationNumber) => {
        const result = register(baselineDraft(registrationNumber));
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        // The stored value has the surrounding whitespace stripped.
        expect(result.value.registrationNumber).toBe(registrationNumber.trim());
      }),
      { numRuns: 100 },
    );
  });
});
