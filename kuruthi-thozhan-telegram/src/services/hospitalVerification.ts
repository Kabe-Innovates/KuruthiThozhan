/**
 * Hospital verification service for KuruthiThozhan.
 *
 * Responsibilities (design "Hospital Verification Service"):
 *  - Registration with required-field completeness and registration-number
 *    format validation at input time (Req 3.1, 3.7) — implemented here
 *    (task 10.1).
 *  - (Later, task 10.4) verification decision, token issuance, and broadcast
 *    authorization (`verify`, `issueToken`, `canBroadcast`).
 *  - (Later, task 10.7) staff authorization with a cap (`addStaff`).
 *
 * This task (10.1) implements only hospital registration: collecting the five
 * required fields, checking that all are present, and validating the
 * registration-number format against the expected registry pattern at input
 * time. A successful registration produces a {@link PendingVerification}
 * (verification status PENDING); a failed one produces a {@link ValidationError}
 * that lists every offending field so the representative can correct them all
 * at once (Req 3.1, 3.7, Properties 14 and 18).
 *
 * The module is structured so the later verification, token-issuance,
 * broadcast-authorization, and staff-management operations can be added
 * alongside `register` without reshaping these types.
 */

import { randomBytes } from 'node:crypto';

import type { AuthToken, Hospital, HospitalId } from '../domain/entities.js';
import type { VerificationStatus } from '../domain/types.js';

/**
 * A discriminated-union result. `ok: true` carries a `value`; `ok: false`
 * carries an `error`. Returning this instead of throwing keeps input-validation
 * outcomes explicit and lets callers handle the offending-field list directly.
 */
export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

/** Construct a successful {@link Result}. */
function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

/** Construct a failed {@link Result}. */
function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

/**
 * The raw, unvalidated fields a hospital representative supplies during
 * registration (Req 3.1). All are free text at this stage; {@link register}
 * decides which are acceptable.
 */
export interface RegistrationDetails {
  readonly name: string;
  readonly registrationNumber: string;
  readonly address: string;
  readonly phone: string;
  readonly email: string;
}

/** The set of fields {@link register} validates, used to key field errors. */
export type RegistrationField =
  | 'name'
  | 'registrationNumber'
  | 'address'
  | 'phone'
  | 'email';

/** A single per-field validation failure with a human-readable reason. */
export interface FieldError {
  readonly field: RegistrationField;
  readonly message: string;
}

/**
 * A registration rejection. `errors` lists every offending field so all
 * problems are reported together rather than one at a time (Req 3.1, 3.7).
 */
export interface ValidationError {
  readonly errors: readonly FieldError[];
}

/**
 * A hospital that has passed input-time validation and is awaiting a
 * verification decision (Req 3.3). Its {@link VerificationStatus} is always
 * `PENDING`; the trimmed, validated field values are carried forward for the
 * later verification step (task 10.4).
 */
export interface PendingVerification {
  readonly name: string;
  readonly registrationNumber: string;
  readonly address: string;
  readonly phone: string;
  readonly email: string;
  readonly verificationStatus: Extract<VerificationStatus, 'PENDING'>;
}

/**
 * Expected format of a hospital registration number (Req 3.7).
 *
 * The accepted form is a 2–4 letter registry/region code, a hyphen, then 4–10
 * digits — for example `TN-123456` or `REG-12345`. Matching is anchored so the
 * entire (trimmed) value must conform, and the registry code is upper-case.
 */
export const REGISTRATION_NUMBER_PATTERN = /^[A-Z]{2,4}-\d{4,10}$/;

/**
 * Human-readable description of {@link REGISTRATION_NUMBER_PATTERN}, surfaced to
 * the representative when the supplied number does not match (Req 3.7).
 */
export const REGISTRATION_NUMBER_FORMAT_HINT =
  'Expected format: 2-4 uppercase letters, a hyphen, then 4-10 digits (e.g. TN-123456).';

/** Order in which fields are validated and reported. */
const REQUIRED_FIELDS: readonly RegistrationField[] = [
  'name',
  'registrationNumber',
  'address',
  'phone',
  'email',
];

/** Whether a raw field value is present (a non-empty, non-whitespace string). */
function isPresent(value: string): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Register a hospital, validating field completeness and registration-number
 * format at input time (Req 3.1, 3.7).
 *
 * Registration is accepted only if all five fields — name, registration number,
 * address, phone, and email — are present (non-empty after trimming;
 * Property 14) **and** the registration number matches the expected registry
 * pattern (Property 18). On success a {@link PendingVerification} with status
 * `PENDING` is returned, carrying the trimmed field values. On failure a
 * {@link ValidationError} lists every offending field, including a format hint
 * when the registration number is present but malformed; no pending record is
 * produced.
 *
 * @param details - the raw fields supplied by the hospital representative
 * @returns a {@link Result} with the {@link PendingVerification} on success, or
 *   a {@link ValidationError} listing the offending fields on failure
 */
