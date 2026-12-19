/**
 * Alert content and dispatch service for KuruthiThozhan.
 *
 * Responsibilities (design "Alert / Broadcast Service"):
 *  - Alert construction with full content and tier labeling
 *    (`buildAlert`, Req 4.6, 5.1, 9.5, 10.3) — implemented here (task 14.1).
 *  - (Later, task 14.4) fan-out with per-donor cap and single-alert guarantee
 *    (`broadcast`).
 *  - (Later, task 14.6) tiered dispatch ordering (exact tier first, compatible
 *    tier withheld until exact matches fail to fill within 15 minutes).
 *
 * This task (14.1) implements only the pure alert-construction function. It is
 * deterministic and side-effect free: given a request, a matched donor, the
 * donor's match tier, and the (separately computed) hospital name and distance,
 * it returns the platform-agnostic {@link OutboundMessage} that adapters render
 * onto each platform (Req 7.6). Later tasks add the impure broadcast/dispatch
 * operations to this module and reuse `buildAlert` per matched donor.
 *
 * Why hospital name and distance are passed in rather than derived:
 *   - {@link BloodRequest} carries only a `hospitalId`, not the hospital name,
 *     so the caller (who has the {@link Hospital}) supplies `hospitalName`.
 *   - The donor's location is encrypted at rest and the plaintext coordinates
 *     never leave the matching computation (Req 6.1, 6.4); the donor→hospital
 *     `distanceKm` is therefore precomputed inside matching and passed in.
 *   Keeping these as explicit inputs makes `buildAlert` a pure function with no
 *   dependency on the data layer or encryption boundary.
 */

import type {
  AlertFields,
  OutboundAction,
  OutboundMessage,
} from '../adapters/port.js';
import type {
  Alert,
  BloodRequest,
  DonorId,
  DonorProfile,
  Location,
} from '../domain/entities.js';
import type { TieredMatches } from '../domain/matching.js';
import { renderBloodType } from '../domain/bloodType.js';
import { distanceKm, nextRadius } from '../domain/vicinity.js';
import type { MatchTier } from '../domain/types.js';
import { donorUnderAlertCap } from './rateLimit.js';

/**
 * Caller-supplied context for {@link buildAlert} that cannot be derived from the
 * request or donor alone.
 */
export interface AlertContext {
  /**
   * Display name of the requesting hospital (Req 4.6). Resolved by the caller
   * from the request's `hospitalId`.
   */
  readonly hospitalName: string;
  /**
   * Donor→hospital distance in kilometres (Req 4.6), precomputed inside the
   * matching engine from the donor's decrypted location so this function never
   * touches plaintext coordinates (Req 6.1, 6.4).
   */
  readonly distanceKm: number;
}

/**
 * Human-readable urgency labels for the alert body. Keyed by the canonical
 * {@link BloodRequest.urgency} value.
 */
const URGENCY_LABELS: Record<BloodRequest['urgency'], string> = {
  critical: 'CRITICAL',
  urgent: 'Urgent',
  routine: 'Routine',
};

/**
 * Build the opaque action payload echoed back as
 * {@link import('../adapters/port.js').InboundMessage.actionPayload} when the
 * donor triggers the action. Encodes the action kind plus the request and donor
 * identifiers so the response handler (task 15.1) can correlate the tap with
 * the originating alert: `"<verb>:<requestId>:<donorId>"`.
 */
function actionPayload(
  verb: 'accept' | 'decline' | 'report' | 'cooldown',
  request: BloodRequest,
  donor: DonorProfile,
): string {
  return `${verb}:${request.id}:${donor.id}`;
}

