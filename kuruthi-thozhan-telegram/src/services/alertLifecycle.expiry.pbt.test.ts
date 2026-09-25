/**
 * Property-based test for Property 26: Alert expiry transition
 * (task 15.4, validates Requirements 5.4).
 *
 * Subjects under test (in `alertLifecycle.ts`):
 *  - {@link expireAlert} — transitions a SENT alert to EXPIRED, produces a donor
 *    expiry notification, and signals `continueMatching: true` (Req 5.4).
 *  - {@link isDueForExpiry} — predicate that is true iff the alert is SENT and
 *    `now` is at/after `sentAt + ALERT_EXPIRY_MINUTES` (15) minutes.
 *
 * Statement (design.md, Property 26): for any SENT alert and any `now`,
 * expiry yields an EXPIRED alert plus a donor notification and `continueMatching`
 * is always true; the input is never mutated. `isDueForExpiry` agrees with the
 * independently-derived deadline (`state === 'SENT' && now >= sentAt + 15min`),
 * and `expireAlert` rejects any non-SENT alert.
 *
 * Generators use `fc.date` for `sentAt` and `fc.integer` millisecond offsets
 * that straddle the 15-minute boundary (including exactly on the boundary), so
 * both sides of the deadline are exercised. `fc.constantFrom` over the non-SENT
 * `AlertState`s drives the throw cases. Each property runs ≥ 100 cases.
 */

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import type { Alert, AlertId, DonorId, RequestId } from '../domain/entities.js';
import { ALERT_STATES, type AlertState, type MatchTier } from '../domain/types.js';

import { ALERT_EXPIRY_MINUTES, expireAlert, isDueForExpiry } from './alertLifecycle.js';

const MS_PER_MINUTE = 60 * 1000;
const ALERT_EXPIRY_MS = ALERT_EXPIRY_MINUTES * MS_PER_MINUTE;

/** Non-SENT alert states — only a SENT alert may expire / be "due". */
const NON_SENT_STATES = ALERT_STATES.filter(
  (s): s is Exclude<AlertState, 'SENT'> => s !== 'SENT',
);

/**
 * A bounded range of `sentAt` instants. Bounds keep `sentAt ± offset` well
 * within representable `Date` range while spanning a wide span of time.
 */
const sentAtDate = fc.date({
  min: new Date('1971-01-01T00:00:00.000Z'),
  max: new Date('2099-01-01T00:00:00.000Z'),
  noInvalidDate: true,
});

const tier: fc.Arbitrary<MatchTier> = fc.constantFrom('EXACT', 'COMPATIBLE');

/**
 * Millisecond offset from the 15-minute deadline, deliberately straddling the
 * boundary: large negative (well before), just-before (-1), exactly on (0),
 * just-after (+1), and large positive (well after).
 */
const boundaryOffsetMs = fc.oneof(
  fc.integer({ min: -3 * ALERT_EXPIRY_MS, max: 3 * ALERT_EXPIRY_MS }),
  fc.constantFrom(-ALERT_EXPIRY_MS - 1, -1, 0, 1, ALERT_EXPIRY_MS),
);

/** Build an Alert in a given state with a given `sentAt`. */
function makeAlert(
  state: AlertState,
  sentAt: Date,
  matchTier: MatchTier,
  seq: number,
): Alert {
  return {
    id: `alert-${seq}` as AlertId,
    requestId: `req-${seq}` as RequestId,
    donorId: `donor-${seq}` as DonorId,
    tier: matchTier,
    state,
    sentAt,
  };
}

let seq = 0;
function nextSeq(): number {
  seq += 1;
  return seq;
}

describe('Feature: kuruthi-thozhan, Property 26: Alert expiry transition', () => {
  it('expireAlert: any SENT alert → EXPIRED with donor message and continueMatching=true', () => {
    fc.assert(
      fc.property(sentAtDate, boundaryOffsetMs, tier, (sentAt, offset, t) => {
        const alert = makeAlert('SENT', sentAt, t, nextSeq());
        const now = new Date(sentAt.getTime() + ALERT_EXPIRY_MS + offset);

        const outcome = expireAlert(alert, now);

        expect(outcome.alert.state).toBe('EXPIRED');
        expect(outcome.continueMatching).toBe(true);
        // A donor-facing expiry notification is present and non-empty.
        expect(outcome.donorMessage).toBeDefined();
        const { title, body } = outcome.donorMessage;
        expect(typeof title).toBe('string');
        expect((title ?? '').length).toBeGreaterThan(0);
        expect(typeof body).toBe('string');
        expect(body.length).toBeGreaterThan(0);
      }),
      { numRuns: 200 },
    );
  });

  it('expireAlert: does not mutate the input alert', () => {
    fc.assert(
      fc.property(sentAtDate, tier, (sentAt, t) => {
        const alert = makeAlert('SENT', sentAt, t, nextSeq());
        const snapshot = { ...alert };

        expireAlert(alert, new Date(sentAt.getTime() + ALERT_EXPIRY_MS));

        // Every field of the input is unchanged, and a fresh alert is returned.
        expect(alert).toEqual(snapshot);
        expect(alert.state).toBe('SENT');
      }),
      { numRuns: 100 },
    );
  });

  it('expireAlert: throws for any non-SENT alert', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...NON_SENT_STATES),
        sentAtDate,
        tier,
        (state, sentAt, t) => {
          const alert = makeAlert(state, sentAt, t, nextSeq());
          expect(() => expireAlert(alert, new Date(sentAt.getTime()))).toThrow();
        },
      ),
      { numRuns: 100 },
    );
  });

  it('isDueForExpiry: true iff SENT and now >= sentAt + 15 minutes', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ALERT_STATES),
        sentAtDate,
        boundaryOffsetMs,
        tier,
        (state, sentAt, offset, t) => {
          const alert = makeAlert(state, sentAt, t, nextSeq());
          const now = new Date(sentAt.getTime() + ALERT_EXPIRY_MS + offset);

          // Independently derived expectation.
          const expected =
            state === 'SENT' &&
            now.getTime() >= sentAt.getTime() + ALERT_EXPIRY_MS;

          expect(isDueForExpiry(alert, now)).toBe(expected);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('isDueForExpiry: exactly on the 15-minute boundary is due for SENT alerts', () => {
    fc.assert(
      fc.property(sentAtDate, tier, (sentAt, t) => {
        const alert = makeAlert('SENT', sentAt, t, nextSeq());
        const onBoundary = new Date(sentAt.getTime() + ALERT_EXPIRY_MS);
        const justBefore = new Date(sentAt.getTime() + ALERT_EXPIRY_MS - 1);

        expect(isDueForExpiry(alert, onBoundary)).toBe(true);
        expect(isDueForExpiry(alert, justBefore)).toBe(false);
      }),
      { numRuns: 100 },
    );
  });

  it('isDueForExpiry: never due for non-SENT alerts regardless of now', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...NON_SENT_STATES),
        sentAtDate,
        boundaryOffsetMs,
        tier,
        (state, sentAt, offset, t) => {
          const alert = makeAlert(state, sentAt, t, nextSeq());
          const now = new Date(sentAt.getTime() + ALERT_EXPIRY_MS + offset);
          expect(isDueForExpiry(alert, now)).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });
});
