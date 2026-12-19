/**
 * Alert response & lifecycle service for KuruthiThozhan.
 *
 * Responsibilities (design "Alert / Broadcast Service"):
 *  - `recordResponse(alert, response, hospital)` — handle a donor's accept or
 *    decline of an alert (Req 5.2, 5.3, Properties 24 & 25) — implemented here
 *    (task 15.1).
 *  - `expireAlert(alert, now)` — transition an unanswered alert to EXPIRED
 *    (Req 5.4, Property 26) — implemented here (task 15.1).
 *  - `onFulfilled(request, alerts)` — once the required units are accepted, stop
 *    further alerting by superseding still-pending alerts and notify the
 *    remaining donors that the request is fulfilled (Req 5.5, Property 27) —
 *    implemented here (task 15.5).
 *  - `manualClose(request, alerts)` — a hospital closes a request: transition it
 *    to CLOSED, notify accepted-but-not-arrived donors, and halt unresponded
 *    alerts (Req 5.6, 5.7, Property 28) — implemented here (task 15.5).
 *  - (Later, task 15.8) delivery retry / failover lives in `delivery.ts`.
 *
 * Design principle: every function in this module is **pure**. They never
 * mutate their inputs and perform no I/O. Instead they return a fresh {@link Alert}
 * in its new state together with the user-facing {@link OutboundMessage}s that
 * the impure dispatch layer should emit. This keeps the lifecycle logic
 * deterministic and trivially testable, and lets the orchestrator decide how
 * and when messages are actually delivered.
 *
 * Donor identity note (Req 6.7 data minimization): the system stores no donor
 * name — only a blood type, platform identity, and coarse location. Requirement
 * 5.2 speaks of "the Donor's name"; because no name is held, the hospital
 * notification carries the donor's stable identifier instead, which is what
 * Property 24 ("the accepting donor's identifier and ETA") asserts.
 */

import type { Alert } from '../domain/entities.js';
import type { BloodRequest, DonorId } from '../domain/entities.js';
import type { Location } from '../domain/entities.js';
import type { OutboundMessage } from '../adapters/port.js';

/** Minutes an alert may go unanswered before it expires (Req 5.4). */
export const ALERT_EXPIRY_MINUTES = 15;

/** The alert-expiry window expressed in milliseconds. */
const ALERT_EXPIRY_MS = ALERT_EXPIRY_MINUTES * 60 * 1000;

/**
 * A donor's response to an alert, modelled as a discriminated union.
 *
 * - `accept` carries the donor-supplied estimated arrival time, in minutes,
 *   which is prompted for on acceptance (Req 5.2).
 * - `decline` carries no payload; declining simply records the decline while
 *   preserving the donor's future eligibility (Req 5.3).
 */
export type AlertResponse =
  | { readonly kind: 'accept'; readonly etaMinutes: number }
  | { readonly kind: 'decline' };

/**
 * The hospital contact details needed to produce a donor-facing accept
 * confirmation. The {@link Alert} entity holds only ids, so the hospital's name
 * and a location/address (used to build directions) are supplied by the caller
 * (Req 5.2: "provide the Donor with the hospital name and directions").
 */
export interface HospitalContactInfo {
  /** Human-readable hospital name shown to the accepting donor (Req 5.2). */
  readonly name: string;
  /** Postal/street address used as directions text when no coordinates exist. */
  readonly address: string;
  /**
   * Optional precise hospital coordinates; when present a map directions link
   * is generated in addition to the address.
   */
  readonly location?: Location;
}

/**
 * Outcome of {@link recordResponse}, a discriminated union over the response kind.
 *
 * Each variant returns the new {@link Alert} state plus the messages the caller
 * should emit. The functions are pure: callers apply the returned alert and
 * dispatch the returned messages.
 */