/**
 * Construct the platform-agnostic alert message for a single matched donor
 * (task 14.1; design "Alert / Broadcast Service").
 *
 * The returned {@link OutboundMessage} carries:
 *  - structured {@link AlertFields} — hospital name, requested blood type,
 *    urgency, donor distance, and the match tier (Req 4.6, 10.3) — which every
 *    adapter MUST surface in full when rendering (Req 7.6);
 *  - a human-readable `title`/`body` summary that states the donor's blood type
 *    and whether they are an "exact match" or a "compatible match" (Req 10.3);
 *  - three single-tap {@link OutboundAction}s: accept, decline (Req 5.1), and
 *    "report not legitimate" (Req 9.5), each carrying an opaque payload that
 *    encodes the action and the request/donor ids for response correlation.
 *
 * The function is pure: it reads only its inputs and returns a fresh message.
 *
 * @param request - the blood request the alert is for
 * @param donor - the matched donor the alert targets
 * @param tier - whether this donor is an EXACT or COMPATIBLE match (Req 10.3)
 * @param context - caller-supplied hospital name and precomputed distance
 * @returns the {@link OutboundMessage} for this donor's alert
 */
export function buildAlert(
  request: BloodRequest,
  donor: DonorProfile,
  tier: MatchTier,
  context: AlertContext,
): OutboundMessage {
  const requestedType = renderBloodType(request.bloodType);
  const donorType = renderBloodType(donor.bloodType);
  const urgencyLabel = URGENCY_LABELS[request.urgency];

  // Tier label per Req 10.3: state the donor's own blood type and whether they
  // are an exact or compatible (non-identical) match.
  const tierLabel =
    tier === 'EXACT'
      ? `You are an exact match (${donorType}).`
      : `You are a compatible match (your blood type ${donorType} can be ` +
        `transfused to the requested ${requestedType}), not an exact match.`;

  const alert: AlertFields = {
    hospitalName: context.hospitalName,
    bloodType: request.bloodType,
    urgency: request.urgency,
    distanceKm: context.distanceKm,
    tier,
  };

  const actions: readonly OutboundAction[] = [
    {
      kind: 'accept',
      label: 'Accept',
      payload: actionPayload('accept', request, donor),
    },
    {
      kind: 'decline',
      label: 'Decline',
      payload: actionPayload('decline', request, donor),
    },
    {
      kind: 'report',
      label: 'Report not legitimate',
      payload: actionPayload('report', request, donor),
    },
    {
      kind: 'generic',
      label: 'Set cooldown (max 3 months)',
      payload: actionPayload('cooldown', request, donor),
    },
  ];

  const title = `🩸 ${urgencyLabel} blood request: ${requestedType} needed`;

  const body =
    `${context.hospitalName} needs ${requestedType} blood ` +
    `(${urgencyLabel} urgency), about ${formatDistance(context.distanceKm)} ` +
    `from you. ${tierLabel} ` +
    `Tap Accept or Decline to respond, or report this request if it does ` +
    `not look legitimate.`;

  return { title, body, alert, actions };
}

/**
 * Format a distance in kilometres for the human-readable alert body. Distances
 * below 1 km are shown in metres; otherwise one decimal place is used, with a
 * trailing `.0` trimmed (e.g. `12.0` → `"12 km"`, `3.4` → `"3.4 km"`).
 */
