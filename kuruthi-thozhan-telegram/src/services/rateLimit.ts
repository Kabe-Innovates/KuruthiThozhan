/**
 * Rate limit & abuse prevention service for KuruthiThozhan.
 *
 * Responsibilities (design "Rate Limit & Abuse Prevention Service"):
 *  - Open-request limit: ≤ 10 open/unfulfilled requests per hospital
 *    (Req 9.1, 9.3) — implemented here (task 11.1).
 *  - Per-donor rolling 24h alert cap (`donorAlertCount24h` /
 *    `donorUnderAlertCap`, ≤ 3 per rolling 24h, Req 9.2) — implemented here
 *    (task 11.3).
 *  - (Later, task 11.5) legitimacy reporting, suspension, and review-flag
 *    thresholds (`recordLegitimacyReport`, `evaluateSuspension`, Req 9.4, 9.6).
 *
 * This task (11.1) implements only the open-request limit: two pure functions
 * that count a hospital's open/unfulfilled requests and decide whether a new
 * request may be created. Both are deterministic and side-effect free; later
 * tasks extend this module with the per-donor alert cap and legitimacy-driven
 * suspension logic described above.
 */

import type { Alert, BloodRequest, DonorProfile, Hospital } from '../domain/entities.js';
import type { RequestStatus } from '../domain/types.js';

/**
 * Maximum number of {@link BloodRequest}s a single {@link Hospital} may have in
 * an open or unfulfilled state at any time (Req 9.1, 9.3).
 */
export const MAX_OPEN_REQUESTS = 10;

/**
 * Maximum number of {@link Alert}s that may be sent to any single
 * {@link DonorProfile} within any rolling 24-hour window (Req 9.2).
 */
export const MAX_ALERTS_PER_24H = 3;

/** Length of the rolling alert-cap window in milliseconds (24 hours, Req 9.2). */
const ALERT_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Request statuses that count as "open or unfulfilled" for the purposes of the
 * open-request limit (Req 9.1): a request actively seeking donors. `OPEN` and
 * `PARTIALLY_FULFILLED` are open/unfulfilled; `FULFILLED`, `EXPIRED`, and
 * `CLOSED` are terminal and do not count toward the limit.
 */
const OPEN_REQUEST_STATUSES: ReadonlySet<RequestStatus> = new Set<RequestStatus>([
  'OPEN',
  'PARTIALLY_FULFILLED',
  'STANDBY',
]);

/**
 * Count of a hospital's requests that are currently in an open or unfulfilled
 * state (Req 9.1).
 *
 * Only requests whose {@link BloodRequest.hospitalId} matches the given
 * hospital and whose status is `OPEN` or `PARTIALLY_FULFILLED` are counted;
 * terminal requests (`FULFILLED`, `EXPIRED`, `CLOSED`) and requests belonging
 * to other hospitals are excluded.
 *
 * @param hospital - the hospital whose open requests are counted
 * @param requests - the collection of requests to count from
 * @returns the number of open/unfulfilled requests for `hospital`
 */
export function openRequestCount(
  hospital: Hospital,
  requests: readonly BloodRequest[],
): number {
  let count = 0;
  for (const request of requests) {
    if (
      request.hospitalId === hospital.id &&
      OPEN_REQUEST_STATUSES.has(request.status)
    ) {
      count += 1;
    }
  }
  return count;
}

/**
 * Whether a hospital may create a new blood request without exceeding the
 * open-request limit (Req 9.1, 9.3, Property 42).
 *
 * Returns `true` iff the hospital currently has fewer than
 * {@link MAX_OPEN_REQUESTS} (10) open/unfulfilled requests. When this returns
 * `false`, callers (the request service) must reject the creation with the
 * active-request-limit message rather than broadcasting (Req 9.3).
 *
 * @param hospital - the hospital attempting to create a request
 * @param requests - the collection of existing requests
 * @returns `true` iff a new request can be created within the limit
 */
export function canCreateRequest(
  hospital: Hospital,
  requests: readonly BloodRequest[],
): boolean {
  return openRequestCount(hospital, requests) < MAX_OPEN_REQUESTS;
}

