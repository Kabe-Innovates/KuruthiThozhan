/**
 * Core domain entity interfaces for KuruthiThozhan.
 *
 * These types model the persistent shapes described in the design document's
 * "Core Entities" ER diagram and "Data Models" section. They are pure data
 * definitions with no behaviour: services in `src/services/` operate on them
 * and the data layer persists them.
 *
 * Identifiers are branded string types. Branding gives compile-time safety
 * (a `HospitalId` cannot be passed where a `DonorId` is expected) while
 * remaining plain strings at runtime, so they serialise and compare like any
 * other string. Value enumerations are imported from `./types`.
 */

import type {
  AlertState,
  AvailabilityStatus,
  BloodType,
  MatchPreference,
  MatchTier,
  Platform,
  RequestStatus,
  Urgency,
  VerificationStatus,
} from './types.js';

/**
 * Helper that produces a nominal ("branded") string type. The phantom `__brand`
 * field exists only at the type level and is never present at runtime.
 */
type Brand<T extends string> = string & { readonly __brand: T };

/** Stable identifier for a {@link DonorProfile}. */
export type DonorId = Brand<'DonorId'>;
/** Stable identifier for a {@link Hospital}. */
export type HospitalId = Brand<'HospitalId'>;
/** Stable identifier for a {@link BloodRequest}. */
export type RequestId = Brand<'RequestId'>;
/** Stable identifier for an {@link Alert}. */
export type AlertId = Brand<'AlertId'>;
/** Stable identifier for an {@link InteractionRecord}. */
export type InteractionId = Brand<'InteractionId'>;
/** Stable identifier for a {@link LegitimacyReport}. */
export type LegitimacyReportId = Brand<'LegitimacyReportId'>;
/** Authorization token issued to a verified hospital (Req 3.5). */
export type AuthToken = Brand<'AuthToken'>;

/**
 * Plaintext geographic location used transiently for vicinity matching.
 *
 * Per Req 6.7, granularity is constrained to the city/district level: `name`
 * holds a resolved city or district label and the coordinates are coarse.
 * Plaintext coordinates exist only in memory during matching and are never
 * emitted outward or persisted in this form — see {@link EncryptedLocation}.
 */
export interface Location {
  /** Latitude in decimal degrees (city/district-level granularity). */
  readonly lat: number;
  /** Longitude in decimal degrees (city/district-level granularity). */
  readonly lng: number;
  /** Optional human-readable city/district name (≤ 100 chars per Req 1.5). */
  readonly name?: string;
}

/**
 * Location as stored at rest. Per Req 6.1 location is always encrypted in
 * persistence; the plaintext {@link Location} is recovered only inside the
 * in-memory matching computation.
 */
export interface EncryptedLocation {
  /** Opaque ciphertext of the encrypted {@link Location}. */
  readonly ciphertext: string;
  /** Reference to the key used to encrypt/decrypt (not the key itself). */
  readonly keyRef: string;
}

/**
 * A registered donor. Per Req 6.7 only blood type, platform identity (via
 * {@link PlatformAccount}), and city/district-level location are stored; no
 * additional personal data is collected.
 */
export interface DonorProfile {
  readonly id: DonorId;
  /** Salted hash of the donor's phone number for cross-platform identity. */
  readonly phoneHash: string;
  readonly bloodType: BloodType;
  /** Encrypted-at-rest location used solely for vicinity matching (Req 6.1). */
  readonly location: EncryptedLocation;
  readonly status: AvailabilityStatus;
  /**
   * End of the cooldown period (last donation + 90 days, India NBTC standard).
   * Absent when the donor is not in a cooldown state.
   */
  readonly cooldownEndDate?: Date;
  /** Platform the donor most recently designated as preferred (Req 7.4). */
  readonly preferredPlatform?: Platform;
  /** Platform on which the donor most recently interacted (Req 7.5). */
  readonly lastInteractedPlatform?: Platform;
  /** Whether the donor consented to receive alerts (Req 1.7). */
  readonly consent: boolean;
  /** Optional institutional chapter affiliation (e.g. "nss_loyola"). */
  readonly chapterId?: string;
}

/**
 * Link between a single messaging-platform account and a {@link DonorProfile}.
 * Multiple platform accounts may resolve to one donor (Req 7.4).
 */
export interface PlatformAccount {
  readonly platform: Platform;
  /** Platform-native account identifier (e.g. Telegram chat id). */
  readonly platformId: string;
  readonly donorId: DonorId;
}

/**
 * A medical institution that may broadcast blood requests once verified
 * (Req 3). Only VERIFIED, non-suspended hospitals may broadcast (Req 3.2, 9.7).
 */
