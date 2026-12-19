/**
 * Request tracking service for KuruthiThozhan.
 *
 * Responsibilities (design "Request Tracking Service"):
 *  - Real-time status aggregation: counts of alerts sent / accepted / declined /
 *    expired / pending for a request (Req 8.1) — implemented here (task 16.1).
 *  - Response updates and fulfillment transition (`onAccept`, `onDecline`,
 *    `onExpire`) marking a request FULFILLED when the accepted count reaches the
 *    required unit count (Req 8.2, 8.3, 8.5) — implemented here (task 16.3).
 *  - (Later, task 16.5) request history window (`history`).
 *  - (Later, task 16.7) escalation schedule (`escalationTick`).
 *
 * This task (16.1) implements only the pure status-aggregation function. It is
 * deterministic and side-effect free: given a request and the alerts dispatched
 * for it, it returns the per-state counts the hospital sees in its status view.
 * Later tasks extend this module with the impure update/notification operations
 * described above.
 *
 * SUPERSEDED-alert handling (design "Value Types": `AlertState` includes
 * `SUPERSEDED`):
 *   A SENT alert may later be superseded (e.g. re-dispatched). The acceptance
 *   criterion (Req 8.1) enumerates exactly five tracked counts — sent,
 *   accepted, declined, expired, pending — and the invariant that must always
 *   hold is:
 *
 *       pending = sent − (accepted + declined + expired)
 *
 *   To keep that invariant exact, `sent` counts every alert for the request
 *   that is NOT in the SUPERSEDED state, and `pending` counts the alerts still
 *   in the SENT state awaiting a response. Equivalently:
 *
 *       sent = pending + accepted + declined + expired
 *
 *   Superseded alerts are therefore excluded from `sent` and surfaced
 *   separately as `superseded` for transparency; they never participate in the
 *   tracked invariant (Property 38).
 */

import { renderBloodType } from '../domain/bloodType.js';
import type { Alert } from '../domain/entities.js';
import type { BloodRequest } from '../domain/entities.js';
import type { RequestStatus } from '../domain/types.js';
import type { OutboundMessage } from '../adapters/port.js';

/**
 * Per-state alert counts for a single {@link BloodRequest}, as shown in the
 * hospital's status view (Req 8.1).
 *
 * The five tracked counts always satisfy the invariant (Property 38):
 *
 *     pending = sent − (accepted + declined + expired)
 *
 * `superseded` is reported separately and is excluded from `sent`, so it does
 * not affect the invariant.
 */
export interface RequestStatusCounts {
  /**
   * Alerts dispatched for the request that are still counted toward tracking —
   * i.e. every alert except those in the SUPERSEDED state. Equals
   * `pending + accepted + declined + expired`.
   */
  readonly sent: number;
  /** Alerts the donor accepted (state ACCEPTED). */
  readonly accepted: number;
  /** Alerts the donor declined (state DECLINED). */
  readonly declined: number;
  /** Alerts that expired without a response (state EXPIRED). */
  readonly expired: number;
  /** Alerts still awaiting a response (state SENT). */
  readonly pending: number;
  /**
   * Alerts that were superseded (state SUPERSEDED). Reported for transparency;
   * excluded from `sent` so the tracked invariant holds exactly.
   */
  readonly superseded: number;
}

/**
 * Aggregates the per-state alert counts for a blood request (Req 8.1,
 * Property 38).
 *
 * Only alerts belonging to `request` (matched by `requestId`) are counted, so
 * the caller may pass a broader alert collection without affecting the result.
 * The function is pure: it never mutates its inputs.
 *
 * The returned counts always satisfy the invariant
 * `pending = sent − (accepted + declined + expired)` because `sent` is computed
 * as the sum of the terminal counts plus `pending` (i.e. all non-superseded
 * alerts for the request).
 *
 * @param request - the blood request whose alerts are being aggregated
 * @param alerts - alerts to consider; entries for other requests are ignored
 * @returns the per-state {@link RequestStatusCounts} for `request`
 */
export function status(
  request: BloodRequest,
  alerts: readonly Alert[],
): RequestStatusCounts {
  let accepted = 0;
  let declined = 0;
  let expired = 0;
  let pending = 0;
  let superseded = 0;

  for (const alert of alerts) {
    if (alert.requestId !== request.id) {
      continue;
    }
    switch (alert.state) {
      case 'ACCEPTED':
        accepted += 1;
        break;
      case 'DECLINED':
        declined += 1;
        break;
      case 'EXPIRED':
        expired += 1;
        break;
      case 'SENT':
        pending += 1;
        break;
      case 'SUPERSEDED':
        superseded += 1;
        break;
    }
  }

  // `sent` excludes superseded alerts so the tracked invariant holds exactly:
  //   pending = sent − (accepted + declined + expired)
  const sent = pending + accepted + declined + expired;

  return { sent, accepted, declined, expired, pending, superseded };
}