export type ResponseOutcome =
  | {
      readonly kind: 'accepted';
      /** The alert transitioned to ACCEPTED with `etaMinutes` set (Req 5.2). */
      readonly alert: Alert;
      /** Notification to the hospital carrying the donor id + ETA (Req 5.2). */
      readonly hospitalNotification: OutboundMessage;
      /** Confirmation to the donor with hospital name + directions (Req 5.2). */
      readonly donorMessage: OutboundMessage;
    }
  | {
      readonly kind: 'declined';
      /** The alert transitioned to DECLINED (Req 5.3). */
      readonly alert: Alert;
      /**
       * Always `true`: declining leaves the request open so matching of other
       * available donors continues (Req 5.3). The donor's eligibility is
       * untouched — no donor profile is modified by this function.
       */
      readonly continueMatching: true;
    };

/**
 * Outcome of {@link expireAlert}: the EXPIRED alert plus the donor expiry
 * notification, and the signal that matching of other donors continues (Req 5.4).
 */
export interface ExpiryOutcome {
  /** The alert transitioned to EXPIRED (Req 5.4). */
  readonly alert: Alert;
  /** Notification to the donor that the alert has expired (Req 5.4). */
  readonly donorMessage: OutboundMessage;
  /** Always `true`: matching of other available donors continues (Req 5.4). */
  readonly continueMatching: true;
}

/**
 * Whether `now` is at or beyond the 15-minute expiry deadline for a SENT alert
 * (Req 5.4). Non-SENT alerts are never "due" because only an unanswered (SENT)
 * alert can expire.
 *
 * Exposed so a scheduler/timer can decide when to call {@link expireAlert}; the
 * timing policy lives here rather than in the caller.
 *
 * @param alert - the alert to test
 * @param now - the reference "current" instant
 * @returns `true` iff `alert` is SENT and `now >= alert.sentAt + 15 minutes`
 */
export function isDueForExpiry(alert: Alert, now: Date): boolean {
  if (alert.state !== 'SENT') {
    return false;
  }
  return now.getTime() - alert.sentAt.getTime() >= ALERT_EXPIRY_MS;
}

/**
 * Record a donor's response (accept or decline) to an alert (Req 5.2, 5.3).
 *
 * Only an alert still awaiting a response (state `SENT`) may be responded to;
 * responding to an alert in any other state is a programming error and throws.
 *
 * On **accept** (Property 24, Req 5.2): the alert transitions to `ACCEPTED`
 * with the supplied `etaMinutes`; a hospital notification is produced carrying
 * the donor's identifier and ETA; and a donor confirmation is produced with the
 * hospital name and directions. A valid `etaMinutes` (a finite number greater
 * than zero) is required.
 *
 * On **decline** (Property 25, Req 5.3): the alert transitions to `DECLINED`.
 * No donor profile is touched, so the donor's eligibility for future alerts is
 * unchanged, and the request is left open so other donors continue to be
 * matched (`continueMatching: true`).
 *
 * @param alert - the SENT alert being responded to
 * @param response - the donor's accept (with ETA) or decline
 * @param hospital - hospital name/address/location for the accept confirmation;
 *   required for `accept`, ignored for `decline`
 * @returns a {@link ResponseOutcome} with the new alert and messages to emit
 * @throws if `alert` is not in the `SENT` state, if `accept` is missing valid
 *   hospital info, or if `etaMinutes` is not a finite number greater than zero
 */
export function recordResponse(
  alert: Alert,
  response: AlertResponse,
  hospital?: HospitalContactInfo,
): ResponseOutcome {
  if (alert.state !== 'SENT') {
    throw new Error(
      `Cannot record a response on alert ${alert.id}: expected state SENT but was ${alert.state}.`,
    );
  }

  if (response.kind === 'decline') {
    const declined: Alert = { ...alert, state: 'DECLINED' };
    return { kind: 'declined', alert: declined, continueMatching: true };
  }

  // response.kind === 'accept'
  const { etaMinutes } = response;
  if (!Number.isFinite(etaMinutes) || etaMinutes <= 0) {
    throw new Error(
      `Invalid estimated arrival time for alert ${alert.id}: expected a positive number of minutes but got ${etaMinutes}.`,
    );
  }
  if (!hospital) {
    throw new Error(
      `Hospital contact info is required to accept alert ${alert.id} (needed for the donor's directions).`,
    );
  }

  const accepted: Alert = { ...alert, state: 'ACCEPTED', etaMinutes };

  const hospitalNotification: OutboundMessage = {
    title: 'Donor accepted',
    body:
      `Donor ${alert.donorId} accepted the blood request and is on the way. ` +
      `Estimated arrival: ${etaMinutes} minute${etaMinutes === 1 ? '' : 's'}.`,
  };

  const donorMessage: OutboundMessage = {
    title: 'Thank you for accepting',
    body:
      `Please proceed to ${hospital.name}.\n` +
      `Directions: ${formatDirections(hospital)}`,
  };

  return { kind: 'accepted', alert: accepted, hospitalNotification, donorMessage };
}