export interface Hospital {
  readonly id: HospitalId;
  readonly name: string;
  readonly registrationNumber: string;
  readonly address: string;
  readonly phone: string;
  readonly email: string;
  readonly verificationStatus: VerificationStatus;
  /** Authorization token issued on verification; absent until verified. */
  readonly token?: AuthToken;
  /** Token expiry = issuance + 365 days (Req 3.5); absent until verified. */
  readonly tokenExpiry?: Date;
  /** Whether the hospital is currently suspended (Req 9.4). */
  readonly suspended: boolean;
  /** Optional known coordinates of the hospital (used for dropdown & spam exemption). */
  readonly location?: Location;
}

/**
 * An emergency blood request raised by a verified {@link Hospital} (Req 4).
 */
export interface BloodRequest {
  readonly id: RequestId;
  readonly hospitalId: HospitalId;
  readonly bloodType: BloodType;
  /** Units needed, validated to [1, 20] (Req 4.1). */
  readonly unitsNeeded: number;
  readonly urgency: Urgency;
  /** Plaintext hospital location (origin of the vicinity search). */
  readonly hospitalLocation: Location;
  /** Defaults to EXACT_AND_COMPATIBLE when unspecified (Req 10.5). */
  readonly matchPreference: MatchPreference;
  readonly status: RequestStatus;
  /** Current search radius in km, starting at the 10 km default (Req 4.4/4.7). */
  readonly currentRadiusKm: number;
  readonly createdAt: Date;
  /** Platform the requester initiated this request from. */
  readonly requesterPlatform?: Platform;
  /** Platform-native id of the requester (for notifications and /close auth). */
  readonly requesterPlatformId?: string;
  /** Requester callback phone number (shown on coordinator approval and donor accept). */
  readonly requesterContact?: string;
  /** Mandatory GPS pin of the requester (used for non-hospital spam cluster detection). */
  readonly requesterLocation?: Location;
  /** Normalized internal patient reference (name/ward) for dedup only; never sent to donors. */
  readonly patientRef?: string;
  /** Optional uploaded requisition slip photo file id (for coordinator approval). */
  readonly slipPhotoFileId?: string;
  /** Optional human-readable reason why the request was flagged for review. */
  readonly flaggedReason?: string;
  /** Platform id of the coordinator who approved/rejected this request. */
  readonly approvedBy?: string;
  /** Current dispatch tier stage ('EXACT' initially, 'COMPATIBLE' after 15m). */
  readonly tierStage?: MatchTier;
  /** Timestamp when the current dispatch wave was sent. */
  readonly lastDispatchedAt?: Date;
}

/**
 * A single alert dispatched to a matched donor for a request (Req 4.5).
 */
export interface Alert {
  readonly id: AlertId;
  readonly requestId: RequestId;
  readonly donorId: DonorId;
  /** Whether this match is an exact or compatible-but-non-identical type. */
  readonly tier: MatchTier;
  readonly state: AlertState;
  readonly sentAt: Date;
  /** Donor-supplied estimated arrival time in minutes; set on accept (Req 5.2). */
  readonly etaMinutes?: number;
  /** Timestamp when requester/coordinator confirmed the donor actually donated. */
  readonly donationConfirmedAt?: Date;
}

/**
 * Discrete kinds of donor interaction retained for the 90-day purge (Req 6.5):
 * alert notifications received and accept/decline responses.
 */
export type InteractionType = 'ALERT_SENT' | 'ACCEPTED' | 'DECLINED' | 'EXPIRED';

/**
 * A record of a donor interaction. Interaction history older than 90 days is
 * purged automatically (Req 6.5); `createdAt` drives that purge job.
 */
export interface InteractionRecord {
  readonly id: InteractionId;
  readonly donorId: DonorId;
  readonly requestId: RequestId;
  readonly type: InteractionType;
  /** Timestamp used by the 90-day retention purge (Req 6.5). */
  readonly createdAt: Date;
}

/**
 * A donor's report that a hospital's request was not legitimate (Req 9.5).
 * Counts of distinct-donor reports over rolling windows drive suspension
 * (Req 9.4) and review-flagging (Req 9.6).
 */
export interface LegitimacyReport {
  readonly id: LegitimacyReportId;
  readonly hospitalId: HospitalId;
  readonly donorId: DonorId;
  /** Optionally the specific request reported. */
  readonly requestId?: RequestId;
  /** Timestamp used by rolling-window suspension/review evaluation. */
  readonly createdAt: Date;
}

/** Institutional chapter (college NSS/NCC unit, Rotary/Lions club). */
export interface Chapter {
  readonly id: string;
  readonly name: string;
  readonly location?: Location;
}

/** A verified coordinator who can raise requests directly and approve public requests. */
export interface Coordinator {
  readonly platform: Platform;
  readonly platformId: string;
  readonly name: string;
  readonly chapterId?: string;
  readonly active: boolean;
}
