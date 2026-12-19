import { describe, expect, it } from 'vitest';
import type {
  BloodRequest,
  Hospital,
  HospitalId,
  Location,
  RequestId,
} from '../domain/entities.js';
import {
  evaluateRequestRisk,
  findDuplicatePatientRequests,
  findNonHospitalSpamMatches,
  isNearKnownHospital,
  normalizePatientRef,
} from './dedup.js';

const NOW = new Date('2026-01-15T12:00:00.000Z');
const HOSPITAL_LOC: Location = { lat: 13.0827, lng: 80.2707, name: 'GH' };
// ~111 m north of HOSPITAL_LOC (within 200 m).
const NEAR_HOSPITAL_LOC: Location = { lat: 13.0837, lng: 80.2707 };
// ~334 m north of HOSPITAL_LOC (outside 200 m).
const FAR_FROM_HOSPITAL_LOC: Location = { lat: 13.0857, lng: 80.2707 };
// ~5 km away from HOSPITAL_LOC.
const NON_HOSPITAL_LOC: Location = { lat: 13.128, lng: 80.2707 };
// ~111 m from NON_HOSPITAL_LOC (within 200 m).
const NEAR_NON_HOSPITAL_LOC: Location = { lat: 13.129, lng: 80.2707 };
// ~334 m from NON_HOSPITAL_LOC (outside 200 m).
const FAR_FROM_NON_HOSPITAL_LOC: Location = { lat: 13.131, lng: 80.2707 };

function makeHospital(overrides: Partial<Hospital> = {}): Hospital {
  return {
    id: 'hosp-1' as HospitalId,
    name: 'General Hospital',
    registrationNumber: 'REG-1',
    address: '1 Main St',
    phone: '0441234567',
    email: 'gh@example.org',
    verificationStatus: 'VERIFIED',
    suspended: false,
    location: HOSPITAL_LOC,
    ...overrides,
  };
}

function makeRequest(
  id: string,
  overrides: Partial<BloodRequest> = {},
): BloodRequest {
  return {
    id: id as RequestId,
    hospitalId: 'hosp-1' as HospitalId,
    bloodType: 'O_POS',
    unitsNeeded: 2,
    urgency: 'urgent',
    hospitalLocation: HOSPITAL_LOC,
    matchPreference: 'EXACT_AND_COMPATIBLE',
    status: 'OPEN',
    currentRadiusKm: 10,
    createdAt: new Date(NOW.getTime() - 2 * 60 * 60 * 1000),
    patientRef: 'Ravi Kumar Ward 4',
    requesterLocation: NON_HOSPITAL_LOC,
    ...overrides,
  };
}

describe('normalizePatientRef', () => {
  it('lowercases, strips punctuation, and collapses whitespace', () => {
    expect(normalizePatientRef('  Ravi-Kumar,  Ward #4B! \t')).toBe(
      'ravi kumar ward 4b',
    );
  });

  it('returns empty string for whitespace or punctuation only', () => {
    expect(normalizePatientRef('   --- / ,  ')).toBe('');
  });
});

describe('findDuplicatePatientRequests', () => {
  const candidate = {
    hospitalId: 'hosp-1' as HospitalId,
    bloodType: 'O_POS' as const,
    patientRef: '  ravi-kumar, ward 4 ',
  };

  it('matches active requests with same hospital, blood type, and normalized ref within 24h', () => {
    const matching = makeRequest('req-1', { status: 'OPEN' });
    const pending = makeRequest('req-2', { status: 'PENDING_APPROVAL' });
    const partial = makeRequest('req-3', { status: 'PARTIALLY_FULFILLED' });
    const diffHospital = makeRequest('req-4', {
      hospitalId: 'hosp-2' as HospitalId,
    });
    const diffBlood = makeRequest('req-5', { bloodType: 'A_POS' });

    const hits = findDuplicatePatientRequests(
      candidate,
      [matching, pending, partial, diffHospital, diffBlood],
      NOW,
    );
    expect(hits.map((r) => r.id)).toEqual(['req-1', 'req-2', 'req-3']);
  });

  it('excludes requests outside 24h or in closed/rejected/expired/fulfilled statuses', () => {
    const outsideWindow = makeRequest('req-old', {
      createdAt: new Date(NOW.getTime() - 24 * 60 * 60 * 1000 - 1),
    });
    const closed = makeRequest('req-closed', { status: 'CLOSED' });
    const rejected = makeRequest('req-rejected', { status: 'REJECTED' });
    const expired = makeRequest('req-expired', { status: 'EXPIRED' });
    const fulfilled = makeRequest('req-fulfilled', { status: 'FULFILLED' });

    const hits = findDuplicatePatientRequests(
      candidate,
      [outsideWindow, closed, rejected, expired, fulfilled],
      NOW,
    );
    expect(hits).toEqual([]);
  });

  it('returns empty array when patientRef is missing or normalizes to empty', () => {
    const existing = [makeRequest('req-1')];
    expect(
      findDuplicatePatientRequests(
        { hospitalId: 'hosp-1' as HospitalId, bloodType: 'O_POS' },
        existing,
        NOW,
      ),
    ).toEqual([]);
    expect(
      findDuplicatePatientRequests(
        {
          hospitalId: 'hosp-1' as HospitalId,
          bloodType: 'O_POS',
          patientRef: '  !!!  ',
        },
        existing,
        NOW,
      ),
    ).toEqual([]);
  });
});

