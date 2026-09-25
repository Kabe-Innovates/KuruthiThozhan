import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { BLOOD_TYPES, type BloodType } from './types.js';
import { compatibleDonorTypes, isCompatible } from './compatibility.js';

/**
 * Property-based test for Property 46: ABO/Rh compatibility matrix.
 *
 * Feature: kuruthi-thozhan, Property 46: ABO/Rh compatibility matrix
 *
 * Validates: Requirements 10.1
 *
 * The oracle is an independent re-derivation of the donor→recipient rule from
 * first principles (it never calls the implementation): a donor is compatible
 * with a recipient iff
 *
 *   (donor ABO antigens ⊆ recipient ABO antigens) AND
 *   (donor.Rh = negative OR recipient.Rh = positive).
 *
 * Generators draw from the eight canonical blood types with
 * `fc.constantFrom`, and each property runs at least 100 cases.
 */
describe('Feature: kuruthi-thozhan, Property 46: ABO/Rh compatibility matrix', () => {
  /** ABO antigens carried by a blood type, re-derived from its label. */
  const aboAntigens = (type: BloodType): ReadonlySet<'A' | 'B'> => {
    const abo = type.slice(0, type.lastIndexOf('_'));
    switch (abo) {
      case 'O':
        return new Set();
      case 'A':
        return new Set(['A']);
      case 'B':
        return new Set(['B']);
      case 'AB':
        return new Set(['A', 'B']);
      default:
        throw new Error(`unexpected ABO group: ${abo}`);
    }
  };

  const isRhNegative = (type: BloodType): boolean => type.endsWith('_NEG');
  const isRhPositive = (type: BloodType): boolean => type.endsWith('_POS');

  /**
   * Independent oracle derived only from the first-principles rule:
   * donor antigens ⊆ recipient antigens AND (donor.Rh = NEG OR recipient.Rh = POS).
   */
  const oracleIsCompatible = (
    donor: BloodType,
    recipient: BloodType,
  ): boolean => {
    const donorAntigens = aboAntigens(donor);
    const recipientAntigens = aboAntigens(recipient);
    for (const antigen of donorAntigens) {
      if (!recipientAntigens.has(antigen)) {
        return false;
      }
    }
    return isRhNegative(donor) || isRhPositive(recipient);
  };

  const setsEqual = (
    a: ReadonlySet<BloodType>,
    b: ReadonlySet<BloodType>,
  ): boolean => {
    if (a.size !== b.size) {
      return false;
    }
    for (const value of a) {
      if (!b.has(value)) {
        return false;
      }
    }
    return true;
  };

  const bloodTypeArb = fc.constantFrom<BloodType>(...BLOOD_TYPES);

  it('isCompatible agrees with the antigen-subset + Rh oracle for every donor/recipient pair', () => {
    fc.assert(
      fc.property(bloodTypeArb, bloodTypeArb, (donor, recipient) => {
        expect(isCompatible(donor, recipient)).toBe(
          oracleIsCompatible(donor, recipient),
        );
      }),
      { numRuns: 100 },
    );
  });

  it('compatibleDonorTypes(r) equals exactly { d in BLOOD_TYPES : isCompatible(d, r) }', () => {
    fc.assert(
      fc.property(bloodTypeArb, (recipient) => {
        const expected = new Set<BloodType>(
          BLOOD_TYPES.filter((donor) => isCompatible(donor, recipient)),
        );
        expect(setsEqual(compatibleDonorTypes(recipient), expected)).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it('treats O- as a universal donor: O- is compatible with every recipient', () => {
    fc.assert(
      fc.property(bloodTypeArb, (recipient) => {
        expect(isCompatible('O_NEG', recipient)).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it('treats AB+ as a universal recipient: every donor is compatible with AB+', () => {
    fc.assert(
      fc.property(bloodTypeArb, (donor) => {
        expect(isCompatible(donor, 'AB_POS')).toBe(true);
        expect(compatibleDonorTypes('AB_POS').has(donor)).toBe(true);
      }),
      { numRuns: 100 },
    );
  });
});
