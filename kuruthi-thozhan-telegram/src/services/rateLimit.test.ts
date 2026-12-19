/**
 * Tests for the open-request limit functions in `rateLimit.ts`
 * (task 11.1, Req 9.1, 9.3).
 *
 * Provides:
 *  - Example-based unit tests covering boundary and edge cases for
 *    `openRequestCount` and `canCreateRequest`.
 *  - The property-based test for Property 42 (task 11.2, validates Req 9.1
 *    and 9.3) checking both functions against an independent oracle over
 *    randomly generated hospitals and request collections.
 *
 * Property tests for the per-donor rolling alert cap (Property 43) and
 * suspension thresholds (Properties 44, 45) live in their own tasks and are
 * not implemented here.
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

const HOSP_A = 'hosp-A' as HospitalId;
const HOSP_B = 'hosp-B' as HospitalId;

/** Minimal valid hospital shell with a configurable id. */
function makeHospital(id: HospitalId): Hospital {
  return {
    id,
    name: 'Test Hospital',
    registrationNumber: 'TN-000000',
    address: '1 Test Street',
    phone: '+910000000000',
    email: 'admin@test.example',
    verificationStatus: 'VERIFIED',
    suspended: false,
  };
}

let requestSeq = 0;
function makeRequest(
  hospitalId: HospitalId,
  status: RequestStatus,
): BloodRequest {
  requestSeq += 1;
  return {
    id: `req-${requestSeq}` as RequestId,
    hospitalId,
    bloodType: 'O_NEG',
    unitsNeeded: 2,
    urgency: 'critical',
    hospitalLocation: { lat: 13.08, lng: 80.27 },
    matchPreference: 'EXACT_AND_COMPATIBLE',
    status,
    currentRadiusKm: 10,
    createdAt: new Date('2024-01-01T00:00:00Z'),
  };
}

describe('openRequestCount (Req 9.1)', () => {
  it('returns 0 for an empty request list', () => {
    expect(openRequestCount(makeHospital(HOSP_A), [])).toBe(0);
  });

  it('counts only OPEN and PARTIALLY_FULFILLED requests for the hospital', () => {
    const hospital = makeHospital(HOSP_A);
    const requests: BloodRequest[] = [
      makeRequest(HOSP_A, 'OPEN'),
      makeRequest(HOSP_A, 'PARTIALLY_FULFILLED'),
      makeRequest(HOSP_A, 'FULFILLED'),
      makeRequest(HOSP_A, 'EXPIRED'),
      makeRequest(HOSP_A, 'CLOSED'),
    ];

    expect(openRequestCount(hospital, requests)).toBe(2);
  });

  it('excludes requests belonging to other hospitals', () => {
    const hospital = makeHospital(HOSP_A);
    const requests: BloodRequest[] = [
      makeRequest(HOSP_A, 'OPEN'),
      makeRequest(HOSP_B, 'OPEN'),
      makeRequest(HOSP_B, 'PARTIALLY_FULFILLED'),
    ];

    expect(openRequestCount(hospital, requests)).toBe(1);
  });

  it('returns 0 when none of the hospital\u2019s requests are open', () => {
    const hospital = makeHospital(HOSP_A);
    const requests: BloodRequest[] = [
      makeRequest(HOSP_A, 'FULFILLED'),
      makeRequest(HOSP_A, 'EXPIRED'),
      makeRequest(HOSP_A, 'CLOSED'),
    ];

    expect(openRequestCount(hospital, requests)).toBe(0);
  });
});

describe('canCreateRequest (Req 9.1, 9.3)', () => {
  it('returns true when the hospital has zero open requests', () => {
    expect(canCreateRequest(makeHospital(HOSP_A), [])).toBe(true);
  });

  it('returns true when the hospital has fewer than 10 open requests', () => {
    const hospital = makeHospital(HOSP_A);
    const requests = Array.from({ length: MAX_OPEN_REQUESTS - 1 }, () =>
      makeRequest(HOSP_A, 'OPEN'),
    );

    expect(canCreateRequest(hospital, requests)).toBe(true);
  });

  it('returns false at exactly the 10-open-request boundary', () => {
    const hospital = makeHospital(HOSP_A);
    const requests = Array.from({ length: MAX_OPEN_REQUESTS }, () =>
      makeRequest(HOSP_A, 'OPEN'),
    );

    expect(openRequestCount(hospital, requests)).toBe(MAX_OPEN_REQUESTS);
    expect(canCreateRequest(hospital, requests)).toBe(false);
  });

  it('returns false above the limit', () => {
    const hospital = makeHospital(HOSP_A);
    const requests = Array.from({ length: MAX_OPEN_REQUESTS + 5 }, () =>
      makeRequest(HOSP_A, 'OPEN'),
    );

    expect(canCreateRequest(hospital, requests)).toBe(false);
  });

  it('ignores other hospitals\u2019 open requests when evaluating the limit', () => {
    const hospital = makeHospital(HOSP_A);
    const requests: BloodRequest[] = [
      ...Array.from({ length: MAX_OPEN_REQUESTS }, () =>
        makeRequest(HOSP_B, 'OPEN'),
      ),
      makeRequest(HOSP_A, 'OPEN'),
    ];

    expect(canCreateRequest(hospital, requests)).toBe(true);
  });

  it('does not count terminal-state requests toward the limit', () => {
    const hospital = makeHospital(HOSP_A);
    const requests: BloodRequest[] = [
      ...Array.from({ length: 50 }, () => makeRequest(HOSP_A, 'FULFILLED')),
      ...Array.from({ length: 50 }, () => makeRequest(HOSP_A, 'CLOSED')),
    ];

    expect(canCreateRequest(hospital, requests)).toBe(true);
  });
});