/* -------------------------------------------------------------------------- *
 * Task 16.3 — response updates and fulfillment transition (Req 8.2, 8.3, 8.5)
 * -------------------------------------------------------------------------- */

/**
 * SLA budget for reflecting a donor **acceptance** in the status view (Req 8.2):
 * the status must update within 5 seconds. Timing is a delivery concern handled
 * by the impure dispatch/scheduler layer; the functions below model only the
 * pure state transition. This constant documents the expectation so callers can
 * enforce it.
 */
export const ACCEPT_STATUS_SLA_MS = 5_000;

/**
 * SLA budget for reflecting a donor **decline** or an alert **expiry** in the
 * status view (Req 8.3): the status must update within 30 seconds. As with
 * {@link ACCEPT_STATUS_SLA_MS}, this is a delivery concern; the transition here
 * is pure.
 */
export const RESPONSE_STATUS_SLA_MS = 30_000;

/**
 * SLA budget for notifying the hospital once a request becomes FULFILLED
 * (Req 8.5): the hospital must be notified within 60 seconds. The fulfillment
 * notification is produced synchronously here; this constant documents the
 * window within which the caller must deliver it.
 */
export const FULFILLMENT_NOTIFY_SLA_MS = 60_000;

/**
 * Result of applying a donor response (accept / decline / expire) to a request.
 *
 * Pure value object: the caller applies {@link request} (persisting the possibly
 * updated status), refreshes the hospital's view with {@link counts}, and — when
 * {@link fulfilled} just became true — delivers {@link hospitalNotification}
 * within the {@link FULFILLMENT_NOTIFY_SLA_MS} window (Req 8.5).
 */
export interface TrackingUpdate {
  /**
   * The request with its status recomputed from the latest alert counts. A new
   * object is returned only when the status actually changes; otherwise the
   * original `request` reference is returned unchanged.
   */
  readonly request: BloodRequest;
  /** The freshly aggregated per-state counts (see {@link status}). */
  readonly counts: RequestStatusCounts;
  /** Whether the request status is FULFILLED after this update (Req 8.5). */
  readonly fulfilled: boolean;
  /** Whether this update changed the request status. */
  readonly statusChanged: boolean;
  /**
   * Hospital-facing notification, present only on the transition INTO the
   * FULFILLED state (Req 8.5). Absent for all other updates.
   */
  readonly hospitalNotification?: OutboundMessage;
}

/**
 * Statuses from which a request can no longer transition automatically. Once a
 * request is FULFILLED, EXPIRED, or CLOSED its outcome is fixed, so a late
 * accept/decline/expire never re-opens or re-fulfils it.
 */
const TERMINAL_STATUSES: ReadonlySet<RequestStatus> = new Set<RequestStatus>([
  'FULFILLED',
  'EXPIRED',
  'CLOSED',
]);

/**
 * Compute the request status implied by the accepted count and the required
 * unit count (Req 8.5, Property 40):
 *
 *   - `accepted >= unitsNeeded`  → FULFILLED
 *   - `0 < accepted < unitsNeeded` → PARTIALLY_FULFILLED
 *   - `accepted === 0`           → OPEN
 *
 * Terminal statuses (FULFILLED / EXPIRED / CLOSED) are preserved unchanged: a
 * fulfilled request stays fulfilled, and an expired or manually-closed request
 * is never reverted by a subsequently-processed response.
 */
function nextStatus(
  current: RequestStatus,
  accepted: number,
  unitsNeeded: number,
): RequestStatus {
  if (TERMINAL_STATUSES.has(current)) {
    return current;
  }
  if (accepted >= unitsNeeded) {
    return 'FULFILLED';
  }
  if (accepted > 0) {
    return 'PARTIALLY_FULFILLED';
  }
  return 'OPEN';
}

/**
 * Build the hospital-facing fulfillment notification emitted when a request
 * reaches FULFILLED (Req 8.5).
 */
function fulfillmentNotification(
  request: BloodRequest,
  counts: RequestStatusCounts,
): OutboundMessage {
  const units = request.unitsNeeded;
  return {
    title: 'Request fulfilled',
    body:
      `Your ${renderBloodType(request.bloodType)} blood request has been fulfilled: ` +
      `${counts.accepted} of ${units} required unit${units === 1 ? '' : 's'} ` +
      `accepted. No further alerts will be sent for this request.`,
  };
}

/**
 * Apply the latest alert counts to a request, recomputing its status and
 * producing a fulfillment notification on the transition into FULFILLED.
 *
 * Shared, pure core of {@link onAccept}, {@link onDecline}, and {@link onExpire}.
 * It does not mutate `request`; when the status is unchanged the original
 * reference is returned.
 */