/**
 * Expire an unanswered alert (Req 5.4, Property 26).
 *
 * Only an alert in the `SENT` state may expire; expiring an alert in any other
 * state is a programming error and throws. The alert transitions to `EXPIRED`,
 * a donor notification of the expiry is produced, and `continueMatching: true`
 * signals that matching of other available donors continues.
 *
 * `now` is the instant the expiry is being applied; pair this with
 * {@link isDueForExpiry} to enforce the 15-minute deadline at the call site.
 *
 * @param alert - the SENT alert to expire
 * @param now - the instant at which expiry is applied
 * @returns an {@link ExpiryOutcome} with the EXPIRED alert and donor message
 * @throws if `alert` is not in the `SENT` state
 */
export function expireAlert(alert: Alert, now: Date): ExpiryOutcome {
  if (alert.state !== 'SENT') {
    throw new Error(
      `Cannot expire alert ${alert.id}: only SENT alerts expire but state was ${alert.state}.`,
    );
  }

  // `now` is referenced so the timestamp of application is explicit at the call
  // site; the transition itself is unconditional once the SENT guard passes.
  void now;

  const expired: Alert = { ...alert, state: 'EXPIRED' };

  const donorMessage: OutboundMessage = {
    title: 'Alert expired',
    body:
      'This blood request alert has expired because it was not answered in time. ' +
      'No action is needed — thank you for being a registered donor.',
  };

  return { alert: expired, donorMessage, continueMatching: true };
}

/**
 * Build the directions text shown to an accepting donor. When precise
 * coordinates are available a map link is included alongside the address;
 * otherwise the address alone is used.
 */
function formatDirections(hospital: HospitalContactInfo): string {
  const { address, location } = hospital;
  if (location) {
    const mapLink = `https://www.google.com/maps/dir/?api=1&destination=${location.lat},${location.lng}`;
    return address ? `${address} (${mapLink})` : mapLink;
  }
  return address;
}

/* -------------------------------------------------------------------------- *
 * Task 15.5 — fulfillment stop & manual-close notifications (Req 5.5, 5.6, 5.7)
 * -------------------------------------------------------------------------- */

/**
 * A notification destined for a specific donor.
 *
 * The fulfillment-stop and manual-close flows fan a message out to several
 * donors at once, so — unlike the single-recipient {@link ResponseOutcome} /
 * {@link ExpiryOutcome} — each message must be paired with the donor it targets.
 * The impure dispatch layer routes `message` to `donorId`'s preferred platform.
 */
export interface DonorNotification {
  /** The donor this message should be delivered to. */
  readonly donorId: DonorId;
  /** The platform-agnostic message to deliver. */
  readonly message: OutboundMessage;
}

/**
 * Outcome of {@link onFulfilled} (Req 5.5, Property 27).
 *
 * Pure value object: the caller persists every alert in {@link alerts} (the
 * still-pending ones now SUPERSEDED) and delivers each {@link notifications}
 * entry to its donor.
 */
export interface FulfillmentOutcome {
  /**
   * All alerts for the request with the transition applied: every alert that
   * was `SENT` is now `SUPERSEDED`; alerts in any other state are returned
   * unchanged. Alerts belonging to other requests are passed through untouched.
   */
  readonly alerts: readonly Alert[];
  /** Only the alerts that changed (`SENT` → `SUPERSEDED`) in this call. */
  readonly supersededAlerts: readonly Alert[];
  /**
   * One "request fulfilled" notification per superseded donor — i.e. the
   * remaining unresponded donors (Req 5.5).
   */
  readonly notifications: readonly DonorNotification[];
}

