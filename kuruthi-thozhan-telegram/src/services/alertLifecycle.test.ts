/**
 * Unit tests for the fulfillment-stop and manual-close lifecycle behaviors
 * (task 15.5, Req 5.5, 5.6, 5.7).
 *
 * These are example-based unit tests covering specific shapes and edge cases of
 * `onFulfilled` and `manualClose`. The exhaustive property tests for Property 27
 * and Property 28 are separate tasks (15.6 / 15.7) and are not implemented here.
 */

import { describe, expect, it } from 'vitest';

import type {
  Alert,
  AlertId,
  BloodRequest,
  DonorId,
  HospitalId,
  RequestId,
} from '../domain/entities.js';
import type { AlertState } from '../domain/types.js';

import { manualClose, onFulfilled } from './alertLifecycle.js';

const REQ_ID = 'req-1' as RequestId;
const OTHER_REQ_ID = 'req-2' as RequestId;

function makeRequest(overrides: Partial<BloodRequest> = {}): BloodRequest {
  return {
    id: REQ_ID,
    hospitalId: 'hosp-1' as HospitalId,
    bloodType: 'O_NEG',
    unitsNeeded: 2,
    urgency: 'critical',
    hospitalLocation: { lat: 13.08, lng: 80.27 },
    matchPreference: 'EXACT_AND_COMPATIBLE',
    status: 'OPEN',
    currentRadiusKm: 10,
    createdAt: new Date('2024-01-01T00:00:00Z'),
    ...overrides,
  };
}

let alertSeq = 0;
function makeAlert(state: AlertState, requestId: RequestId = REQ_ID): Alert {
  alertSeq += 1;
  return {
    id: `alert-${alertSeq}` as AlertId,
    requestId,
    donorId: `donor-${alertSeq}` as DonorId,
    tier: 'EXACT',
    state,
    sentAt: new Date('2024-01-01T00:05:00Z'),
  };
}

describe('onFulfilled', () => {
  it('throws when the request is not yet fulfilled', () => {
    const request = makeRequest({ unitsNeeded: 2 });
    const alerts: Alert[] = [makeAlert('ACCEPTED'), makeAlert('SENT')];

    expect(() => onFulfilled(request, alerts)).toThrow(/not fulfilled/);
  });

  it('supersedes still-pending alerts and notifies those donors when fulfilled', () => {
    const request = makeRequest({ unitsNeeded: 1 });
    const accepted = makeAlert('ACCEPTED');
    const pendingA = makeAlert('SENT');
    const pendingB = makeAlert('SENT');

    const result = onFulfilled(request, [accepted, pendingA, pendingB]);

    // Both SENT alerts are superseded; accepted alert is unchanged.
    expect(result.supersededAlerts).toHaveLength(2);
    expect(result.supersededAlerts.every((a) => a.state === 'SUPERSEDED')).toBe(
      true,
    );

    const byId = new Map(result.alerts.map((a) => [a.id, a]));
    expect(byId.get(accepted.id)?.state).toBe('ACCEPTED');
    expect(byId.get(pendingA.id)?.state).toBe('SUPERSEDED');
    expect(byId.get(pendingB.id)?.state).toBe('SUPERSEDED');

    // One "fulfilled" notification per superseded donor.
    expect(result.notifications).toHaveLength(2);
    expect(result.notifications.map((n) => n.donorId).sort()).toEqual(
      [pendingA.donorId, pendingB.donorId].sort(),
    );
    for (const n of result.notifications) {
      expect(n.message.title).toMatch(/fulfilled/i);
    }
  });

  it('treats the exact unit boundary as fulfilled', () => {
    const request = makeRequest({ unitsNeeded: 2 });
    const alerts: Alert[] = [
      makeAlert('ACCEPTED'),
      makeAlert('ACCEPTED'),
      makeAlert('SENT'),
    ];

    const result = onFulfilled(request, alerts);

    expect(result.supersededAlerts).toHaveLength(1);
    expect(result.notifications).toHaveLength(1);
  });

  it('leaves non-SENT alerts and other requests untouched', () => {
    const request = makeRequest({ unitsNeeded: 1 });
    const accepted = makeAlert('ACCEPTED');
    const declined = makeAlert('DECLINED');
    const expired = makeAlert('EXPIRED');
    const otherPending = makeAlert('SENT', OTHER_REQ_ID);

    const result = onFulfilled(request, [
      accepted,
      declined,
      expired,
      otherPending,
    ]);

    expect(result.supersededAlerts).toHaveLength(0);
    expect(result.notifications).toHaveLength(0);

    const byId = new Map(result.alerts.map((a) => [a.id, a]));
    expect(byId.get(declined.id)?.state).toBe('DECLINED');
    expect(byId.get(expired.id)?.state).toBe('EXPIRED');
    expect(byId.get(otherPending.id)?.state).toBe('SENT');
  });

  it('does not mutate the input alerts', () => {
    const request = makeRequest({ unitsNeeded: 1 });
    const pending = makeAlert('SENT');
    const alerts: Alert[] = [makeAlert('ACCEPTED'), pending];

    onFulfilled(request, alerts);

    expect(pending.state).toBe('SENT');
  });
});

describe('manualClose', () => {
  it('throws when the request is already CLOSED', () => {
    const request = makeRequest({ status: 'CLOSED' });

    expect(() => manualClose(request, [])).toThrow(/already CLOSED/);
  });

  it('transitions the request to CLOSED', () => {
    const request = makeRequest({ status: 'OPEN' });

    const result = manualClose(request, []);

    expect(result.request.status).toBe('CLOSED');
  });

  it('notifies accepted-but-not-arrived donors and halts unresponded alerts', () => {
    const request = makeRequest({ status: 'PARTIALLY_FULFILLED' });
    const accepted = makeAlert('ACCEPTED');
    const pending = makeAlert('SENT');

    const result = manualClose(request, [accepted, pending]);

    // Accepted donor is notified; the accepted alert keeps its state.
    expect(result.notifications).toHaveLength(1);
    expect(result.notifications[0]?.donorId).toBe(accepted.donorId);
    expect(result.notifications[0]?.message.title).toMatch(/closed/i);

    // Unresponded (SENT) alert is silently superseded — no notification.
    expect(result.supersededAlerts).toHaveLength(1);
    expect(result.supersededAlerts[0]?.id).toBe(pending.id);

    const byId = new Map(result.alerts.map((a) => [a.id, a]));
    expect(byId.get(accepted.id)?.state).toBe('ACCEPTED');
    expect(byId.get(pending.id)?.state).toBe('SUPERSEDED');
  });

  it('leaves declined/expired alerts and other requests untouched', () => {
    const request = makeRequest({ status: 'OPEN' });
    const declined = makeAlert('DECLINED');
    const expired = makeAlert('EXPIRED');
    const otherPending = makeAlert('SENT', OTHER_REQ_ID);

    const result = manualClose(request, [declined, expired, otherPending]);

    expect(result.notifications).toHaveLength(0);
    expect(result.supersededAlerts).toHaveLength(0);

    const byId = new Map(result.alerts.map((a) => [a.id, a]));
    expect(byId.get(declined.id)?.state).toBe('DECLINED');
    expect(byId.get(expired.id)?.state).toBe('EXPIRED');
    expect(byId.get(otherPending.id)?.state).toBe('SENT');
  });

  it('does not mutate the input request or alerts', () => {
    const request = makeRequest({ status: 'OPEN' });
    const pending = makeAlert('SENT');

    manualClose(request, [pending]);

    expect(request.status).toBe('OPEN');
    expect(pending.state).toBe('SENT');
  });
});
