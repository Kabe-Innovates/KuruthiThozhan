/**
 * Property-based test for Property 42: Open-request limit
 * (task 11.2, validates Requirements 9.1, 9.3).
 *
 * Subjects under test (in `rateLimit.ts`):
 *  - {@link openRequestCount} — counts a hospital's open/unfulfilled requests.
 *  - {@link canCreateRequest} — decides whether a new request may be created.
 *  - the exported {@link MAX_OPEN_REQUESTS} constant (10).
 *
 * Statement (design.md, Property 42): for any hospital and any collection of
 * BloodRequests,
 *  - `openRequestCount(hospital, requests)` equals exactly the number of
 *    requests whose `hospitalId` matches the hospital AND whose status is
 *    `OPEN` or `PARTIALLY_FULFILLED` — ignoring other hospitals' requests and
 *    terminal statuses (`FULFILLED`, `EXPIRED`, `CLOSED`); and
 *  - `canCreateRequest(hospital, requests)` is `true` iff
 *    `openRequestCount(hospital, requests) < 10`, so creation is rejected at
 *    exactly the limit.
 *
 * The test re-derives the expected count with an independent oracle (a simple
 * filter over the design's "open or unfulfilled" definition) so any drift
 * between the implementation and the specification is caught. A dedicated
 * boundary case pads a focal hospital to exactly 9 / 10 / 11 open requests to
 * pin the limit at precisely 10. Every property runs with at least 100 cases.
 */

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import type {
  BloodRequest,
  Hospital,
  HospitalId,
  RequestId,
} from '../domain/entities.js';
import {
  BLOOD_TYPES,
  MATCH_PREFERENCES,
  REQUEST_STATUSES,
  URGENCIES,
  VERIFICATION_STATUSES,
  type BloodType,
  type MatchPreference,
  type RequestStatus,
  type Urgency,
  type VerificationStatus,
} from '../domain/types.js';

import {
  MAX_OPEN_REQUESTS,
  canCreateRequest,
  openRequestCount,
} from './rateLimit.js';

// A small pool of hospital ids keeps collisions likely, so the hospital-id
// filter is exercised rather than counting an almost-always-empty subset.
const HOSPITAL_IDS = ['hosp-A', 'hosp-B', 'hosp-C', 'hosp-D'] as const;

const hospitalIdArb: fc.Arbitrary<HospitalId> = fc
  .constantFrom(...HOSPITAL_IDS)
  .map((s) => s as HospitalId);

const bloodTypeArb = fc.constantFrom<BloodType>(...BLOOD_TYPES);
const urgencyArb = fc.constantFrom<Urgency>(...URGENCIES);
const matchPreferenceArb = fc.constantFrom<MatchPreference>(...MATCH_PREFERENCES);
const verificationArb = fc.constantFrom<VerificationStatus>(
  ...VERIFICATION_STATUSES,
);
const requestStatusArb = fc.constantFrom<RequestStatus>(...REQUEST_STATUSES);

const hospitalArb: fc.Arbitrary<Hospital> = fc.record({
  id: hospitalIdArb,
  name: fc.string({ minLength: 1, maxLength: 40 }),
  registrationNumber: fc.string({ minLength: 1, maxLength: 20 }),
  address: fc.string({ minLength: 1, maxLength: 60 }),
  phone: fc.string({ minLength: 1, maxLength: 20 }),
  email: fc.string({ minLength: 1, maxLength: 40 }),
  verificationStatus: verificationArb,
  suspended: fc.boolean(),
});

// Monotonic counter so every generated request gets a unique id.
let requestSeq = 0;

const requestArb: fc.Arbitrary<BloodRequest> = fc
  .record({
    hospitalId: hospitalIdArb,
    bloodType: bloodTypeArb,
    unitsNeeded: fc.integer({ min: 1, max: 20 }),
    urgency: urgencyArb,
    lat: fc.double({ min: -90, max: 90, noNaN: true }),
    lng: fc.double({ min: -180, max: 180, noNaN: true }),
    matchPreference: matchPreferenceArb,
    status: requestStatusArb,
    currentRadiusKm: fc.integer({ min: 10, max: 50 }),
    createdAtMs: fc.integer({ min: 0, max: 2_000_000_000_000 }),
  })
  .map((r) => {
    requestSeq += 1;
    return {
      id: `gen-req-${requestSeq}` as RequestId,
      hospitalId: r.hospitalId,
      bloodType: r.bloodType,
      unitsNeeded: r.unitsNeeded,
      urgency: r.urgency,
      hospitalLocation: { lat: r.lat, lng: r.lng },
      matchPreference: r.matchPreference,
      status: r.status,
      currentRadiusKm: r.currentRadiusKm,
      createdAt: new Date(r.createdAtMs),
    } satisfies BloodRequest;
  });