/**
 * Outcome of {@link manualClose} (Req 5.6, 5.7, Property 28).
 *
 * Pure value object: the caller persists the CLOSED {@link request} and every
 * alert in {@link alerts} (still-pending ones now SUPERSEDED), then delivers
 * each {@link notifications} entry to its donor.
 */
export interface ManualCloseOutcome {
  /** The request transitioned to CLOSED (Req 5.7). */
  readonly request: BloodRequest;
  /**
   * All alerts for the request with unresponded (`SENT`) alerts transitioned to
   * `SUPERSEDED` so no further alerting occurs (Req 5.7). Other states and
   * other requests' alerts are returned unchanged.
   */
  readonly alerts: readonly Alert[];
  /** Only the alerts that changed (`SENT` → `SUPERSEDED`) in this call. */
  readonly supersededAlerts: readonly Alert[];
  /**
   * One "request closed" notification per donor who had ACCEPTED but not yet
   * arrived (Req 5.7). Unresponded donors are silently halted and are NOT
   * notified.
   */
  readonly notifications: readonly DonorNotification[];
}

/**
 * Stop further alerting once a request's required units are met (Req 5.5,
 * Property 27).
 *
 * Pre-condition: the number of donors who have ACCEPTED an alert for `request`
 * must have reached `request.unitsNeeded`; calling this on a request that is
 * not yet fulfilled is a programming error and throws, mirroring the guard
 * style of {@link recordResponse} / {@link expireAlert}.
 *
 * Effect: every still-pending (`SENT`) alert for `request` transitions to
 * `SUPERSEDED` so no additional alerts are sent for the request, and a
 * "request fulfilled" notification is produced for each of those (remaining,
 * unresponded) donors (Req 5.5). Alerts in any other state — and alerts
 * belonging to other requests — are returned unchanged.
 *
 * Pure: neither `request` nor `alerts` is mutated.
 *
 * @param request - the now-fulfilled blood request
 * @param alerts - alerts to consider; entries for other requests are ignored
 *   (but passed through unchanged in the returned `alerts`)
 * @returns a {@link FulfillmentOutcome} with the updated alerts and donor
 *   notifications
 * @throws if the accepted-donor count for `request` is below
 *   `request.unitsNeeded`
 */
export function onFulfilled(
  request: BloodRequest,
  alerts: readonly Alert[],
): FulfillmentOutcome {
  const acceptedCount = alerts.filter(
    (a) => a.requestId === request.id && a.state === 'ACCEPTED',
  ).length;

  if (acceptedCount < request.unitsNeeded) {
    throw new Error(
      `Cannot stop alerting for request ${request.id}: it is not fulfilled ` +
        `(${acceptedCount} of ${request.unitsNeeded} required units accepted).`,
    );
  }

  const supersededAlerts: Alert[] = [];
  const notifications: DonorNotification[] = [];

  const updatedAlerts = alerts.map((alert) => {
    if (alert.requestId !== request.id || alert.state !== 'SENT') {
      return alert;
    }
    const superseded: Alert = { ...alert, state: 'SUPERSEDED' };
    supersededAlerts.push(superseded);
    notifications.push({
      donorId: alert.donorId,
      message: fulfilledNotification(),
    });
    return superseded;
  });

  return { alerts: updatedAlerts, supersededAlerts, notifications };
}

/**
 * Manually close a blood request (Req 5.6, 5.7, Property 28).
 *
 * A hospital may close a request at any time (Req 5.6). Closing a request that
 * is already CLOSED is a programming error and throws, to catch redundant
 * double-close bugs.
 *
 * Effect (Req 5.7):
 *  - the request transitions to `CLOSED`;
 *  - every donor who had `ACCEPTED` (and so is accepted-but-not-arrived — the
 *    domain tracks no separate "arrived" state) receives a "request closed"
 *    notification;
 *  - every unresponded (`SENT`) alert transitions to `SUPERSEDED` so no further
 *    alerts are sent; those donors are NOT notified.
 *
 * Alerts in any other state, and alerts for other requests, are returned
 * unchanged. Pure: neither `request` nor `alerts` is mutated.
 *
 * @param request - the request being closed (must not already be CLOSED)
 * @param alerts - alerts to consider; entries for other requests are ignored
 *   (but passed through unchanged in the returned `alerts`)
 * @returns a {@link ManualCloseOutcome} with the CLOSED request, updated alerts,
 *   and donor notifications
 * @throws if `request` is already in the CLOSED state
 */
