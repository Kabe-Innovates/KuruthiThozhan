import { describe, expect, it } from 'vitest';

import { parseBloodType, renderBloodType } from './bloodType.js';
import { BLOOD_TYPES, type BloodType } from './types.js';

describe('parseBloodType', () => {
  it('parses canonical display forms', () => {
    expect(parseBloodType('A+')).toBe('A_POS');
    expect(parseBloodType('A-')).toBe('A_NEG');
    expect(parseBloodType('B+')).toBe('B_POS');
    expect(parseBloodType('B-')).toBe('B_NEG');
    expect(parseBloodType('AB+')).toBe('AB_POS');
    expect(parseBloodType('AB-')).toBe('AB_NEG');
    expect(parseBloodType('O+')).toBe('O_POS');
    expect(parseBloodType('O-')).toBe('O_NEG');
  });

  it('is case-insensitive', () => {
    expect(parseBloodType('a+')).toBe('A_POS');
    expect(parseBloodType('ab-')).toBe('AB_NEG');
    expect(parseBloodType('o+')).toBe('O_POS');
  });

  it('tolerates surrounding and internal whitespace', () => {
    expect(parseBloodType('  a+ ')).toBe('A_POS');
    expect(parseBloodType('O -')).toBe('O_NEG');
    expect(parseBloodType('\tAB +\n')).toBe('AB_POS');
  });

  it('accepts word and canonical Rh notations', () => {
    expect(parseBloodType('ab POS')).toBe('AB_POS');
    expect(parseBloodType('O negative')).toBe('O_NEG');
    expect(parseBloodType('A positive')).toBe('A_POS');
    expect(parseBloodType('B_NEG')).toBe('B_NEG');
    expect(parseBloodType('AB_POS')).toBe('AB_POS');
  });

  it('rejects strings that do not denote a standard type', () => {
    expect(parseBloodType('')).toBeNull();
    expect(parseBloodType('   ')).toBeNull();
    expect(parseBloodType('C+')).toBeNull();
    expect(parseBloodType('A')).toBeNull();
    expect(parseBloodType('+')).toBeNull();
    expect(parseBloodType('AB')).toBeNull();
    expect(parseBloodType('O++')).toBeNull();
    expect(parseBloodType('positive')).toBeNull();
    expect(parseBloodType('AAB+')).toBeNull();
    expect(parseBloodType('A+ B-')).toBeNull();
  });
});

describe('renderBloodType', () => {
  it('renders each canonical type to its display form', () => {
    expect(renderBloodType('A_POS')).toBe('A+');
    expect(renderBloodType('A_NEG')).toBe('A-');
    expect(renderBloodType('AB_POS')).toBe('AB+');
    expect(renderBloodType('AB_NEG')).toBe('AB-');
    expect(renderBloodType('O_POS')).toBe('O+');
    expect(renderBloodType('O_NEG')).toBe('O-');
  });
});

describe('round-trip', () => {
  it('parse(render(x)) is the identity for every blood type', () => {
    for (const bt of BLOOD_TYPES) {
      expect(parseBloodType(renderBloodType(bt as BloodType))).toBe(bt);
    }
  });
});
