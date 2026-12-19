/**
 * Request deduplication and non-hospital location spam detection.
 *
 * Pure functions used before broadcasting any emergency blood request:
 *  1. Patient soft-dedup: matches `(hospitalId, bloodType, normalized patientRef)`
 *     against active/recent requests within a rolling window (default 24h).
 *     Flagged requests are routed to coordinator review instead of silently
 *     dropped or blindly broadcast. Patient references are never sent to donors.
 *  2. Non-hospital location spam check: if a requester's mandatory GPS pin is
 *     NOT near any known hospital and clusters within `clusterKm` (default 0.2 km)
 *     of another recent unverified/active request, flag it as potential spam.
 */

import { distanceKm } from '../domain/vicinity.js';
import type {
  BloodRequest,
  Hospital,
  HospitalId,
  Location,
} from '../domain/entities.js';
import type { BloodType, RequestStatus } from '../domain/types.js';

export const DEFAULT_DEDUP_WINDOW_HOURS = 24;
export const DEFAULT_SPAM_CLUSTER_KM = 0.2;
export const HOSPITAL_EXEMPTION_KM = 0.2;

const ACTIVE_DEDUP_STATUSES: ReadonlySet<RequestStatus> = new Set<RequestStatus>([
  'PENDING_APPROVAL',
  'OPEN',
  'PARTIALLY_FULFILLED',
  'STANDBY',
]);

/** Normalize a patient name / ward string for soft comparison. */
export function normalizePatientRef(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function withinWindow(createdAt: Date, now: Date, windowHours: number): boolean {
  const windowMs = windowHours * 60 * 60 * 1000;
  const ageMs = now.getTime() - createdAt.getTime();
  return ageMs >= -5 * 60 * 1000 && ageMs <= windowMs;
}

/**
 * Check whether a location falls inside a known hospital's radius (exempt from
 * the non-hospital requester-location spam rule).
 */
export function isNearKnownHospital(
  location: Location,
  hospitals: readonly Hospital[],
  exemptionKm: number = HOSPITAL_EXEMPTION_KM,
): boolean {
  return hospitals.some(
    (h) =>
      h.location !== undefined &&
      distanceKm(location, h.location) <= exemptionKm,
  );
}

/**
 * Find active/recent requests that appear to be for the same patient at the
 * same hospital with the same blood type.
 */
export function findDuplicatePatientRequests(
  candidate: {
    readonly hospitalId: HospitalId;
    readonly bloodType: BloodType;
    readonly patientRef?: string;
  },
  existingRequests: readonly BloodRequest[],
  now: Date,
  windowHours: number = DEFAULT_DEDUP_WINDOW_HOURS,
): BloodRequest[] {
  const norm =
    candidate.patientRef !== undefined
      ? normalizePatientRef(candidate.patientRef)
      : '';
  if (norm.length === 0) {
    return [];
  }

  return existingRequests.filter((req) => {
    if (!ACTIVE_DEDUP_STATUSES.has(req.status)) return false;
    if (!withinWindow(req.createdAt, now, windowHours)) return false;
    if (req.hospitalId !== candidate.hospitalId) return false;
    if (req.bloodType !== candidate.bloodType) return false;
    const reqNorm =
      req.patientRef !== undefined ? normalizePatientRef(req.patientRef) : '';
    return reqNorm.length > 0 && reqNorm === norm;
  });
}

const MAX_REASON_IDS = 3;

function formatMatchedIds(requests: readonly BloodRequest[]): string {
  const shown = requests
    .slice(0, MAX_REASON_IDS)
    .map((r) => r.id)
    .join(', ');
  const extra = requests.length - MAX_REASON_IDS;
  return extra > 0 ? `${shown} (+${extra} more)` : shown;
}

/**
 * Find active requests from the same non-hospital requester location cluster.
 * Exempts requests originating from a known hospital location (which legitimately
 * generates many requests and relies on patient-level dedup instead).
 */
export function findNonHospitalSpamMatches(
  requesterLocation: Location,
  hospitals: readonly Hospital[],
  existingRequests: readonly BloodRequest[],
  now: Date,
  clusterKm: number = DEFAULT_SPAM_CLUSTER_KM,
  windowHours: number = DEFAULT_DEDUP_WINDOW_HOURS,
): BloodRequest[] {
  if (isNearKnownHospital(requesterLocation, hospitals, clusterKm)) {
    return [];
  }

  return existingRequests.filter((req) => {
    if (!ACTIVE_DEDUP_STATUSES.has(req.status)) return false;
    if (!withinWindow(req.createdAt, now, windowHours)) return false;
    if (req.requesterLocation === undefined) return false;
    if (isNearKnownHospital(req.requesterLocation, hospitals, clusterKm)) {
      return false;
    }
    return distanceKm(requesterLocation, req.requesterLocation) <= clusterKm;
  });
}

export interface RiskEvaluation {
  readonly duplicateRequests: readonly BloodRequest[];
  readonly spamClusterRequests: readonly BloodRequest[];
  readonly flagged: boolean;
  readonly reason?: string;
}

/** Combined patient-dedup and non-hospital spam evaluation for a draft request. */
export function evaluateRequestRisk(
  candidate: {
    readonly hospitalId: HospitalId;
    readonly bloodType: BloodType;
    readonly requesterLocation?: Location;
    readonly patientRef?: string;
  },
  hospitals: readonly Hospital[],
  existingRequests: readonly BloodRequest[],
  now: Date,
): RiskEvaluation {
  const duplicateRequests = findDuplicatePatientRequests(
    candidate,
    existingRequests,
    now,
  );
  const spamClusterRequests =
    candidate.requesterLocation !== undefined
      ? findNonHospitalSpamMatches(
          candidate.requesterLocation,
          hospitals,
          existingRequests,
          now,
        )
      : [];

  const reasons: string[] = [];
  if (duplicateRequests.length > 0) {
    reasons.push(
      `Possible duplicate patient request (matches ${formatMatchedIds(duplicateRequests)})`,
    );
  }
  if (spamClusterRequests.length > 0) {
    reasons.push(
      `Multiple requests from same non-hospital location (matches ${formatMatchedIds(spamClusterRequests)})`,
    );
  }

  return {
    duplicateRequests,
    spamClusterRequests,
    flagged: reasons.length > 0,
    ...(reasons.length > 0 ? { reason: reasons.join('; ') } : {}),
  };
}