describe('isNearKnownHospital', () => {
  it('returns true within 200 m and false outside', () => {
    const { location: _omitted, ...withoutLoc } = makeHospital({
      id: 'h-no-loc' as HospitalId,
    });
    const hospitals: Hospital[] = [withoutLoc, makeHospital()];
    expect(isNearKnownHospital(NEAR_HOSPITAL_LOC, hospitals)).toBe(true);
    expect(isNearKnownHospital(FAR_FROM_HOSPITAL_LOC, hospitals)).toBe(false);
  });
});

describe('findNonHospitalSpamMatches', () => {
  const hospitals = [makeHospital()];

  it('clusters active non-hospital requests within 200 m', () => {
    const nearMatch = makeRequest('req-near', {
      requesterLocation: NEAR_NON_HOSPITAL_LOC,
      patientRef: 'Other Patient',
    });
    const farReq = makeRequest('req-far', {
      requesterLocation: FAR_FROM_NON_HOSPITAL_LOC,
    });
    const atHospital = makeRequest('req-at-hosp', {
      requesterLocation: NEAR_HOSPITAL_LOC,
    });
    const { requesterLocation: _omitted, ...noLoc } = makeRequest('req-no-loc');

    const hits = findNonHospitalSpamMatches(
      NON_HOSPITAL_LOC,
      hospitals,
      [nearMatch, farReq, atHospital, noLoc],
      NOW,
    );
    expect(hits.map((r) => r.id)).toEqual(['req-near']);
  });

  it('returns empty array when requester location is near a known hospital', () => {
    const existing = [
      makeRequest('req-1', { requesterLocation: NEAR_HOSPITAL_LOC }),
    ];
    expect(
      findNonHospitalSpamMatches(NEAR_HOSPITAL_LOC, hospitals, existing, NOW),
    ).toEqual([]);
  });

  it('ignores CLOSED, EXPIRED, FULFILLED, and REJECTED requests', () => {
    const terminalStatuses = [
      'CLOSED',
      'EXPIRED',
      'FULFILLED',
      'REJECTED',
    ] as const;
    const existing = terminalStatuses.map((status, idx) =>
      makeRequest(`req-t-${idx}`, {
        status,
        requesterLocation: NEAR_NON_HOSPITAL_LOC,
      }),
    );

    expect(
      findNonHospitalSpamMatches(NON_HOSPITAL_LOC, hospitals, existing, NOW),
    ).toEqual([]);
  });
});

describe('evaluateRequestRisk', () => {
  const hospitals = [makeHospital()];

  it('returns unflagged with no reason when no duplicates or spam matches exist', () => {
    const result = evaluateRequestRisk(
      {
        hospitalId: 'hosp-1' as HospitalId,
        bloodType: 'B_NEG',
        patientRef: 'Unique Patient',
        requesterLocation: NEAR_HOSPITAL_LOC,
      },
      hospitals,
      [makeRequest('req-1')],
      NOW,
    );
    expect(result.flagged).toBe(false);
    expect(result.reason).toBeUndefined();
    expect(result.duplicateRequests).toEqual([]);
    expect(result.spamClusterRequests).toEqual([]);
  });

  it('caps matched ID lists at 3 with (+N more) in reason', () => {
    const existing = ['req-1', 'req-2', 'req-3', 'req-4', 'req-5'].map((id) =>
      makeRequest(id, { requesterLocation: NEAR_NON_HOSPITAL_LOC }),
    );
    const result = evaluateRequestRisk(
      {
        hospitalId: 'hosp-1' as HospitalId,
        bloodType: 'O_POS',
        patientRef: 'Ravi Kumar Ward 4',
        requesterLocation: NON_HOSPITAL_LOC,
      },
      hospitals,
      existing,
      NOW,
    );
    expect(result.flagged).toBe(true);
    expect(result.duplicateRequests).toHaveLength(5);
    expect(result.spamClusterRequests).toHaveLength(5);
    expect(result.reason).toContain('matches req-1, req-2, req-3 (+2 more)');
    expect(result.reason).toBe(
      'Possible duplicate patient request (matches req-1, req-2, req-3 (+2 more)); ' +
        'Multiple requests from same non-hospital location (matches req-1, req-2, req-3 (+2 more))',
    );
  });
});