/**
 * Independent oracle: count requests that belong to the hospital AND are in an
 * open/unfulfilled state, per the design's definition of "open requests".
 * Deliberately does not call the implementation.
 */
function oracleOpenCount(
  hospital: Hospital,
  requests: readonly BloodRequest[],
): number {
  return requests.filter(
    (r) =>
      r.hospitalId === hospital.id &&
      (r.status === 'OPEN' ||
        r.status === 'PARTIALLY_FULFILLED' ||
        r.status === 'STANDBY'),
  ).length;
}

/** Build `count` OPEN requests for a specific hospital. */
function openRequestsFor(hospitalId: HospitalId, count: number): BloodRequest[] {
  return Array.from({ length: count }, () => {
    requestSeq += 1;
    return {
      id: `pad-req-${requestSeq}` as RequestId,
      hospitalId,
      bloodType: 'O_NEG',
      unitsNeeded: 1,
      urgency: 'critical',
      hospitalLocation: { lat: 0, lng: 0 },
      matchPreference: 'EXACT_AND_COMPATIBLE',
      status: 'OPEN',
      currentRadiusKm: 10,
      createdAt: new Date(0),
    } satisfies BloodRequest;
  });
}

describe('Feature: kuruthi-thozhan, Property 42: Open-request limit', () => {
  it('openRequestCount equals the independent open/unfulfilled oracle', () => {
    fc.assert(
      fc.property(
        hospitalArb,
        fc.array(requestArb, { maxLength: 40 }),
        (hospital, requests) => {
          expect(openRequestCount(hospital, requests)).toBe(
            oracleOpenCount(hospital, requests),
          );
        },
      ),
      { numRuns: 200 },
    );
  });

  it('canCreateRequest(hospital, requests) === (openRequestCount < 10)', () => {
    fc.assert(
      fc.property(
        hospitalArb,
        fc.array(requestArb, { maxLength: 40 }),
        (hospital, requests) => {
          const count = oracleOpenCount(hospital, requests);
          expect(canCreateRequest(hospital, requests)).toBe(
            count < MAX_OPEN_REQUESTS,
          );
        },
      ),
      { numRuns: 200 },
    );
  });

  it('enforces the limit at exactly 10 across the 9 / 10 / 11 boundary', () => {
    fc.assert(
      fc.property(
        hospitalArb,
        // Noise: other hospitals' requests (any status) plus the focal
        // hospital's terminal-state requests must never affect the decision.
        fc.array(requestArb, { maxLength: 20 }),
        (hospital, noise) => {
          // Strip any focal-hospital open/unfulfilled requests from the noise
          // so the padding alone controls the focal open count.
          const cleanNoise = noise.filter(
            (r) =>
              r.hospitalId !== hospital.id ||
              (r.status !== 'OPEN' &&
                r.status !== 'PARTIALLY_FULFILLED' &&
                r.status !== 'STANDBY'),
          );

          const nine = [...cleanNoise, ...openRequestsFor(hospital.id, 9)];
          const ten = [...cleanNoise, ...openRequestsFor(hospital.id, 10)];
          const eleven = [...cleanNoise, ...openRequestsFor(hospital.id, 11)];

          // Counts ignore the noise entirely.
          expect(openRequestCount(hospital, nine)).toBe(9);
          expect(openRequestCount(hospital, ten)).toBe(MAX_OPEN_REQUESTS);
          expect(openRequestCount(hospital, eleven)).toBe(11);

          // Limit bites at exactly 10: 9 permits, 10 and 11 reject.
          expect(canCreateRequest(hospital, nine)).toBe(true);
          expect(canCreateRequest(hospital, ten)).toBe(false);
          expect(canCreateRequest(hospital, eleven)).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });
});
