/**
 * Profile management service for KuruthiThozhan.
 *
 * Responsibilities (design "Profile Management Service"):
 *  - Cooldown date arithmetic and last-donation date validation (Req 2.3, 2.4)
 *    — implemented in task 7.1 ({@link computeCooldownEnd},
 *    {@link validateLastDonationDate}).
 *  - Availability / profile updates and the cooldown-expiry pass
 *    ({@link setAvailability}, {@link updateProfile}, {@link expireCooldowns})
 *    — implemented in task 7.4 (Req 2.1, 2.2, 2.6, Properties 8, 9, 12).
 *
 * Every function here is **pure**: inputs are never mutated and no I/O is
 * performed. Mutating operations return a fresh {@link DonorProfile} (or a list
 * of them) and, where the requirements call for a user-facing message, the
 * {@link OutboundMessage}s the impure dispatch layer should emit — mirroring the
 * approach used by `alertLifecycle.ts`.
 *
 * Date arithmetic is performed in absolute milliseconds (UTC), so it is
 * unaffected by local time zones and is exact at the day boundaries that the
 * acceptance criteria depend on (Req 2.3, 2.4).
 */

import type {
  DonorId,
  DonorProfile,
  EncryptedLocation,
} from '../domain/entities.js';
import type { AvailabilityStatus, Platform } from '../domain/types.js';
import { AVAILABILITY_STATUSES } from '../domain/types.js';
import type { OutboundMessage } from '../adapters/port.js';

/** Whole-blood cooldown length in days (India NBTC standard). */
export const COOLDOWN_DAYS = 90;

/** Milliseconds in one day, used for absolute (UTC) date arithmetic. */
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** The cooldown window expressed in milliseconds. */
const COOLDOWN_MS = COOLDOWN_DAYS * MS_PER_DAY;

/**
 * The end of a donor's cooldown period: exactly {@link COOLDOWN_DAYS} (90) days
 * after the supplied last-donation date (India NBTC standard).
 *
 * The time-of-day component of `lastDonationDate` is preserved — the result is
 * the same instant 90 days later. The input is not mutated.
 *
 * @param lastDonationDate - the date the donor last donated
 * @returns a new {@link Date} that is `lastDonationDate + 90 days`
 */
export function computeCooldownEnd(lastDonationDate: Date): Date {
  return new Date(lastDonationDate.getTime() + COOLDOWN_MS);
}

/**
 * Whether a candidate last-donation date is acceptable relative to `now`
 * (Req 2.4, Property 11).
 *
 * A date is valid iff it is **not in the future** and **not more than 90 days
 * in the past**. Both boundaries are inclusive: a date equal to `now` (0 days
 * past) and a date exactly 90 days before `now` are valid, while any future
 * date or a date more than 90 days in the past is invalid.
 *
 * Invalid `Date` values (e.g. produced from an unparseable string) are
 * rejected.
 *
 * @param date - the candidate last-donation date
 * @param now - the reference "current" instant to validate against
 * @returns `true` iff `date` is within `[now - 90 days, now]` inclusive
 */
export function validateLastDonationDate(date: Date, now: Date): boolean {
  const t = date.getTime();
  const nowMs = now.getTime();

  if (Number.isNaN(t) || Number.isNaN(nowMs)) {
    return false;
  }

  // Not in the future (0 days past is allowed).
  if (t > nowMs) {
    return false;
  }

  // Not more than COOLDOWN_DAYS in the past (exactly COOLDOWN_DAYS is allowed).
  if (t < nowMs - COOLDOWN_MS) {
    return false;
  }

  return true;
}

/**
 * A discriminated-union result. `ok: true` carries a `value`; `ok: false`
 * carries an `error`. Returning this (rather than throwing) keeps input
 * validation explicit and lets callers branch on the failure reason directly.
 * Mirrors the `Result` type used by `hospitalVerification.ts`.
 */
export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

/** Why a {@link setAvailability} call was rejected. */
export type AvailabilityErrorReason =
  /** The supplied status was not one of the three allowed values (Req 2.2). */
  | 'invalid-status'
  /** Status was `cooldown` but no last-donation date was supplied (Req 2.3). */
  | 'missing-last-donation-date'
  /** The last-donation date is in the future or > 56 days past (Req 2.4). */
  | 'invalid-last-donation-date';

