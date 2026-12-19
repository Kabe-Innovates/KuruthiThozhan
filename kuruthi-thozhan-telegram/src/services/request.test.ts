import { describe, expect, it } from 'vitest';
import type {
  BloodRequest,
  Hospital,
  HospitalId,
  Location,
  RequestId,
} from '../domain/entities.js';
import {
  MAX_PENDING_PER_REQUESTER,
  canRequesterSubmit,
  createBloodRequest,
  type BloodRequestDraft,
} from './request.js';

const NOW = new Date('2026-01-15T12:00:00.000Z');
const HOSPITAL_LOC: Location = { lat: 13.0827, lng: 80.2707, name: 'GH' };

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

function makeDraft(overrides: Partial<BloodRequestDraft> = {}): BloodRequestDraft {
  return {
    hospital: makeHospital(),
    bloodType: 'O_POS',
    unitsNeeded: 2,
    urgency: 'critical',
    requesterPlatform: 'TELEGRAM',
    requesterPlatformId: 'user-1',
    requesterLocation: HOSPITAL_LOC,
    patientRef: '  Asha, Ward 2  ',
    trusted: true,
    ...overrides,
  };
}

function makeExistingRequest(
  id: string,
  overrides: Partial<BloodRequest> = {},
): BloodRequest {
  return {
    id: id as RequestId,
    hospitalId: 'hosp-1' as HospitalId,
    bloodType: 'A_POS',
    unitsNeeded: 1,
    urgency: 'urgent',
    hospitalLocation: HOSPITAL_LOC,
    matchPreference: 'EXACT_AND_COMPATIBLE',
    status: 'OPEN',
    currentRadiusKm: 10,
    createdAt: new Date(NOW.getTime() - 60 * 60 * 1000),
    requesterPlatform: 'TELEGRAM',
    requesterPlatformId: 'user-other',
    requesterLocation: HOSPITAL_LOC,
    patientRef: 'other patient',
    ...overrides,
  };
}

describe('canRequesterSubmit', () => {
  it(`enforces MAX_PENDING_PER_REQUESTER = ${MAX_PENDING_PER_REQUESTER}`, () => {
    expect(MAX_PENDING_PER_REQUESTER).toBe(3);
    const twoActive = [
      makeExistingRequest('r1', {
        requesterPlatformId: 'u1',
        status: 'PENDING_APPROVAL',
      }),
      makeExistingRequest('r2', {
        requesterPlatformId: 'u1',
        status: 'PARTIALLY_FULFILLED',
      }),
      makeExistingRequest('r3', { requesterPlatformId: 'u1', status: 'CLOSED' }),
      makeExistingRequest('r4', {
        requesterPlatformId: 'u1',
        status: 'FULFILLED',
      }),
      makeExistingRequest('r5', { requesterPlatformId: 'u2', status: 'OPEN' }),
    ];
    expect(canRequesterSubmit('TELEGRAM', 'u1', twoActive, NOW)).toBe(true);

    const threeActive = [
      ...twoActive,
      makeExistingRequest('r6', { requesterPlatformId: 'u1', status: 'OPEN' }),
    ];
    expect(canRequesterSubmit('TELEGRAM', 'u1', threeActive, NOW)).toBe(false);
  });
});

describe('createBloodRequest', () => {
  it('opens a valid trusted request directly and normalizes patientRef', () => {
    const hospital = makeHospital();
    const res = createBloodRequest(makeDraft({ hospital, trusted: true }), {
      hospitals: [hospital],
      existingRequests: [],
      now: NOW,
      idGenerator: () => 'req-fixed',
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.needsApproval).toBe(false);
    expect(res.flagged).toBe(false);
    expect(res.request.id).toBe('req-fixed');
    expect(res.request.status).toBe('OPEN');
    expect(res.request.patientRef).toBe('asha ward 2');
  });

  it('routes untrusted requests to PENDING_APPROVAL', () => {
    const hospital = makeHospital();
    const res = createBloodRequest(makeDraft({ hospital, trusted: false }), {
      hospitals: [hospital],
      existingRequests: [],
      now: NOW,
      idGenerator: () => 'req-pub',
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.needsApproval).toBe(true);
    expect(res.request.status).toBe('PENDING_APPROVAL');
  });

  it('forces a trusted duplicate patient request to PENDING_APPROVAL', () => {
    const hospital = makeHospital();
    const dup = makeExistingRequest('req-dup', {
      bloodType: 'O_POS',
      patientRef: 'asha ward 2',
    });
    const res = createBloodRequest(makeDraft({ hospital, trusted: true }), {
      hospitals: [hospital],
      existingRequests: [dup],
      now: NOW,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.needsApproval).toBe(true);
    expect(res.flagged).toBe(true);
    expect(res.request.status).toBe('PENDING_APPROVAL');
    expect(res.flaggedReason).toContain('req-dup');
  });

  it.each([0, 21, 1.5])('rejects invalid unitsNeeded: %s', (unitsNeeded) => {
    const hospital = makeHospital();
    const res = createBloodRequest(makeDraft({ hospital, unitsNeeded }), {
      hospitals: [hospital],
      existingRequests: [],
      now: NOW,
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => e.field)).toContain('unitsNeeded');
  });

  it.each([
    { lat: 91, lng: 80 },
    { lat: 13, lng: 181 },
    { lat: NaN, lng: 80 },
  ])('rejects invalid requesterLocation: %o', (requesterLocation) => {
    const hospital = makeHospital();
    const res = createBloodRequest(makeDraft({ hospital, requesterLocation }), {
      hospitals: [hospital],
      existingRequests: [],
      now: NOW,
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => e.field)).toContain('requesterLocation');
  });

  it('rejects a suspended hospital', () => {
    const hospital = makeHospital({ suspended: true });
    const res = createBloodRequest(makeDraft({ hospital }), {
      hospitals: [hospital],
      existingRequests: [],
      now: NOW,
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => e.field)).toContain('hospital');
  });

  it('rejects when hospital is at the 10-open-request cap', () => {
    const hospital = makeHospital();
    const existing = Array.from({ length: 10 }, (_, i) =>
      makeExistingRequest(`req-${i}`, { status: 'OPEN' }),
    );
    const res = createBloodRequest(makeDraft({ hospital }), {
      hospitals: [hospital],
      existingRequests: existing,
      now: NOW,
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => e.field)).toContain('rateLimit');
  });

  it('enforces per-requester cap for untrusted callers while trusted bypasses it', () => {
    const hospital = makeHospital();
    const existing = Array.from({ length: MAX_PENDING_PER_REQUESTER }, (_, i) =>
      makeExistingRequest(`req-u-${i}`, {
        requesterPlatform: 'TELEGRAM',
        requesterPlatformId: 'user-1',
        status: 'PENDING_APPROVAL',
      }),
    );

    const untrusted = createBloodRequest(
      makeDraft({ hospital, trusted: false }),
      { hospitals: [hospital], existingRequests: existing, now: NOW },
    );
    expect(untrusted.ok).toBe(false);
    if (!untrusted.ok) {
      expect(untrusted.errors.map((e) => e.field)).toContain(
        'requesterRateLimit',
      );
    }

    const trusted = createBloodRequest(
      makeDraft({ hospital, trusted: true }),
      { hospitals: [hospital], existingRequests: existing, now: NOW },
    );
    expect(trusted.ok).toBe(true);
    if (trusted.ok) {
      expect(trusted.request.status).toBe('OPEN');
    }
  });
});