/**
 * Count of {@link Alert}s sent to a donor within the rolling 24-hour window
 * ending at `now` (Req 9.2).
 *
 * Only alerts whose {@link Alert.donorId} matches the given donor and whose
 * {@link Alert.sentAt} falls inside the window are counted. The window is the
 * half-open interval `(now - 24h, now]`: an alert counts iff
 * `now - 24h < sentAt <= now`. The lower bound is exclusive (an alert sent
 * exactly 24h ago has just aged out) and the upper bound is inclusive (an alert
 * sent at `now` counts). Alerts in the future (`sentAt > now`) and alerts for
 * other donors are excluded.
 *
 * @param donor - the donor whose recent alerts are counted
 * @param alerts - the collection of alerts to count from
 * @param now - the end of the rolling 24-hour window
 * @returns the number of alerts sent to `donor` within `(now - 24h, now]`
 */
export function donorAlertCount24h(
  donor: DonorProfile,
  alerts: readonly Alert[],
  now: Date,
): number {
  const windowStart = now.getTime() - ALERT_WINDOW_MS;
  const windowEnd = now.getTime();
  let count = 0;
  for (const alert of alerts) {
    if (alert.donorId !== donor.id) {
      continue;
    }
    const sentAt = alert.sentAt.getTime();
    if (sentAt > windowStart && sentAt <= windowEnd) {
      count += 1;
    }
  }
  return count;
}

/**
 * Whether a donor may be sent another alert without exceeding the per-donor
 * rolling 24-hour cap (Req 9.2, Property 43).
 *
 * Returns `true` iff the donor has received fewer than
 * {@link MAX_ALERTS_PER_24H} (3) alerts within the rolling window
 * `(now - 24h, now]`. When this returns `false` the donor is over the cap and
 * must be skipped for the current broadcast — a normal suppression, not an
 * error surfaced to the hospital (design "Donor over alert cap").
 *
 * @param donor - the donor being considered for an alert
 * @param alerts - the collection of existing alerts
 * @param now - the end of the rolling 24-hour window
 * @returns `true` iff another alert may be sent within the cap
 */
export function donorUnderAlertCap(
  donor: DonorProfile,
  alerts: readonly Alert[],
  now: Date,
): boolean {
  return donorAlertCount24h(donor, alerts, now) < MAX_ALERTS_PER_24H;
}

// ---------------------------------------------------------------------------
// Legitimacy reporting, suspension, and review-flag (task 11.5, Req 9.4, 9.6)
// ---------------------------------------------------------------------------

import type { LegitimacyReport, RequestId } from '../domain/entities.js';
import type { OutboundMessage } from '../adapters/port.js';

/** Rolling window for suspension evaluation: 7 days in milliseconds (Req 9.4). */
const SUSPENSION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Distinct-donor-report threshold that triggers a suspension (Req 9.4). */
export const SUSPENSION_THRESHOLD = 5;

/** Rolling window for review-flag evaluation: 30 days in milliseconds (Req 9.6). */
const REVIEW_FLAG_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** Report count threshold that triggers an admin review-flag (Req 9.6). */
export const REVIEW_FLAG_THRESHOLD = 3;

/**
 * Add a donor legitimacy report for a hospital and return the updated report
 * list (Req 9.5). Pure function — no I/O performed.
 *
 * @param existing  - the hospital's existing legitimacy-report history
 * @param report    - the new report to add
 * @returns the updated report list with the new entry appended
 */
export function recordLegitimacyReport(
  existing: readonly LegitimacyReport[],
  report: LegitimacyReport,
): readonly LegitimacyReport[] {
  return [...existing, report];
}

/**
 * Outcome of {@link evaluateSuspension} — what action, if any, should be taken
 * after a new legitimacy report is filed.
 *
 * - `'none'`        — no threshold crossed; no action needed.
 * - `'review_flag'` — the 3-report/30-day threshold was crossed; flag for admin
 *   review (Req 9.6, Property 45).
 * - `'suspended'`   — the 5-distinct-donor/7-day threshold was crossed; suspend
 *   the hospital, cancel open requests, notify admin (Req 9.4, Property 44).
 */
export type SuspensionDecision = 'none' | 'review_flag' | 'suspended';

/**
 * Result of {@link evaluateSuspension} when action is required. Carries the
 * decision plus the pure side-effects the impure caller must apply:
 * the updated (suspended) hospital, the cancelled request ids, and the admin
 * notification.
 */
