/**
 * Blood request creation and validation service.
 *
 * Enforces field validation (blood type, units 1–20, urgency, hospital location,
 * mandatory requester GPS pin), hospital open-request limits, trust bypass for
 * verified coordinators/hospitals, and soft-dedup / non-hospital spam flagging.
 */

import { randomUUID } from 'node:crypto';
import type {
  BloodRequest,
  Hospital,
  Location,
  RequestId,
} from '../domain/entities.js';
import {
  BLOOD_TYPES,
  URGENCIES,
  type BloodType,
  type MatchPreference,
  type Platform,
  type RequestStatus,
  type Urgency,
} from '../domain/types.js';
import { DEFAULT_RADIUS_KM } from '../domain/vicinity.js';
import { evaluateRequestRisk, normalizePatientRef } from './dedup.js';
import { canCreateRequest } from './rateLimit.js';

export const MIN_UNITS = 1;
export const MAX_UNITS = 20;
export const MAX_PENDING_PER_REQUESTER = 3;

const ACTIVE_REQUESTER_STATUSES: ReadonlySet<RequestStatus> =
  new Set<RequestStatus>([
    'PENDING_APPROVAL',
    'OPEN',
    'PARTIALLY_FULFILLED',
    'STANDBY',
  ]);

/**
 * Enforce a per-requester cap of active (PENDING_APPROVAL / OPEN /
 * PARTIALLY_FULFILLED) blood requests to curb flooding.
 */
export function canRequesterSubmit(
  platform: Platform,
  platformId: string,
  existingRequests: readonly BloodRequest[],
  _now?: Date,
): boolean {
  let activeCount = 0;
  for (const req of existingRequests) {
    if (
      req.requesterPlatform === platform &&
      req.requesterPlatformId === platformId &&
      ACTIVE_REQUESTER_STATUSES.has(req.status)
    ) {
      activeCount += 1;
      if (activeCount >= MAX_PENDING_PER_REQUESTER) {
        return false;
      }
    }
  }
  return true;
}

export interface BloodRequestDraft {
  readonly hospital: Hospital;
  readonly bloodType: BloodType;
  readonly unitsNeeded: number;
  readonly urgency: Urgency;
  readonly requesterPlatform: Platform;
  readonly requesterPlatformId: string;
  readonly requesterContact?: string;
  readonly requesterLocation: Location;
  readonly patientRef?: string;
  readonly slipPhotoFileId?: string;
  readonly matchPreference?: MatchPreference;
  /** True when initiated by a verified coordinator or verified hospital account. */
  readonly trusted: boolean;
}

export interface RequestCreationError {
  readonly field: string;
  readonly message: string;
}

export type CreateRequestResult =
  | {
      readonly ok: true;
      readonly request: BloodRequest;
      readonly needsApproval: boolean;
      readonly flagged: boolean;
      readonly flaggedReason?: string;
    }
  | {
      readonly ok: false;
      readonly errors: readonly RequestCreationError[];
    };

export function createBloodRequest(
  draft: BloodRequestDraft,
  context: {
    readonly hospitals: readonly Hospital[];
    readonly existingRequests: readonly BloodRequest[];
    readonly now: Date;
    readonly idGenerator?: () => string;
  },
): CreateRequestResult {
  const errors: RequestCreationError[] = [];

  if (!BLOOD_TYPES.includes(draft.bloodType)) {
    errors.push({ field: 'bloodType', message: 'Invalid blood type.' });
  }
  if (
    !Number.isInteger(draft.unitsNeeded) ||
    draft.unitsNeeded < MIN_UNITS ||
    draft.unitsNeeded > MAX_UNITS
  ) {
    errors.push({
      field: 'unitsNeeded',
      message: `Units needed must be an integer between ${MIN_UNITS} and ${MAX_UNITS}.`,
    });
  }
  if (!URGENCIES.includes(draft.urgency)) {
    errors.push({ field: 'urgency', message: 'Invalid urgency level.' });
  }
  if (draft.hospital.location === undefined) {
    errors.push({
      field: 'hospitalLocation',
      message: 'Selected hospital has no configured coordinates.',
    });
  }
  if (
    !Number.isFinite(draft.requesterLocation.lat) ||
    !Number.isFinite(draft.requesterLocation.lng) ||
    draft.requesterLocation.lat < -90 ||
    draft.requesterLocation.lat > 90 ||
    draft.requesterLocation.lng < -180 ||
    draft.requesterLocation.lng > 180
  ) {
    errors.push({
      field: 'requesterLocation',
      message:
        'A valid GPS pin from the requester is required (lat -90..90, lng -180..180).',
    });
  }
  if (draft.hospital.suspended) {
    errors.push({
      field: 'hospital',
      message: 'This hospital is currently suspended.',
    });
  } else if (!canCreateRequest(draft.hospital, context.existingRequests)) {
    errors.push({
      field: 'rateLimit',
      message: 'Hospital has reached the maximum of 10 open requests.',
    });
  }
  if (
    !draft.trusted &&
    !canRequesterSubmit(
      draft.requesterPlatform,
      draft.requesterPlatformId,
      context.existingRequests,
      context.now,
    )
  ) {
    errors.push({
      field: 'requesterRateLimit',
      message: `You already have ${MAX_PENDING_PER_REQUESTER} active requests. Please close one before submitting another.`,
    });
  }

  if (errors.length > 0 || draft.hospital.location === undefined) {
    return { ok: false, errors };
  }

  const normalizedRef =
    draft.patientRef !== undefined && draft.patientRef.trim().length > 0
      ? normalizePatientRef(draft.patientRef)
      : undefined;

  const risk = evaluateRequestRisk(
    {
      hospitalId: draft.hospital.id,
      bloodType: draft.bloodType,
      requesterLocation: draft.requesterLocation,
      ...(normalizedRef !== undefined ? { patientRef: normalizedRef } : {}),
    },
    context.hospitals,
    context.existingRequests,
    context.now,
  );

  // Even trusted coordinators pause for review on suspected patient duplicates.
  const needsApproval = !draft.trusted || risk.duplicateRequests.length > 0;
  const status: RequestStatus = needsApproval ? 'PENDING_APPROVAL' : 'OPEN';
  const id = (context.idGenerator?.() ?? `req-${randomUUID().slice(0, 8)}`) as RequestId;

  const request: BloodRequest = {
    id,
    hospitalId: draft.hospital.id,
    bloodType: draft.bloodType,
    unitsNeeded: draft.unitsNeeded,
    urgency: draft.urgency,
    hospitalLocation: draft.hospital.location,
    matchPreference: draft.matchPreference ?? 'EXACT_AND_COMPATIBLE',
    status,
    currentRadiusKm: DEFAULT_RADIUS_KM,
    createdAt: context.now,
    requesterPlatform: draft.requesterPlatform,
    requesterPlatformId: draft.requesterPlatformId,
    ...(draft.requesterContact !== undefined
      ? { requesterContact: draft.requesterContact }
      : {}),
    requesterLocation: draft.requesterLocation,
    ...(normalizedRef !== undefined ? { patientRef: normalizedRef } : {}),
    ...(draft.slipPhotoFileId !== undefined
      ? { slipPhotoFileId: draft.slipPhotoFileId }
      : {}),
    ...(risk.reason !== undefined ? { flaggedReason: risk.reason } : {}),
    tierStage: 'EXACT',
  };

  return {
    ok: true,
    request,
    needsApproval,
    flagged: risk.flagged,
    ...(risk.reason !== undefined ? { flaggedReason: risk.reason } : {}),
  };
}