/** The failure payload of a rejected {@link setAvailability} call. */
export interface AvailabilityError {
  readonly reason: AvailabilityErrorReason;
  /** Human-readable explanation suitable for surfacing to the donor. */
  readonly message: string;
}

/**
 * Set a donor's availability status (Req 2.2, 2.3, 2.4; Properties 9, 11).
 *
 * The status is validated against the exact allowed domain
 * ({@link AVAILABILITY_STATUSES} = `available | unavailable | cooldown`); any
 * other value is rejected with `invalid-status` (Property 9, Req 2.2). The
 * parameter is intentionally typed as `string` so raw conversational input can
 * be validated here rather than assumed valid upstream.
 *
 * When the new status is `cooldown`, a `lastDonationDate` is required and must
 * satisfy {@link validateLastDonationDate} (not future, not > 56 days past,
 * relative to `now`); the resulting profile's `cooldownEndDate` is set to
 * `lastDonationDate + 56 days` (Req 2.3). When the new status is `available` or
 * `unavailable`, any existing `cooldownEndDate` is cleared so a profile leaving
 * cooldown never retains a stale end date.
 *
 * The input profile is never mutated; a fresh {@link DonorProfile} is returned.
 *
 * @param profile - the donor profile to update
 * @param status - the requested status (validated against the allowed domain)
 * @param lastDonationDate - required when `status === 'cooldown'` (Req 2.3, 2.4)
 * @param now - reference instant for last-donation-date validation; defaults to
 *   the current time so callers may omit it, while tests can pin it
 * @returns a {@link Result} with the updated profile, or an
 *   {@link AvailabilityError} describing why the change was rejected
 */
export function setAvailability(
  profile: DonorProfile,
  status: string,
  lastDonationDate?: Date,
  now: Date = new Date(),
): Result<DonorProfile, AvailabilityError> {
  if (!isAvailabilityStatus(status)) {
    return {
      ok: false,
      error: {
        reason: 'invalid-status',
        message:
          `"${status}" is not a valid availability status. ` +
          `Choose one of: ${AVAILABILITY_STATUSES.join(', ')}.`,
      },
    };
  }

  if (status === 'cooldown') {
    if (lastDonationDate === undefined) {
      return {
        ok: false,
        error: {
          reason: 'missing-last-donation-date',
          message:
            'Setting status to cooldown requires the last donation date.',
        },
      };
    }
    if (!validateLastDonationDate(lastDonationDate, now)) {
      return {
        ok: false,
        error: {
          reason: 'invalid-last-donation-date',
          message:
            'The last donation date must not be in the future and not more ' +
            `than ${COOLDOWN_DAYS} days in the past.`,
        },
      };
    }
    return {
      ok: true,
      value: {
        ...profile,
        status: 'cooldown',
        cooldownEndDate: computeCooldownEnd(lastDonationDate),
      },
    };
  }

  // Leaving (or staying out of) cooldown: clear any stale cooldown end date.
  const { cooldownEndDate: _discarded, ...rest } = profile;
  void _discarded;
  return { ok: true, value: { ...rest, status } };
}

/**
 * The set of profile fields a donor may change via {@link updateProfile}
 * (Req 2.1): location, availability status, and notification preferences (the
 * donor's preferred platform). Every field is optional; only the fields present
 * are applied.
 */
export interface ProfileChanges {
  /** New encrypted-at-rest location (Req 2.1, 6.1). */
  readonly location?: EncryptedLocation;
  /** New availability status (Req 2.1, 2.2). */
  readonly status?: AvailabilityStatus;
  /** New preferred platform — the donor's notification preference (Req 2.1). */
  readonly preferredPlatform?: Platform;
}

/**
 * Apply a set of valid changes to a donor profile (Req 2.1, Property 8).
 *
 * The result equals the original profile with **exactly** the supplied changes
 * applied: every field present in `changes` overwrites the corresponding field,
 * and every other field is preserved unchanged. Fields omitted from `changes`
 * (left `undefined`) are not touched. The input profile is never mutated.
 *
 * Cooldown semantics (validating a last-donation date, deriving a cooldown end
 * date, clearing it on exit) live in {@link setAvailability}; `updateProfile`
 * is a faithful field-level merge so its fidelity is easy to reason about and
 * test.
 *
 * @param profile - the original donor profile
 * @param changes - the subset of fields to overwrite
 * @returns a fresh {@link DonorProfile} reflecting exactly those changes
 */