export function manualClose(
  request: BloodRequest,
  alerts: readonly Alert[],
): ManualCloseOutcome {
  if (request.status === 'CLOSED') {
    throw new Error(
      `Cannot close request ${request.id}: it is already CLOSED.`,
    );
  }

  const closedRequest: BloodRequest = { ...request, status: 'CLOSED' };

  const supersededAlerts: Alert[] = [];
  const notifications: DonorNotification[] = [];

  const updatedAlerts = alerts.map((alert) => {
    if (alert.requestId !== request.id) {
      return alert;
    }
    // Accepted-but-not-arrived donors are notified of the closure (Req 5.7).
    if (alert.state === 'ACCEPTED') {
      notifications.push({
        donorId: alert.donorId,
        message: closedNotification(),
      });
      return alert;
    }
    // Unresponded donors are silently halted — no further alerting (Req 5.7).
    if (alert.state === 'SENT') {
      const superseded: Alert = { ...alert, state: 'SUPERSEDED' };
      supersededAlerts.push(superseded);
      return superseded;
    }
    return alert;
  });

  return {
    request: closedRequest,
    alerts: updatedAlerts,
    supersededAlerts,
    notifications,
  };
}

/**
 * Pause alerting when accepted donors meet `unitsNeeded` without permanently
 * locking the request. Pending `SENT` alerts transition to `SUPERSEDED` and
 * donors receive a standby notice (we will only reach out again if needed).
 */
export function onStandby(
  request: BloodRequest,
  alerts: readonly Alert[],
): FulfillmentOutcome {
  const acceptedCount = alerts.filter(
    (a) => a.requestId === request.id && a.state === 'ACCEPTED',
  ).length;

  if (acceptedCount < request.unitsNeeded) {
    throw new Error(
      `Cannot move request ${request.id} to standby: insufficient accepted donors ` +
        `(${acceptedCount} of ${request.unitsNeeded}).`,
    );
  }

  const supersededAlerts: Alert[] = [];
  const notifications: DonorNotification[] = [];

  const updatedAlerts = alerts.map((alert) => {
    if (alert.requestId !== request.id || alert.state !== 'SENT') {
      return alert;
    }
    const superseded: Alert = { ...alert, state: 'SUPERSEDED' };
    supersededAlerts.push(superseded);
    notifications.push({
      donorId: alert.donorId,
      message: standbyNotification(),
    });
    return superseded;
  });

  return { alerts: updatedAlerts, supersededAlerts, notifications };
}

/**
 * Build the "request fulfilled" notification sent to a remaining unresponded
 * donor when a request's required units are met (Req 5.5).
 */
function standbyNotification(): OutboundMessage {
  return {
    title: 'Donor on the way (standby)',
    body:
      'A donor has accepted this blood request, so alerts are paused for now. ' +
      'We will message you only if the requester still needs help. Thank you for being ready!',
  };
}

function fulfilledNotification(): OutboundMessage {
  return {
    title: 'Blood request fulfilled',
    body:
      'This blood request has now been fulfilled by other donors, so no ' +
      'action is needed. Thank you for being a registered donor — you may be ' +
      'alerted again for future requests.',
  };
}

/**
 * Build the "request closed" notification sent to an accepted-but-not-arrived
 * donor when a hospital manually closes a request (Req 5.7).
 */
function closedNotification(): OutboundMessage {
  return {
    title: 'Blood request closed',
    body:
      'The hospital has closed this blood request, so you no longer need to ' +
      'travel. Thank you for accepting and for your willingness to help.',
  };
}
