/**
 * Property-based test for Property 48: Match-tier labeling
 * (task 14.3, validates Requirements 10.3).
 *
 * Subject under test: {@link buildAlert} in `alert.ts`, which constructs the
 * platform-agnostic {@link OutboundMessage} for a single matched donor from a
 * request, the donor, the match tier, and caller-supplied {@link AlertContext}.
 *
 * Statement (design.md, Property 48): for any alert, an exact-tier alert is
 * labeled an "exact match" and a compatible-but-non-identical alert states the
 * donor's blood type and is labeled a "compatible match" (Req 10.3).
 *
 * Concretely the test asserts, over generated inputs:
 *  - When `tier === 'COMPATIBLE'`, the rendered body conveys the donor is a
 *    "compatible match" (case-insensitive contains of "compatible match") and
 *    states the donor's own blood type in rendered form
 *    ({@link renderBloodType}); the structured `alert.tier` is `'COMPATIBLE'`.
 *  - When `tier === 'EXACT'`, the body conveys an "exact match" (case-
 *    insensitive contains of "exact match") and does not advertise a compatible
 *    match; the structured `alert.tier` is `'EXACT'`.
 *
 * The generators constrain inputs to the real domain: blood types come from the
 * canonical {@link BLOOD_TYPES} enumeration, urgencies from {@link URGENCIES},
 * and the tier from {@link MATCH_TIERS}. Branded ids are minted from generated
 * strings, and the request/donor fixtures carry only the fields `buildAlert`
 * reads (the function is pure and never inspects the encrypted location or
 * other persistence fields). Each property runs with at least 100 cases, and
 * the two tier branches are exercised with a fixed tier so each receives the
 * full case budget.
 */

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { buildAlert, type AlertContext } from './alert.js';
import { renderBloodType } from '../domain/bloodType.js';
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

describe('Feature: kuruthi-thozhan, Property 48: Match-tier labeling', () => {
  it('labels a COMPATIBLE alert a "compatible match" stating the donor blood type', () => {
    fc.assert(
      fc.property(
        requestArb,
        donorArb,
        contextArb,
        (request, donor, context) => {
          const tier: MatchTier = 'COMPATIBLE';
          const msg = buildAlert(request, donor, tier, context);

          // Structured tier is faithful (Req 10.3).
          expect(msg.alert).toBeDefined();
          expect(msg.alert!.tier).toBe('COMPATIBLE');

          const lower = msg.body.toLowerCase();
          // Conveys a compatible (non-identical) match.
          expect(lower).toContain('compatible match');
          // States the donor's own blood type in rendered display form.
          expect(msg.body).toContain(renderBloodType(donor.bloodType));
        },
      ),
      { numRuns: 100 },
    );
  });

  it('labels an EXACT alert an "exact match" and not a compatible match', () => {
    fc.assert(
      fc.property(
        requestArb,
        donorArb,
        contextArb,
        (request, donor, context) => {
          const tier: MatchTier = 'EXACT';
          const msg = buildAlert(request, donor, tier, context);

          // Structured tier is faithful (Req 10.3).
          expect(msg.alert).toBeDefined();
          expect(msg.alert!.tier).toBe('EXACT');

          const lower = msg.body.toLowerCase();
          // Conveys an exact match and does not advertise a compatible match.
          expect(lower).toContain('exact match');
          expect(lower).not.toContain('compatible');
        },
      ),
      { numRuns: 100 },
    );
  });

  it('structured alert.tier always echoes the supplied tier', () => {
    fc.assert(
      fc.property(
        requestArb,
        donorArb,
        tierArb,
        contextArb,
        (request, donor, tier, context) => {
          const msg = buildAlert(request, donor, tier, context);
          expect(msg.alert).toBeDefined();
          expect(msg.alert!.tier).toBe(tier);
        },
      ),
      { numRuns: 100 },
    );
  });
});
