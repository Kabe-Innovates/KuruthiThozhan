/**
 * Cross-platform identity resolution for KuruthiThozhan.
 *
 * Responsibilities (design "Privacy / Data Layer" — identity resolution, and
 * "Multi-Platform Support"):
 *  - Unify a donor's several messaging-platform accounts under a single
 *    {@link DonorProfile} keyed by a salted hash of their phone number, so a
 *    donor registered on any platform is discoverable and matchable for
 *    requests originating from any platform (Req 7.2, 7.4).
 *  - Decide which platform an alert should be routed to: the platform the donor
 *    most recently designated as preferred, falling back to the platform on
 *    which they most recently interacted (Req 7.4, 7.5; Property 35).
 *
 * This task (9.1) implements `resolveIdentity` and the preferred/last-interacted
 * routing selection. Donor lookup is performed through an injectable
 * {@link DonorStore} so the resolution logic stays free of any concrete
 * persistence concern — mirroring the `KeyProvider` injection used by the
 * privacy service. An {@link InMemoryDonorStore} is provided for tests, local
 * development, and the composition root until a real datastore is wired in.
 *
 * Phone numbers are normalized to a canonical digit-only form before hashing so
 * that different surface formattings of the *same* number (spacing, dashes,
 * parentheses, a leading `+`) all resolve to the same {@link DonorProfile}. The
 * raw phone number is never stored; only its salted hash (the
 * {@link DonorProfile.phoneHash}) is used as the unifying key (Req 6.7).
 */

import { createHmac } from 'node:crypto';

import type { DonorProfile } from '../domain/entities.js';
import type { Platform } from '../domain/types.js';

/**
 * Read-only donor lookup keyed by salted phone hash. Implementations might be
 * backed by a database index on `phoneHash`, or (for tests/dev) an in-memory
 * map. Because every platform account a donor registers shares the same
 * normalized phone number — and therefore the same hash — a single donor
 * resolves to exactly one {@link DonorProfile} regardless of platform
 * (Req 7.2, 7.4).
 */
export interface DonorStore {
  /**
   * Returns the unique {@link DonorProfile} whose `phoneHash` equals the given
   * hash, or `undefined` when no donor has registered that phone number.
   */
  findByPhoneHash(phoneHash: string): DonorProfile | undefined;
}

/**
 * Simple in-memory {@link DonorStore}. Indexes donors by their `phoneHash`,
 * which enforces the cross-platform unification invariant at the storage level:
 * registering a second platform account under an already-known phone number
 * overwrites the entry for that hash rather than creating a duplicate donor.
 */
export class InMemoryDonorStore implements DonorStore {
  private readonly byPhoneHash = new Map<string, DonorProfile>();

  /**
   * @param initial Optional donors to seed the store with. Later entries
   *   sharing a `phoneHash` with an earlier one replace it.
   */
  constructor(initial?: Iterable<DonorProfile>) {
    if (initial) {
      for (const profile of initial) {
        this.add(profile);
      }
    }
  }

  /**
   * Inserts or replaces the donor stored under its `phoneHash`. Two profiles
   * with the same `phoneHash` denote the same person (the same phone number),
   * so only one is ever retained — this is what makes multiple platform
   * accounts resolve to a single {@link DonorProfile} (Req 7.4).
   */
  add(profile: DonorProfile): void {
    this.byPhoneHash.set(profile.phoneHash, profile);
  }

  findByPhoneHash(phoneHash: string): DonorProfile | undefined {
    return this.byPhoneHash.get(phoneHash);
  }
}

/**
 * Canonicalizes a raw phone number to a digit-only form for stable hashing.
 *
 * All formatting characters — spaces, dashes, dots, parentheses, and a leading
 * `+` international prefix — are removed, leaving only the dialing digits. This
 * makes every surface formatting of the same number map to one canonical
 * string (e.g. `"+91 98765-43210"`, `"+919876543210"`, and `"919876543210"`
 * all normalize to `"919876543210"`), which is the basis for unifying a donor's
 * accounts across platforms (Req 7.4).
 *
 * @param raw The phone number as entered by the donor.
 * @returns The canonical digit-only representation.
 * @throws if `raw` contains no digits (there is nothing to identify on).
 */
export function normalizePhone(raw: string): string {
  const digits = raw.replace(/\D+/g, '');
  if (digits.length === 0) {
    throw new Error('phone number must contain at least one digit');
  }
  if (/^[6-9]\d{9}$/.test(digits)) {
    return `91${digits}`;
  }
  if (/^0[6-9]\d{9}$/.test(digits)) {
    return `91${digits.slice(1)}`;
  }
  return digits;
}

/**
 * Computes the salted hash used as a {@link DonorProfile}'s `phoneHash`.
 *
 * The number is normalized (see {@link normalizePhone}) and then hashed with
 * HMAC-SHA256 keyed by `salt`. Keying the hash with a secret salt prevents
 * trivial reversal/enumeration of phone numbers from stored hashes while
 * remaining deterministic, so the same number always yields the same hash and
 * therefore resolves to the same donor (Req 7.2). The raw phone number is never
 * persisted — only this hash is (Req 6.7).
 *
 * @param raw The phone number as entered by the donor.
 * @param salt Secret salt keying the HMAC; the same salt must be used for
 *   storage and lookup.
 * @returns Lowercase hex-encoded HMAC-SHA256 digest.
 */
export function hashPhone(raw: string, salt: string): string {
  return createHmac('sha256', salt).update(normalizePhone(raw)).digest('hex');
}

/**
 * Resolves a phone number to the single {@link DonorProfile} that unifies all
 * of that donor's platform accounts (Req 7.2, 7.4).
 *
 * The number is normalized and salted-hashed, then looked up in the injected
 * {@link DonorStore}. Because every platform account a donor holds shares one
 * normalized phone number — and thus one hash — the result is at most one
 * profile regardless of how many platforms the donor registered on.
 *
 * @param phone The phone number as entered by the donor.
 * @param salt Secret salt keying the phone hash (must match the salt used when
 *   the donor's `phoneHash` was stored).
 * @param store Injected donor lookup.
 * @returns The unifying {@link DonorProfile}, or `undefined` if no donor has
 *   registered that phone number.
 */
export function resolveIdentity(
  phone: string,
  salt: string,
  store: DonorStore,
): DonorProfile | undefined {
  return store.findByPhoneHash(hashPhone(phone, salt));
}

/**
 * Chooses the platform an alert for `profile` should be routed to (Req 7.4,
 * 7.5; Property 35).
 *
 * Selection order:
 *  1. the platform the donor most recently designated as preferred
 *     (`preferredPlatform`), if set (Req 7.4);
 *  2. otherwise the platform on which the donor most recently interacted with
 *     the bot (`lastInteractedPlatform`) (Req 7.5).
 *
 * @param profile The unified donor profile.
 * @returns The platform to deliver the alert on, or `undefined` when neither a
 *   preferred nor a last-interacted platform is known.
 */
export function selectRoutingPlatform(
  profile: DonorProfile,
): Platform | undefined {
  return profile.preferredPlatform ?? profile.lastInteractedPlatform;
}
