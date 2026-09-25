/**
 * Unit tests for the request tracking status aggregation (task 16.1, Req 8.1).
 *
 * These are example-based unit tests covering specific shapes and edge cases.
 * The exhaustive property test for the aggregation invariant (Property 38) is a
 * separate task (16.2) and is not implemented here.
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

import { onAccept, onDecline, onExpire, status } from './tracking.js';

const REQ_ID = 'req-1' as RequestId;
const OTHER_REQ_ID = 'req-2' as RequestId;

function makeRequest(id: RequestId = REQ_ID): BloodRequest {
  return {
    id,
    hospitalId: 'hosp-1' as HospitalId,
    bloodType: 'O_NEG',
    unitsNeeded: 3,
    urgency: 'critical',
    hospitalLocation: { lat: 13.08, lng: 80.27 },
    matchPreference: 'EXACT_AND_COMPATIBLE',
    status: 'OPEN',
    currentRadiusKm: 10,
    createdAt: new Date('2024-01-01T00:00:00Z'),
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

describe('status', () => {
  it('returns all-zero counts for a request with no alerts', () => {
    expect(status(makeRequest(), [])).toEqual({
      sent: 0,
      accepted: 0,
      declined: 0,
      expired: 0,
      pending: 0,
      superseded: 0,
    });
  });

  it('counts each alert state correctly', () => {
    const alerts: Alert[] = [
      makeAlert('SENT'),
      makeAlert('SENT'),
      makeAlert('ACCEPTED'),
      makeAlert('DECLINED'),
      makeAlert('DECLINED'),
      makeAlert('EXPIRED'),
      makeAlert('SUPERSEDED'),
    ];

    const counts = status(makeRequest(), alerts);

    expect(counts).toEqual({
      sent: 6, // pending(2) + accepted(1) + declined(2) + expired(1), excludes superseded
      accepted: 1,
      declined: 2,
      expired: 1,
      pending: 2,
      superseded: 1,
    });
  });

  it('satisfies the invariant pending = sent - (accepted + declined + expired)', () => {
    const alerts: Alert[] = [
      makeAlert('SENT'),
      makeAlert('ACCEPTED'),
      makeAlert('ACCEPTED'),
      makeAlert('EXPIRED'),
      makeAlert('SUPERSEDED'),
      makeAlert('SUPERSEDED'),
    ];

    const { sent, accepted, declined, expired, pending } = status(
      makeRequest(),
      alerts,
    );

    expect(pending).toBe(sent - (accepted + declined + expired));
  });

  it('excludes superseded alerts from the sent total', () => {
    const alerts: Alert[] = [
      makeAlert('SENT'),
      makeAlert('SUPERSEDED'),
      makeAlert('SUPERSEDED'),
    ];

    const counts = status(makeRequest(), alerts);

    expect(counts.sent).toBe(1);
    expect(counts.superseded).toBe(2);
  });

  it('ignores alerts belonging to other requests', () => {
    const alerts: Alert[] = [
      makeAlert('SENT'),
      makeAlert('ACCEPTED'),
      makeAlert('ACCEPTED', OTHER_REQ_ID),
      makeAlert('DECLINED', OTHER_REQ_ID),
    ];

    const counts = status(makeRequest(), alerts);

    expect(counts).toEqual({
      sent: 2,
      accepted: 1,
      declined: 0,
      expired: 0,
      pending: 1,
      superseded: 0,
    });
  });
});

function makeRequestWith(
  overrides: Partial<BloodRequest> = {},
): BloodRequest {
  return { ...makeRequest(), ...overrides };
}

describe('onAccept', () => {
  it('marks the request FULFILLED when accepted reaches required units', () => {
    const request = makeRequestWith({ unitsNeeded: 2, status: 'OPEN' });
    const alerts: Alert[] = [
      makeAlert('ACCEPTED'),
      makeAlert('ACCEPTED'),
      makeAlert('SENT'),
    ];

    const result = onAccept(request, alerts);

    expect(result.fulfilled).toBe(true);
    expect(result.statusChanged).toBe(true);
    expect(result.request.status).toBe('FULFILLED');
    expect(result.counts.accepted).toBe(2);
    expect(result.hospitalNotification).toBeDefined();
  });

  it('marks the request PARTIALLY_FULFILLED when some but not all units accepted', () => {
    const request = makeRequestWith({ unitsNeeded: 3, status: 'OPEN' });
    const alerts: Alert[] = [makeAlert('ACCEPTED'), makeAlert('SENT')];

    const result = onAccept(request, alerts);

    expect(result.fulfilled).toBe(false);
    expect(result.request.status).toBe('PARTIALLY_FULFILLED');
    expect(result.hospitalNotification).toBeUndefined();
  });

  it('fulfils when accepted exceeds required units', () => {
    const request = makeRequestWith({ unitsNeeded: 1, status: 'OPEN' });
    const alerts: Alert[] = [makeAlert('ACCEPTED'), makeAlert('ACCEPTED')];

    const result = onAccept(request, alerts);

    expect(result.fulfilled).toBe(true);
    expect(result.request.status).toBe('FULFILLED');
  });

  it('does not emit a second fulfillment notification when already FULFILLED', () => {
    const request = makeRequestWith({ unitsNeeded: 1, status: 'FULFILLED' });
    const alerts: Alert[] = [makeAlert('ACCEPTED')];

    const result = onAccept(request, alerts);

    expect(result.fulfilled).toBe(true);
    expect(result.statusChanged).toBe(false);
    expect(result.request).toBe(request);
    expect(result.hospitalNotification).toBeUndefined();
  });

  it('does not mutate the input request', () => {
    const request = makeRequestWith({ unitsNeeded: 1, status: 'OPEN' });
    const alerts: Alert[] = [makeAlert('ACCEPTED')];

    onAccept(request, alerts);

    expect(request.status).toBe('OPEN');
  });
});

describe('onDecline / onExpire', () => {
  it('keeps the request OPEN on a decline with no acceptances', () => {
    const request = makeRequestWith({ unitsNeeded: 2, status: 'OPEN' });
    const alerts: Alert[] = [makeAlert('DECLINED'), makeAlert('SENT')];

    const result = onDecline(request, alerts);

    expect(result.fulfilled).toBe(false);
    expect(result.request.status).toBe('OPEN');
    expect(result.statusChanged).toBe(false);
    expect(result.hospitalNotification).toBeUndefined();
  });

  it('keeps the request PARTIALLY_FULFILLED on an expiry when some accepted', () => {
    const request = makeRequestWith({ unitsNeeded: 3, status: 'PARTIALLY_FULFILLED' });
    const alerts: Alert[] = [makeAlert('ACCEPTED'), makeAlert('EXPIRED')];

    const result = onExpire(request, alerts);

    expect(result.fulfilled).toBe(false);
    expect(result.request.status).toBe('PARTIALLY_FULFILLED');
    expect(result.counts.expired).toBe(1);
  });

  it('does not revert a terminal CLOSED request', () => {
    const request = makeRequestWith({ unitsNeeded: 2, status: 'CLOSED' });
    const alerts: Alert[] = [makeAlert('ACCEPTED')];

    const result = onDecline(request, alerts);

    expect(result.request.status).toBe('CLOSED');
    expect(result.statusChanged).toBe(false);
  });
});
