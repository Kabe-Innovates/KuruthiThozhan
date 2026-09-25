/**
 * Matching engine for KuruthiThozhan (pure domain core).
 *
 * This module is the correctness-critical heart of the system: given a blood
 * request and a set of candidate donors, it selects exactly those donors who
 * may be alerted and ranks them into tiers for dispatch. It composes the
 * compatibility matrix ({@link isCompatible}) and the vicinity check
 * ({@link withinRadius}) with availability and commitment filters.
 *
 * Everything here is deterministic and side-effect free. To keep the core
 * pure and honour the encryption boundary (Req 6.1), matching never decrypts
 * locations itself: the impure caller decrypts each donor's location
 * transiently and supplies it as a {@link MatchCandidate}. No coordinates are
 * persisted or emitted by this module.
 *
 * - {@link eligible} tests a donor's availability (Req 2.5, 4.4).
 * - {@link match} returns exactly the donors that are simultaneously
 *   compatible, in radius, available, and uncommitted (Req 4.4, 2.5,
 *   Property 20).
 * - {@link rankByTier} splits matched donors into exact and compatible tiers,
 *   tagging each with its {@link MatchTier} (Req 10.2, 10.3).
 */

import { isCompatible } from './compatibility.js';
import type { BloodRequest, DonorProfile, Location } from './entities.js';
import type { BloodType, MatchTier } from './types.js';
import { withinRadius } from './vicinity.js';

/**
 * A donor presented to the matching computation together with the transient,
 * decrypted data matching needs. Constructing these is the impure caller's
 * responsibility: it decrypts the donor's stored {@link Location} (Req 6.1)
 * and determines whether the donor is already committed to another active
 * request, then hands the bundle to {@link match}. Matching itself never
 * touches ciphertext or persistence.
 */
export interface MatchCandidate {
  /** The candidate donor's profile. */
  readonly donor: DonorProfile;
  /** The donor's plaintext location, decrypted transiently by the caller. */
  readonly location: Location;
  /**
   * Whether the donor has already accepted/committed to another active blood
   * request. Committed donors are never matched (Req 4.4).
   */
  readonly committedToActiveRequest: boolean;
}

/**
 * The outcome of a {@link match} call: the radius the match was computed at
 * and the candidates that satisfied every condition.
 */
export interface MatchResult {
  /** The search radius (km) this result was computed for. */
  readonly radiusKm: number;
  /** Exactly the candidates that matched, in input order. */
  readonly matches: readonly MatchCandidate[];
}

/**
 * A matched candidate tagged with the tier it falls into relative to the
 * requested blood type (Req 10.3).
 */
export interface RankedMatch {
  /** The matched candidate. */
  readonly candidate: MatchCandidate;
  /** Whether this is an exact or compatible-but-non-identical match. */
  readonly tier: MatchTier;
}

/**
 * Matched donors partitioned by tier for tiered dispatch (Req 10.2). Exact
 * matches are dispatched first; the compatible tier is withheld until exact
 * matches fail to fill the units (handled by the alert service).
 */
export interface TieredMatches {
  /** Donors whose blood type is identical to the requested type. */
  readonly exact: readonly RankedMatch[];
  /** Donors who are compatible but not an identical blood-type match. */
  readonly compatible: readonly RankedMatch[];
}

/**
 * Whether a donor is currently eligible to be matched (Req 2.5, 4.4).
 *
 * Eligibility here is solely a function of availability status: a donor is
 * eligible iff their status is `available`. Donors that are `unavailable` or
 * in `cooldown` are excluded from all matching (Req 2.5).
 *
 * Cooldown *expiry* — flipping a donor from `cooldown` back to `available`
 * once their cooldown end date passes — is handled by the profile service
 * (Req 2.6), not here. The `now` parameter is part of the engine's contract
 * for that time-aware logic but is intentionally unused by this status check.
 *
 * @param donor - the donor whose eligibility is being tested
 * @param _now - the current time (reserved; not used by the status check)
 * @returns `true` iff the donor's availability status is `available`
 */
export function eligible(donor: DonorProfile, _now: Date): boolean {
  return donor.status === 'available';
}

/**
 * Select exactly the candidates that may be alerted for `request` at the given
 * `radiusKm` (Req 4.4, 2.5; Property 20).
 *
 * A candidate matches iff **all** of the following hold:
 *
 * 1. **Compatible type** — the donor's blood type can be transfused to the
 *    request's blood type ({@link isCompatible}, Req 10.1).
 * 2. **Within radius** — the donor's location is within `radiusKm` of the
 *    hospital ({@link withinRadius}, Req 4.4).
 * 3. **Available** — the donor is {@link eligible} (status `available`,
 *    Req 2.5).
 * 4. **Uncommitted** — the donor is not committed to another active request
 *    (Req 4.4).
 *
 * The result is sound and complete: no incompatible, out-of-radius,
 * unavailable, cooldown, or already-committed donor is ever included, and
 * every donor meeting all four conditions is included. Input order is
 * preserved.
 *
 * @param request - the blood request being matched
 * @param candidates - donors with their decrypted location and commitment flag
 * @param radiusKm - the current search radius in kilometres
 * @param now - the current time, forwarded to the eligibility check
 * @returns the matched candidates wrapped in a {@link MatchResult}
 */
export function match(
  request: BloodRequest,
  candidates: readonly MatchCandidate[],
  radiusKm: number,
  now: Date,
): MatchResult {
  const matches = candidates.filter(
    (candidate) =>
      isCompatible(candidate.donor.bloodType, request.bloodType) &&
      withinRadius(candidate.location, request.hospitalLocation, radiusKm) &&
      eligible(candidate.donor, now) &&
      !candidate.committedToActiveRequest,
  );

  return { radiusKm, matches };
}

/**
 * Partition matched candidates into exact and compatible tiers relative to
 * `requestedType`, tagging each with its {@link MatchTier} (Req 10.2, 10.3).
 *
 * A candidate is `EXACT` when its blood type is identical to `requestedType`
 * and `COMPATIBLE` otherwise (it is assumed the candidates are already
 * type-compatible, having come from {@link match}). Exact matches are kept
 * separate so the alert service can dispatch them first and release the
 * compatible tier only if the exact tier does not fill the request in time.
 * Within each tier the original input order is preserved.
 *
 * @param matches - the matched candidates (typically `MatchResult.matches`)
 * @param requestedType - the request's requested blood type
 * @returns the candidates partitioned and tier-tagged
 */
export function rankByTier(
  matches: readonly MatchCandidate[],
  requestedType: BloodType,
): TieredMatches {
  const exact: RankedMatch[] = [];
  const compatible: RankedMatch[] = [];

  for (const candidate of matches) {
    if (candidate.donor.bloodType === requestedType) {
      exact.push({ candidate, tier: 'EXACT' });
    } else {
      compatible.push({ candidate, tier: 'COMPATIBLE' });
    }
  }

  return { exact, compatible };
}
