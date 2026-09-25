import { describe, expect, it } from 'vitest';
import { BLOOD_TYPES, type BloodType } from './types.js';
import { compatibleDonorTypes, isCompatible } from './compatibility.js';

/**
 * Unit tests for the ABO/Rh red-blood-cell compatibility matrix (Req 10.1).
 *
 * The canonical donor→recipient matrix from the design document is encoded
 * here as the source of truth so that {@link isCompatible} and
 * {@link compatibleDonorTypes} are checked against every one of the 64 cells.
 */

// Recipients each donor (row) can donate red cells to, per the design matrix.
const DONATES_TO: Record<BloodType, BloodType[]> = {
  O_NEG: [
    'O_NEG',
    'O_POS',
    'A_NEG',
    'A_POS',
    'B_NEG',
    'B_POS',
    'AB_NEG',
    'AB_POS',
  ],
  O_POS: ['O_POS', 'A_POS', 'B_POS', 'AB_POS'],
  A_NEG: ['A_NEG', 'A_POS', 'AB_NEG', 'AB_POS'],
  A_POS: ['A_POS', 'AB_POS'],
  B_NEG: ['B_NEG', 'B_POS', 'AB_NEG', 'AB_POS'],
  B_POS: ['B_POS', 'AB_POS'],
  AB_NEG: ['AB_NEG', 'AB_POS'],
  AB_POS: ['AB_POS'],
};

describe('isCompatible', () => {
  it('matches every cell of the canonical donor→recipient matrix', () => {
    for (const donor of BLOOD_TYPES) {
      for (const recipient of BLOOD_TYPES) {
        const expected = DONATES_TO[donor].includes(recipient);
        expect(
          isCompatible(donor, recipient),
          `${donor} → ${recipient} should be ${expected}`,
        ).toBe(expected);
      }
    }
  });

  it('treats O- as the universal donor', () => {
    for (const recipient of BLOOD_TYPES) {
      expect(isCompatible('O_NEG', recipient)).toBe(true);
    }
  });

  it('treats AB+ as the universal recipient', () => {
    for (const donor of BLOOD_TYPES) {
      expect(isCompatible(donor, 'AB_POS')).toBe(true);
    }
  });

  it('allows A- to donate to A+, A-, AB+, AB-', () => {
    expect(isCompatible('A_NEG', 'A_POS')).toBe(true);
    expect(isCompatible('A_NEG', 'A_NEG')).toBe(true);
    expect(isCompatible('A_NEG', 'AB_POS')).toBe(true);
    expect(isCompatible('A_NEG', 'AB_NEG')).toBe(true);
  });

  it('forbids Rh+ donors from donating to Rh- recipients', () => {
    expect(isCompatible('O_POS', 'O_NEG')).toBe(false);
    expect(isCompatible('A_POS', 'A_NEG')).toBe(false);
  });

  it('forbids ABO-incompatible donations regardless of Rh', () => {
    expect(isCompatible('A_NEG', 'B_POS')).toBe(false);
    expect(isCompatible('AB_NEG', 'O_POS')).toBe(false);
    expect(isCompatible('B_NEG', 'A_POS')).toBe(false);
  });
});

describe('compatibleDonorTypes', () => {
  it('returns exactly the donors that can donate to each recipient', () => {
    for (const recipient of BLOOD_TYPES) {
      const expected = BLOOD_TYPES.filter((donor) =>
        DONATES_TO[donor].includes(recipient),
      );
      expect(compatibleDonorTypes(recipient)).toEqual(new Set(expected));
    }
  });

  it('returns only O- for an O- recipient', () => {
    expect(compatibleDonorTypes('O_NEG')).toEqual(new Set(['O_NEG']));
  });

  it('returns all eight types for an AB+ recipient', () => {
    expect(compatibleDonorTypes('AB_POS')).toEqual(new Set(BLOOD_TYPES));
  });
});
