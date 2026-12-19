/**
 * Domain value types and enumerations for KuruthiThozhan.
 *
 * Each enumeration is defined as a readonly tuple of string literals together
 * with a union type derived from it. The runtime tuple lets services validate
 * raw input against the allowed domain (e.g. availability-status checks,
 * blood-type parsing), while the derived union type provides compile-time
 * safety. Casing follows the design document's "Value Types and Enumerations"
 * section exactly.
 */

/** The eight standard ABO/Rh blood types in canonical form. */
export const BLOOD_TYPES = [
  'A_POS',
  'A_NEG',
  'B_POS',
  'B_NEG',
  'AB_POS',
  'AB_NEG',
  'O_POS',
  'O_NEG',
] as const;
export type BloodType = (typeof BLOOD_TYPES)[number];

/** Whether a donor can currently be matched. */
export const AVAILABILITY_STATUSES = [
  'available',
  'unavailable',
  'cooldown',
] as const;
export type AvailabilityStatus = (typeof AVAILABILITY_STATUSES)[number];

/** Priority level of a blood request. */
export const URGENCIES = ['critical', 'urgent', 'routine'] as const;
export type Urgency = (typeof URGENCIES)[number];

/** Hospital's preference for how matches are selected. */
export const MATCH_PREFERENCES = ['EXACT_ONLY', 'EXACT_AND_COMPATIBLE'] as const;
export type MatchPreference = (typeof MATCH_PREFERENCES)[number];

/** Tier of a match: identical type vs. compatible-but-non-identical. */
export const MATCH_TIERS = ['EXACT', 'COMPATIBLE'] as const;
export type MatchTier = (typeof MATCH_TIERS)[number];

/** Lifecycle state of a blood request. */
export const REQUEST_STATUSES = [
  'PENDING_APPROVAL',
  'OPEN',
  'PARTIALLY_FULFILLED',
  'STANDBY',
  'FULFILLED',
  'EXPIRED',
  'CLOSED',
  'REJECTED',
] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

/** Lifecycle state of an individual alert sent to a donor. */
export const ALERT_STATES = [
  'SENT',
  'ACCEPTED',
  'DECLINED',
  'EXPIRED',
  'SUPERSEDED',
] as const;
export type AlertState = (typeof ALERT_STATES)[number];

/** Verification state of a registered hospital. */
export const VERIFICATION_STATUSES = ['PENDING', 'VERIFIED', 'REJECTED'] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

/** Supported messaging platforms. */
export const PLATFORMS = ['TELEGRAM', 'WHATSAPP', 'DISCORD'] as const;
export type Platform = (typeof PLATFORMS)[number];