/**
 * Property-based test for Property 42: Open-request limit.
 *
 * Validates: Requirements 9.1, 9.3
 *
 * Statement: for any hospital and any collection of BloodRequests,
 *   - `openRequestCount(hospital, requests)` equals the number of requests
 *     whose `hospitalId` matches the hospital AND whose status is `OPEN` or
 *     `PARTIALLY_FULFILLED`, and
 *   - `canCreateRequest(hospital, requests)` is true iff
 *     `openRequestCount(hospital, requests) < 10`.
 *
 * The oracle re-derives the count from the design's "open or unfulfilled"
 * definition without calling the implementation, so any drift between the
 * two would be caught.
 */
describe('Feature: kuruthi-thozhan, Property 42: Open-request limit', () => {
  // A small pool of hospital ids keeps collisions likely so we exercise the
  // hospital-id filter rather than always counting an empty subset.
  const hospitalIdArb = fc
    .constantFrom('hosp-A', 'hosp-B', 'hosp-C', 'hosp-D')
    .map((s) => s as HospitalId);

  const bloodTypeArb = fc.constantFrom<BloodType>(...BLOOD_TYPES);
  const urgencyArb = fc.constantFrom<Urgency>(...URGENCIES);
  const matchPreferenceArb = fc.constantFrom<MatchPreference>(
    ...MATCH_PREFERENCES,
  );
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

  let propRequestSeq = 0;
  const requestArb: fc.Arbitrary<BloodRequest> = fc
    .record({
      hospitalId: hospitalIdArb,
      bloodType: bloodTypeArb,
      unitsNeeded: fc.integer({ min: 1, max: 20 }),
      urgency: urgencyArb,
      lat: fc.double({
        min: -90,
        max: 90,
        noNaN: true,
      }),
      lng: fc.double({
        min: -180,
        max: 180,
        noNaN: true,
      }),
      matchPreference: matchPreferenceArb,
      status: requestStatusArb,
      currentRadiusKm: fc.integer({ min: 10, max: 50 }),
      createdAtMs: fc.integer({ min: 0, max: 2_000_000_000_000 }),
    })
    .map((r) => {
      propRequestSeq += 1;
      return {
        id: `prop-req-${propRequestSeq}` as RequestId,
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
   * Independent oracle: count requests that belong to the hospital AND are in
   * an open/unfulfilled state, per the design's definition of "open requests".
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

  it('openRequestCount equals the oracle for arbitrary hospital + requests', () => {
    fc.assert(
      fc.property(hospitalArb, fc.array(requestArb, { maxLength: 30 }), (hospital, requests) => {
        return (
          openRequestCount(hospital, requests) ===
          oracleOpenCount(hospital, requests)
        );
      }),
      { numRuns: 200 },
    );
  });

  it('canCreateRequest is true iff openRequestCount < 10', () => {
    fc.assert(
      fc.property(hospitalArb, fc.array(requestArb, { maxLength: 30 }), (hospital, requests) => {
        const count = oracleOpenCount(hospital, requests);
        return canCreateRequest(hospital, requests) === count < MAX_OPEN_REQUESTS;
      }),
      { numRuns: 200 },
    );
  });

  it('agrees at the boundary: padding to exactly 10 open requests forbids creation, one fewer permits it', () => {
    fc.assert(
      fc.property(
        hospitalArb,
        fc.array(requestArb, { maxLength: 15 }),
        (hospital, baseRequests) => {
          // Strip any pre-existing matches for the focal hospital, then pad to
          // a controlled number of OPEN requests for it.
          const others = baseRequests.filter(
            (r) => r.hospitalId !== hospital.id,
          );
          const padding = (count: number): BloodRequest[] =>
            Array.from({ length: count }, (_, i) => {
              propRequestSeq += 1;
              return {
                id: `pad-${propRequestSeq}-${i}` as RequestId,
                hospitalId: hospital.id,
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

          const atLimit = [...others, ...padding(MAX_OPEN_REQUESTS)];
          const justUnder = [...others, ...padding(MAX_OPEN_REQUESTS - 1)];
          const wellOver = [...others, ...padding(MAX_OPEN_REQUESTS + 3)];

          return (
            openRequestCount(hospital, atLimit) === MAX_OPEN_REQUESTS &&
            canCreateRequest(hospital, atLimit) === false &&
            canCreateRequest(hospital, justUnder) === true &&
            canCreateRequest(hospital, wellOver) === false
          );
        },
      ),
      { numRuns: 100 },
    );
  });
});