export function register(
  details: RegistrationDetails,
): Result<PendingVerification, ValidationError> {
  const errors: FieldError[] = [];

  // 1. Required-field completeness (Req 3.1, Property 14).
  for (const field of REQUIRED_FIELDS) {
    if (!isPresent(details[field])) {
      errors.push({ field, message: `${field} is required.` });
    }
  }

  // 2. Registration-number format (Req 3.7, Property 18). Only check the format
  //    when the value is present; an absent value is already reported above and
  //    should not also produce a (misleading) format error.
  const hasRegNumber = isPresent(details.registrationNumber);
  if (
    hasRegNumber &&
    !REGISTRATION_NUMBER_PATTERN.test(details.registrationNumber.trim())
  ) {
    errors.push({
      field: 'registrationNumber',
      message: REGISTRATION_NUMBER_FORMAT_HINT,
    });
  }

  if (errors.length > 0) {
    return err({ errors });
  }

  return ok({
    name: details.name.trim(),
    registrationNumber: details.registrationNumber.trim(),
    address: details.address.trim(),
    phone: details.phone.trim(),
    email: details.email.trim(),
    verificationStatus: 'PENDING',
  });
}

// ---------------------------------------------------------------------------
// Verification decision, token issuance, and broadcast authorization (task 10.4)
// ---------------------------------------------------------------------------

/**
 * A verification decision for a {@link PendingVerification}. This is the result
 * of either a registry lookup or a manual admin approval (Req 3.3). It is the
 * single point of variation injected into {@link verify}, which keeps the
 * verification operation pure and testable: callers supply the decision, the
 * service applies its consequences.
 */
export interface VerificationDecision {
  /** Whether the hospital passed verification. */
  readonly approved: boolean;
  /**
   * When `approved` is false, an explanation for the rejection surfaced to the
   * registering representative (Req 3.4). Ignored when approved.
   */
  readonly reason?: string;
}

/**
 * The injected decision function for {@link verify}. Implementations perform a
 * registry lookup or record a manual admin decision (Req 3.3); the service
 * itself stays free of I/O so it remains deterministic and unit-testable.
 */
export type VerificationDecider = (
  pending: PendingVerification,
) => VerificationDecision;

/**
 * The outcome of {@link verify}. On approval it carries the now-`VERIFIED`
 * {@link Hospital}; on rejection it carries the reason (Req 3.3, 3.4).
 */
export type VerificationOutcome =
  | { readonly status: Extract<VerificationStatus, 'VERIFIED'>; readonly hospital: Hospital }
  | { readonly status: Extract<VerificationStatus, 'REJECTED'>; readonly reason: string };

/** Default rejection reason when a decider approves nothing but omits a reason. */
const DEFAULT_REJECTION_REASON =
  'Hospital registration could not be verified against the registry.';

/**
 * Apply a verification decision to a pending hospital (Req 3.3).
 *
 * The actual decision — registry lookup or manual admin approval — is supplied
 * by the injected {@link VerificationDecider}, so this function is pure with
 * respect to its inputs. On approval the pending record is promoted to a
 * `VERIFIED` {@link Hospital} (not yet suspended, no token until
 * {@link issueToken} is called) using the provided identifier. On rejection a
 * reason is returned so the representative can correct and re-submit (Req 3.4);
 * no hospital record is produced.
 *
 * @param pending - the validated, pending-verification hospital
 * @param id - the identifier to assign to the hospital on approval
 * @param decide - the injected registry/manual verification decision
 * @returns a {@link VerificationOutcome}: `VERIFIED` with the hospital, or
 *   `REJECTED` with a reason
 */
export function verify(
  pending: PendingVerification,
  id: HospitalId,
  decide: VerificationDecider,
): VerificationOutcome {
  const decision = decide(pending);

  if (!decision.approved) {
    const reason = isPresent(decision.reason ?? '')
      ? (decision.reason as string).trim()
      : DEFAULT_REJECTION_REASON;
    return { status: 'REJECTED', reason };
  }

  const hospital: Hospital = {
    id,
    name: pending.name,
    registrationNumber: pending.registrationNumber,
    address: pending.address,
    phone: pending.phone,
    email: pending.email,
    verificationStatus: 'VERIFIED',
    suspended: false,
  };

  return { status: 'VERIFIED', hospital };
}

/** Token validity period in days following issuance (Req 3.5). */
export const TOKEN_VALIDITY_DAYS = 365;

/** Milliseconds in one day, used for exact token-expiry arithmetic. */
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

/** Number of random bytes backing a generated {@link AuthToken}. */
const TOKEN_BYTES = 32;

/**
 * Generate a fresh, opaque authorization token value. The randomness affects
 * only the token string, never the expiry arithmetic, so {@link issueToken}
 * remains deterministic with respect to its `issuedAt` input (Property 16).
 */
function generateTokenValue(): AuthToken {
  return randomBytes(TOKEN_BYTES).toString('hex') as AuthToken;
}

