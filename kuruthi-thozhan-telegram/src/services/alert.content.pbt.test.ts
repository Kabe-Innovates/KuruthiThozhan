/**
 * Property-based test for Property 22: Alert content completeness
 * (task 14.2, validates Requirements 4.6, 5.1, 9.5).
 *
 * Subject under test: {@link buildAlert} in `alert.ts`, which constructs the
 * platform-agnostic {@link OutboundMessage} for a single matched donor from a
 * request, the donor, the match tier, and caller-supplied {@link AlertContext}.
 *
 * Statement (design.md, Property 22): for any generated alert, the produced
 * message contains every informational field — hospital name, requested blood
 * type, urgency, donor distance, and the match tier (Req 4.6) — plus single-tap
 * accept and decline actions (Req 5.1) and a "report not legitimate" action
 * (Req 9.5), and a non-empty human-readable body.
 *
 * The generators constrain inputs to the real domain: blood types and urgencies
 * come from the canonical enumerations, the tier from {@link MATCH_TIERS},
 * hospital names are arbitrary strings, and `distanceKm` is any finite
 * non-negative double. Branded ids are minted from generated strings. The
 * request/donor fixtures carry only the fields `buildAlert` reads; the encrypted
 * location and other persistence fields are stubbed since the function is pure
 * and never inspects them. Each property runs with at least 100 cases.
 */

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { buildAlert, type AlertContext } from './alert.js';
import type {
  BloodRequest,
  DonorId,
  DonorProfile,
  EncryptedLocation,
  HospitalId,
  RequestId,
} from '../domain/entities.js';
import {
  BLOOD_TYPES,
  MATCH_TIERS,
  URGENCIES,
  type MatchTier,
} from '../domain/types.js';

const stubLocation: EncryptedLocation = {
  ciphertext: 'iv.tag.data',
  keyRef: 'k1',
};

/** Any of the eight canonical blood types. */
const bloodTypeArb = fc.constantFrom(...BLOOD_TYPES);
/** Any of the three urgency levels. */
const urgencyArb = fc.constantFrom(...URGENCIES);
/** EXACT or COMPATIBLE. */
const tierArb: fc.Arbitrary<MatchTier> = fc.constantFrom(...MATCH_TIERS);

/** A minimal {@link BloodRequest} carrying the fields `buildAlert` reads. */
const requestArb: fc.Arbitrary<BloodRequest> = fc
  .record({
    id: fc.string(),
    hospitalId: fc.string(),
    bloodType: bloodTypeArb,
    urgency: urgencyArb,
    unitsNeeded: fc.integer({ min: 1, max: 20 }),
  })
  .map((r) => ({
    id: r.id as RequestId,
    hospitalId: r.hospitalId as HospitalId,
    bloodType: r.bloodType,
    unitsNeeded: r.unitsNeeded,
    urgency: r.urgency,
    hospitalLocation: { lat: 0, lng: 0 },
    matchPreference: 'EXACT_AND_COMPATIBLE',
    status: 'OPEN',
    currentRadiusKm: 10,
    createdAt: new Date(0),
  }));

/** A minimal {@link DonorProfile} carrying the fields `buildAlert` reads. */
const donorArb: fc.Arbitrary<DonorProfile> = fc
  .record({
    id: fc.string(),
    bloodType: bloodTypeArb,
  })
  .map((d) => ({
    id: d.id as DonorId,
    phoneHash: 'hash',
    bloodType: d.bloodType,
    location: stubLocation,
    status: 'available',
    consent: true,
  }));

/** Caller-supplied context: arbitrary hospital name and finite distance ≥ 0. */
const contextArb: fc.Arbitrary<AlertContext> = fc.record({
  hospitalName: fc.string(),
  distanceKm: fc.double({ min: 0, noNaN: true, noDefaultInfinity: true }),
});

describe('Feature: kuruthi-thozhan, Property 22: Alert content completeness', () => {
  it('produced message carries every alert field, all three actions, and a non-empty body', () => {
    fc.assert(
      fc.property(
        requestArb,
        donorArb,
        tierArb,
        contextArb,
        (request, donor, tier, context) => {
          const msg = buildAlert(request, donor, tier, context);

          // Every informational field present and faithful (Req 4.6).
          expect(msg.alert).toBeDefined();
          const alert = msg.alert!;
          expect(alert.hospitalName).toBe(context.hospitalName);
          expect(alert.bloodType).toBe(request.bloodType);
          expect(alert.urgency).toBe(request.urgency);
          expect(alert.distanceKm).toBe(context.distanceKm);
          expect(alert.tier).toBe(tier);

          // Single-tap accept/decline (Req 5.1) and report (Req 9.5) actions.
          const kinds = (msg.actions ?? []).map((a) => a.kind);
          expect(kinds).toContain('accept');
          expect(kinds).toContain('decline');
          expect(kinds).toContain('report');

          // Non-empty human-readable body.
          expect(msg.body.length).toBeGreaterThan(0);
        },
      ),
      { numRuns: 100 },
    );
  });
});
