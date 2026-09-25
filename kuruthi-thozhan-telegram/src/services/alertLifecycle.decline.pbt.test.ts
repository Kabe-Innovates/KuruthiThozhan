/**
 * Property-based test for Property 25: Decline preserves eligibility
 * (task 15.3, validates Requirements 5.3).
 *
 * Subject under test: {@link recordResponse} in `alertLifecycle.ts` for a
 * `decline` response on a `SENT` alert.
 *
 * Statement (design.md, Property 25, Req 5.3): when a donor declines an alert,
 * the alert transitions to `DECLINED`, the request stays open so matching of
 * other available donors continues (`continueMatching === true`), and the
 * donor's future eligibility is untouched. `recordResponse` is a pure
 * function: it returns a fresh declined {@link Alert} plus the
 * `continueMatching` flag and nothing else — it neither mutates the input
 * alert nor references/returns any donor profile, so by construction it cannot
 * alter donor eligibility.
 *
 * The generators build arbitrary `SENT` alerts (random id / donorId /
 * requestId / tier / sentAt). Each property runs with at least 100 cases.
 */

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { recordResponse, type AlertResponse } from './alertLifecycle.js';
import type { Alert, AlertId, DonorId, RequestId } from '../domain/entities.js';
import { MATCH_TIERS, type MatchTier } from '../domain/types.js';

/** Arbitrary branded id from a non-empty string. */
const alertId = fc.string({ minLength: 1, maxLength: 24 }).map((s) => s as AlertId);
const donorId = fc.string({ minLength: 1, maxLength: 24 }).map((s) => s as DonorId);
const requestId = fc.string({ minLength: 1, maxLength: 24 }).map((s) => s as RequestId);
const tier: fc.Arbitrary<MatchTier> = fc.constantFrom(...MATCH_TIERS);

/** A broad but representable range of `sentAt` instants. */
const sentAt = fc.date({
  min: new Date('1970-01-01T00:00:00.000Z'),
  max: new Date('2100-01-01T00:00:00.000Z'),
  noInvalidDate: true,
});

/** An arbitrary alert in the SENT state — the only state a response is valid on. */
const sentAlert: fc.Arbitrary<Alert> = fc.record({
  id: alertId,
  requestId,
  donorId,
  tier,
  sentAt,
}).map((parts) => ({ ...parts, state: 'SENT' as const }));

const decline: AlertResponse = { kind: 'decline' };

describe('Feature: kuruthi-thozhan, Property 25: Decline preserves eligibility', () => {
  it('declining a SENT alert yields a declined outcome with state DECLINED', () => {
    fc.assert(
      fc.property(sentAlert, (alert) => {
        const outcome = recordResponse(alert, decline);
        expect(outcome.kind).toBe('declined');
        if (outcome.kind === 'declined') {
          expect(outcome.alert.state).toBe('DECLINED');
        }
      }),
      { numRuns: 100 },
    );
  });

  it('leaves the request open so matching of other donors continues (Req 5.3)', () => {
    fc.assert(
      fc.property(sentAlert, (alert) => {
        const outcome = recordResponse(alert, decline);
        expect(outcome.kind).toBe('declined');
        if (outcome.kind === 'declined') {
          expect(outcome.continueMatching).toBe(true);
        }
      }),
      { numRuns: 100 },
    );
  });

  it('does not mutate the input alert (its state stays SENT)', () => {
    fc.assert(
      fc.property(sentAlert, (alert) => {
        const snapshot = { ...alert };
        const outcome = recordResponse(alert, decline);

        // Input is untouched: same state and identity-preserving fields.
        expect(alert.state).toBe('SENT');
        expect(alert).toEqual(snapshot);

        // The returned declined alert is a fresh instance, not the input.
        if (outcome.kind === 'declined') {
          expect(outcome.alert).not.toBe(alert);
        }
      }),
      { numRuns: 100 },
    );
  });

  it('touches no donor profile: the outcome carries only alert + continueMatching, preserving donor identity and all other alert fields', () => {
    fc.assert(
      fc.property(sentAlert, (alert) => {
        const outcome = recordResponse(alert, decline);
        expect(outcome.kind).toBe('declined');
        if (outcome.kind === 'declined') {
          // The pure function returns exactly two keys — no donor-eligibility
          // object is produced or altered.
          expect(Object.keys(outcome).sort()).toEqual(
            ['alert', 'continueMatching', 'kind'].sort(),
          );
          // Donor and all non-state fields are carried through unchanged, so
          // nothing about the donor's future eligibility could be affected.
          expect(outcome.alert.donorId).toBe(alert.donorId);
          expect(outcome.alert.id).toBe(alert.id);
          expect(outcome.alert.requestId).toBe(alert.requestId);
          expect(outcome.alert.tier).toBe(alert.tier);
          expect(outcome.alert.sentAt).toBe(alert.sentAt);
          expect(outcome.alert.etaMinutes).toBeUndefined();
        }
      }),
      { numRuns: 100 },
    );
  });
});