export function updateProfile(
  profile: DonorProfile,
  changes: ProfileChanges,
): DonorProfile {
  const updated: DonorProfile = { ...profile };
  return {
    ...updated,
    ...(changes.location !== undefined ? { location: changes.location } : {}),
    ...(changes.status !== undefined ? { status: changes.status } : {}),
    ...(changes.preferredPlatform !== undefined
      ? { preferredPlatform: changes.preferredPlatform }
      : {}),
  };
}

/**
 * A cooldown-expiry notification (Req 2.6): the donor whose cooldown lapsed and
 * the message the dispatch layer should send them.
 */
export interface CooldownExpiryNotification {
  /** The donor whose cooldown period has expired. */
  readonly donorId: DonorId;
  /** The notification to deliver to that donor. */
  readonly message: OutboundMessage;
}

/**
 * Result of an {@link expireCooldowns} pass: the full donor list with expired
 * donors flipped to `available`, plus one notification per flipped donor.
 */
export interface CooldownExpiryResult {
  /**
   * Every input donor, in the same order. Donors whose cooldown expired are
   * returned in their updated (`available`, no `cooldownEndDate`) form; all
   * others are returned unchanged.
   */
  readonly donors: readonly DonorProfile[];
  /** One notification per donor whose cooldown expired this pass. */
  readonly notifications: readonly CooldownExpiryNotification[];
}

/**
 * Run a cooldown-expiry pass over a set of donors (Req 2.6, Property 12).
 *
 * For every donor currently in `cooldown` whose `cooldownEndDate` is at or
 * before `now`, the donor's status is flipped to `available`, the
 * `cooldownEndDate` is cleared, and a notification is emitted announcing the
 * donor is eligible again. All other donors pass through unchanged.
 *
 * The function is pure: it neither mutates the input donors nor performs I/O.
 * Returning the notifications (rather than sending them) lets the impure
 * dispatch layer decide how and when to deliver them within the 24h window the
 * requirement allows.
 *
 * @param now - the reference "current" instant
 * @param donors - the donors to evaluate
 * @returns a {@link CooldownExpiryResult} with updated donors and notifications
 */
export function expireCooldowns(
  now: Date,
  donors: readonly DonorProfile[],
): CooldownExpiryResult {
  const nowMs = now.getTime();
  const notifications: CooldownExpiryNotification[] = [];

  const updated = donors.map((donor) => {
    const isExpiredCooldown =
      donor.status === 'cooldown' &&
      donor.cooldownEndDate !== undefined &&
      donor.cooldownEndDate.getTime() <= nowMs;

    if (!isExpiredCooldown) {
      return donor;
    }

    const { cooldownEndDate: _discarded, ...rest } = donor;
    void _discarded;
    const refreshed: DonorProfile = { ...rest, status: 'available' };

    notifications.push({
      donorId: donor.id,
      message: {
        title: 'Cooldown complete',
        body:
          'Your donation cooldown period has ended and your status is now ' +
          'available. Thank you — you may receive blood request alerts again.',
      },
    });

    return refreshed;
  });

  return { donors: updated, notifications };
}

/** Runtime guard: whether `value` is one of the allowed availability statuses. */
function isAvailabilityStatus(value: string): value is AvailabilityStatus {
  return (AVAILABILITY_STATUSES as readonly string[]).includes(value);
}

/** Maximum days allowed for a personal donor cooldown (3 months). */
export const MAX_PERSONAL_COOLDOWN_DAYS = 90;

/**
 * Put a donor on a personal cooldown for `days` days from `now`.
 * Uses the same `status: 'cooldown'` and `cooldownEndDate` fields as the
 * 56-day post-donation cooldown; stores no reason for unavailability.
 */
export function setPersonalCooldown(
  donor: DonorProfile,
  days: number,
  now: Date,
): Result<DonorProfile, AvailabilityError> {
  if (
    !Number.isInteger(days) ||
    days < 1 ||
    days > MAX_PERSONAL_COOLDOWN_DAYS
  ) {
    return {
      ok: false,
      error: {
        reason: 'invalid-last-donation-date',
        message: `Cooldown days must be a whole number between 1 and ${MAX_PERSONAL_COOLDOWN_DAYS}.`,
      },
    };
  }
  const cooldownEndDate = new Date(now.getTime() + days * MS_PER_DAY);
  return {
    ok: true,
    value: {
      ...donor,
      status: 'cooldown',
      cooldownEndDate,
    },
  };
}