function applyCounts(
  request: BloodRequest,
  alerts: readonly Alert[],
): TrackingUpdate {
  const counts = status(request, alerts);
  const newStatus = nextStatus(request.status, counts.accepted, request.unitsNeeded);
  const statusChanged = newStatus !== request.status;
  const updatedRequest: BloodRequest = statusChanged
    ? { ...request, status: newStatus }
    : request;
  const fulfilled = newStatus === 'FULFILLED';
  const becameFulfilled = fulfilled && statusChanged;

  return {
    request: updatedRequest,
    counts,
    fulfilled,
    statusChanged,
    ...(becameFulfilled
      ? { hospitalNotification: fulfillmentNotification(updatedRequest, counts) }
      : {}),
  };
}

/**
 * Update tracking after a donor **accepts** an alert (Req 8.2, 8.5,
 * Property 40).
 *
 * Recomputes the per-state counts and the request status. When the accepted
 * count reaches the required unit count the request transitions to FULFILLED
 * and a hospital notification is returned (to be delivered within
 * {@link FULFILLMENT_NOTIFY_SLA_MS}, Req 8.5). The status-view refresh itself is
 * expected within {@link ACCEPT_STATUS_SLA_MS} (Req 8.2), a delivery concern.
 *
 * Pure: `request` and `alerts` are never mutated. Pass `alerts` already
 * reflecting the acceptance (the just-accepted alert in state `ACCEPTED`).
 *
 * @param request - the request whose tracking is being updated
 * @param alerts - all alerts for the request, with the latest states applied
 * @returns a {@link TrackingUpdate} with the (possibly FULFILLED) request,
 *   fresh counts, and a fulfillment notification when newly fulfilled
 */
export function onAccept(
  request: BloodRequest,
  alerts: readonly Alert[],
): TrackingUpdate {
  return applyCounts(request, alerts);
}

/**
 * Update tracking after a donor **declines** an alert (Req 8.3).
 *
 * Recomputes the per-state counts and the request status. A decline never
 * fulfils a request; the request stays OPEN (no acceptances) or
 * PARTIALLY_FULFILLED (some acceptances) so matching of other donors continues.
 * The status-view refresh is expected within {@link RESPONSE_STATUS_SLA_MS}
 * (Req 8.3), a delivery concern.
 *
 * Pure: inputs are never mutated. Pass `alerts` already reflecting the decline.
 *
 * @param request - the request whose tracking is being updated
 * @param alerts - all alerts for the request, with the latest states applied
 * @returns a {@link TrackingUpdate} with the recomputed request and counts
 */
export function onDecline(
  request: BloodRequest,
  alerts: readonly Alert[],
): TrackingUpdate {
  return applyCounts(request, alerts);
}

/**
 * Update tracking after an alert **expires** without a response (Req 8.3).
 *
 * Behaves like {@link onDecline} for tracking purposes: counts and status are
 * recomputed, an expiry never fulfils a request, and the status-view refresh is
 * expected within {@link RESPONSE_STATUS_SLA_MS} (Req 8.3).
 *
 * Pure: inputs are never mutated. Pass `alerts` already reflecting the expiry.
 *
 * @param request - the request whose tracking is being updated
 * @param alerts - all alerts for the request, with the latest states applied
 * @returns a {@link TrackingUpdate} with the recomputed request and counts
 */
export function onExpire(
  request: BloodRequest,
  alerts: readonly Alert[],
): TrackingUpdate {
  return applyCounts(request, alerts);
}

/** History window for completed requests (Req 8.4). */
export const HISTORY_WINDOW_DAYS = 7;

/**
 * Return active requests plus those completed/closed within the last 7 days.
 */
export function history(
  requests: readonly BloodRequest[],
  now: Date,
  windowDays: number = HISTORY_WINDOW_DAYS,
): BloodRequest[] {
  const cutoffMs = now.getTime() - windowDays * 24 * 60 * 60 * 1000;
  return requests.filter((req) => {
    if (
      req.status === 'PENDING_APPROVAL' ||
      req.status === 'OPEN' ||
      req.status === 'PARTIALLY_FULFILLED' ||
      req.status === 'STANDBY'
    ) {
      return true;
    }
    return req.createdAt.getTime() >= cutoffMs;
  });
}

export type EscalationLevel = 'none' | 'interim_1h' | 'escalate_2h';

/**
 * Determine whether an unfulfilled request is due for a 1-hour interim progress
 * update or a 2-hour escalation notice (Req 8.6, 8.7).
 */
export function evaluateEscalation(
  request: BloodRequest,
  now: Date,
  notified: ReadonlySet<EscalationLevel> = new Set(),
): EscalationLevel {
  if (
    request.status !== 'OPEN' &&
    request.status !== 'PARTIALLY_FULFILLED'
  ) {
    return 'none';
  }
  const ageMs = now.getTime() - request.createdAt.getTime();
  const oneHourMs = 60 * 60 * 1000;
  const twoHoursMs = 2 * oneHourMs;

  if (ageMs >= twoHoursMs && !notified.has('escalate_2h')) {
    return 'escalate_2h';
  }
  if (ageMs >= oneHourMs && !notified.has('interim_1h')) {
    return 'interim_1h';
  }
  return 'none';
}