export interface SuspensionOutcome {
  readonly decision: SuspensionDecision;
  /**
   * When `decision === 'suspended'`: the hospital updated with `suspended: true`.
   * Absent for other decisions.
   */
  readonly suspendedHospital?: Hospital;
  /**
   * When `decision === 'suspended'`: the ids of open requests that must be
   * cancelled (Req 9.4). Absent for other decisions.
   */
  readonly cancelledRequestIds?: readonly RequestId[];
  /**
   * When `decision === 'suspended'` or `'review_flag'`: the message to deliver
   * to the system administrator (Req 9.4, 9.6).
   */
  readonly adminNotification?: OutboundMessage;
}

/**
 * Evaluate whether a hospital should be suspended or flagged for review based
 * on its rolling-window legitimacy-report counts (Req 9.4, 9.6, Properties 44
 * and 45). Pure function — all I/O is left to the caller.
 *
 * Suspension (Property 44, Req 9.4):
 *   - If ≥ {@link SUSPENSION_THRESHOLD} (5) **distinct donors** have filed
 *     reports against this hospital within a rolling 7-day window ending at
 *     `now`, the hospital is suspended.
 *   - On suspension: open requests (`OPEN` / `PARTIALLY_FULFILLED`) are
 *     cancelled; admin is notified.
 *   - Suspension takes precedence over the review-flag check.
 *
 * Review flag (Property 45, Req 9.6):
 *   - If ≥ {@link REVIEW_FLAG_THRESHOLD} (3) **total reports** (any donor)
 *     exist within a rolling 30-day window and the hospital is not already
 *     being suspended, the hospital is flagged for admin review.
 *
 * @param hospital  - the hospital whose status is being evaluated
 * @param reports   - the hospital's complete legitimacy-report history
 * @param requests  - the hospital's blood requests (for cancel-on-suspend)
 * @param now       - the reference time for rolling-window evaluation
 * @returns a {@link SuspensionOutcome} describing the action and its pure effects
 */
export function evaluateSuspension(
  hospital: Hospital,
  reports: readonly LegitimacyReport[],
  requests: readonly BloodRequest[],
  now: Date,
): SuspensionOutcome {
  // Only consider reports against this hospital.
  const ownReports = reports.filter((r) => r.hospitalId === hospital.id);

  // --- Suspension check (7-day rolling window, distinct donors) ---
  const windowStart7 = now.getTime() - SUSPENSION_WINDOW_MS;
  const recentReports7 = ownReports.filter(
    (r) => r.createdAt.getTime() > windowStart7,
  );
  const distinctDonors = new Set(recentReports7.map((r) => r.donorId));

  if (distinctDonors.size >= SUSPENSION_THRESHOLD && !hospital.suspended) {
    const suspendedHospital: Hospital = { ...hospital, suspended: true };

    const cancelledRequestIds = requests
      .filter(
        (req) =>
          req.hospitalId === hospital.id &&
          (req.status === 'OPEN' || req.status === 'PARTIALLY_FULFILLED'),
      )
      .map((req) => req.id);

    const adminNotification: OutboundMessage = {
      title: 'Hospital account suspended',
      body:
        `Hospital "${hospital.name}" (id: ${hospital.id}) has been automatically ` +
        `suspended. ${distinctDonors.size} distinct donors filed legitimacy reports ` +
        `within the past 7 days (threshold: ${SUSPENSION_THRESHOLD}). ` +
        `${cancelledRequestIds.length} open request(s) have been cancelled.`,
    };

    return {
      decision: 'suspended',
      suspendedHospital,
      cancelledRequestIds,
      adminNotification,
    };
  }

  // --- Review-flag check (30-day rolling window, any reports) ---
  const windowStart30 = now.getTime() - REVIEW_FLAG_WINDOW_MS;
  const recentReports30 = ownReports.filter(
    (r) => r.createdAt.getTime() > windowStart30,
  );

  if (recentReports30.length >= REVIEW_FLAG_THRESHOLD) {
    const adminNotification: OutboundMessage = {
      title: 'Hospital flagged for review',
      body:
        `Hospital "${hospital.name}" (id: ${hospital.id}) has been flagged for ` +
        `administrator review. ${recentReports30.length} legitimacy reports were ` +
        `filed within the past 30 days (threshold: ${REVIEW_FLAG_THRESHOLD}).`,
    };

    return { decision: 'review_flag', adminNotification };
  }

  return { decision: 'none' };
}