function formatDistance(distanceKm: number): string {
  if (distanceKm < 1) {
    return `${Math.round(distanceKm * 1000)} m`;
  }
  const rounded = Math.round(distanceKm * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${text} km`;
}

/** Delay before releasing compatible-tier matches if exact matches fall short. */
export const COMPATIBLE_TIER_WAIT_MINUTES = 15;

export interface BroadcastCandidate {
  readonly donor: DonorProfile;
  readonly distanceKm: number;
  readonly tier: MatchTier;
}

/**
 * Select donors eligible to receive an alert in the current dispatch wave.
 * Enforces:
 *  - Exact tier sent first; compatible tier withheld until `tierStage === 'COMPATIBLE'`.
 *  - At most one alert per `(requestId, donorId)`.
 *  - Rolling 24h per-donor alert cap (≤ 3 alerts/24h via `donorUnderAlertCap`).
 */
export interface BroadcastBatchResult {
  readonly batch: BroadcastCandidate[];
  readonly skippedByCap: number;
}

/**
 * Same selection rules as {@link selectBroadcastBatch}, also reporting how many
 * matched donors were skipped due to the rolling 24h per-donor alert cap.
 */
export function selectBroadcastBatchWithStats(
  request: BloodRequest,
  tieredMatches: TieredMatches,
  existingAlerts: readonly Alert[],
  allAlerts: readonly Alert[],
  hospitalLocation: Location,
  now: Date,
  tierStage: MatchTier = request.tierStage ?? 'EXACT',
): BroadcastBatchResult {
  const alreadyAlerted = new Set<DonorId>(
    existingAlerts
      .filter((a) => a.requestId === request.id)
      .map((a) => a.donorId),
  );

  const candidates: BroadcastCandidate[] = [
    ...tieredMatches.exact.map((m) => ({
      donor: m.candidate.donor,
      distanceKm: distanceKm(m.candidate.location, hospitalLocation),
      tier: 'EXACT' as const,
    })),
    ...(tierStage === 'COMPATIBLE' &&
    request.matchPreference === 'EXACT_AND_COMPATIBLE'
      ? tieredMatches.compatible.map((m) => ({
          donor: m.candidate.donor,
          distanceKm: distanceKm(m.candidate.location, hospitalLocation),
          tier: 'COMPATIBLE' as const,
        }))
      : []),
  ];

  const seen = new Set<DonorId>();
  const batch: BroadcastCandidate[] = [];
  let skippedByCap = 0;

  for (const c of candidates) {
    if (alreadyAlerted.has(c.donor.id) || seen.has(c.donor.id)) {
      continue;
    }
    seen.add(c.donor.id);
    if (!donorUnderAlertCap(c.donor, allAlerts, now)) {
      skippedByCap += 1;
      continue;
    }
    batch.push(c);
  }

  return { batch, skippedByCap };
}

export function selectBroadcastBatch(
  request: BloodRequest,
  tieredMatches: TieredMatches,
  existingAlerts: readonly Alert[],
  allAlerts: readonly Alert[],
  hospitalLocation: Location,
  now: Date,
  tierStage: MatchTier = request.tierStage ?? 'EXACT',
): BroadcastCandidate[] {
  return selectBroadcastBatchWithStats(
    request,
    tieredMatches,
    existingAlerts,
    allAlerts,
    hospitalLocation,
    now,
    tierStage,
  ).batch;
}

export type DispatchExpansion =
  | { readonly action: 'none' }
  | {
      readonly action: 'enable_compatible';
      readonly nextRadiusKm: number;
      readonly nextTierStage: 'COMPATIBLE';
    }
  | {
      readonly action: 'expand_radius';
      readonly nextRadiusKm: number;
      readonly nextTierStage: MatchTier;
    };

/**
 * Decide whether an unfulfilled request should expand its radius (+5 km up to
 * 50 km) or unlock the compatible blood-type tier after 15 minutes.
 */
export function evaluateDispatchExpansion(
  request: BloodRequest,
  acceptedCount: number,
  now: Date,
  waitMinutes: number = COMPATIBLE_TIER_WAIT_MINUTES,
): DispatchExpansion {
  if (
    request.status !== 'OPEN' &&
    request.status !== 'PARTIALLY_FULFILLED'
  ) {
    return { action: 'none' };
  }
  if (acceptedCount >= request.unitsNeeded) {
    return { action: 'none' };
  }

  const lastTime = request.lastDispatchedAt ?? request.createdAt;
  const elapsedMs = now.getTime() - lastTime.getTime();
  if (elapsedMs < waitMinutes * 60 * 1000) {
    return { action: 'none' };
  }

  const currentTier: MatchTier = request.tierStage ?? 'EXACT';
  if (
    currentTier === 'EXACT' &&
    request.matchPreference === 'EXACT_AND_COMPATIBLE'
  ) {
    return {
      action: 'enable_compatible',
      nextRadiusKm: request.currentRadiusKm,
      nextTierStage: 'COMPATIBLE',
    };
  }

  const expanded = nextRadius(request.currentRadiusKm);
  if (expanded !== null) {
    return {
      action: 'expand_radius',
      nextRadiusKm: expanded,
      nextTierStage: currentTier,
    };
  }

  return { action: 'none' };
}