/**
 * Issue an authorization token to a hospital (Req 3.5).
 *
 * The token expiry is set to exactly `issuedAt` plus {@link TOKEN_VALIDITY_DAYS}
 * (365) days (Property 16). The issuance time is taken as a parameter rather
 * than read from the clock so the operation is pure and the expiry arithmetic
 * is directly testable. A new opaque token value is generated and the updated
 * {@link Hospital} (carrying `token` and `tokenExpiry`) is returned; the input
 * hospital is not mutated.
 *
 * @param hospital - the (typically `VERIFIED`) hospital to issue a token to
 * @param issuedAt - the issuance timestamp
 * @returns the hospital with a fresh `token` and a `tokenExpiry` of
 *   `issuedAt + 365 days`
 */
export function issueToken(hospital: Hospital, issuedAt: Date): Hospital {
  const tokenExpiry = new Date(
    issuedAt.getTime() + TOKEN_VALIDITY_DAYS * MILLISECONDS_PER_DAY,
  );

  return {
    ...hospital,
    token: generateTokenValue(),
    tokenExpiry,
  };
}

/**
 * Decide whether a hospital is currently authorized to broadcast blood requests
 * (Req 3.2, 9.7, Property 15).
 *
 * Broadcasting is permitted only when the hospital is in the `VERIFIED` state
 * and is not suspended. Any non-`VERIFIED` status or a suspension immediately
 * disqualifies it. When a reference time `now` is supplied and the hospital has
 * a `tokenExpiry`, an expired token (expiry at or before `now`) also disqualifies
 * it, since the authorization token is what grants broadcast rights (Req 3.5);
 * omitting `now` skips the expiry check.
 *
 * This is a pure predicate with no side effects.
 *
 * @param hospital - the hospital whose broadcast authorization is being checked
 * @param now - optional reference time used to reject expired tokens
 * @returns `true` if the hospital may broadcast, otherwise `false`
 */
export function canBroadcast(hospital: Hospital, now?: Date): boolean {
  if (hospital.verificationStatus !== 'VERIFIED') {
    return false;
  }

  if (hospital.suspended) {
    return false;
  }

  if (now !== undefined && hospital.tokenExpiry !== undefined) {
    if (hospital.tokenExpiry.getTime() <= now.getTime()) {
      return false;
    }
  }

  return true;
}

// ---------------------------------------------------------------------------
// Staff authorization with cap (task 10.7, Req 3.6, Property 17)
// ---------------------------------------------------------------------------

/** Maximum number of authorized staff members per hospital (Req 3.6). */
export const MAX_STAFF = 10;

/**
 * A staff member authorized to broadcast requests on behalf of a
 * {@link Hospital} (Req 3.6). Staff carry a platform-native identifier so the
 * bot can identify them in inbound messages.
 */
export interface StaffMember {
  /** Platform-native identifier (e.g. Telegram chat id) for this staff member. */
  readonly platformId: string;
  /** Display name of the staff member, for audit and notification purposes. */
  readonly name: string;
}

/**
 * The kind of error returned when {@link addStaff} cannot add a staff member.
 *
 * - `cap_exceeded` — adding this member would push the authorized-staff count
 *   beyond {@link MAX_STAFF} (Req 3.6, Property 17).
 * - `already_authorized` — the staff member is already in the list.
 */
export type StaffError =
  | { readonly kind: 'cap_exceeded'; readonly message: string }
  | { readonly kind: 'already_authorized'; readonly message: string };

/**
 * Authorize a new staff member to broadcast blood requests on behalf of a
 * hospital, enforcing the maximum-10-staff cap (Req 3.6, Property 17).
 *
 * Returns the updated staff list on success. Returns a {@link StaffError} when
 * the cap would be exceeded or the member is already authorized. Both the
 * hospital and the existing list are treated as read-only; the returned list is
 * a new array. This is a pure function: no I/O is performed.
 *
 * @param hospital - the hospital adding a staff member
 * @param existing - the hospital's current authorized-staff list
 * @param member   - the new staff member to add
 * @returns a {@link Result} with the new staff list, or a {@link StaffError}
 */
export function addStaff(
  hospital: Hospital,
  existing: readonly StaffMember[],
  member: StaffMember,
): Result<readonly StaffMember[], StaffError> {
  // Guard: the new list must not exceed the cap (Property 17).
  if (existing.length >= MAX_STAFF) {
    return err({
      kind: 'cap_exceeded',
      message:
        `Hospital "${hospital.name}" already has the maximum of ${MAX_STAFF} ` +
        `authorized staff members. Remove an existing member before adding another.`,
    });
  }

  // Guard: avoid silent duplicates — idempotent callers should de-duplicate.
  const isDuplicate = existing.some((s) => s.platformId === member.platformId);
  if (isDuplicate) {
    return err({
      kind: 'already_authorized',
      message:
        `Staff member with platform id "${member.platformId}" is already ` +
        `authorized for hospital "${hospital.name}".`,
    });
  }

  return ok([...existing, member]);
}
