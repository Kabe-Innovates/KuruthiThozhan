/**
 * Property-based test for Property 35: Identity unification and preferred
 * routing (task 9.2, validates Requirements 7.4, 7.5).
 *
 * Subject under test: {@link normalizePhone}, {@link hashPhone},
 * {@link resolveIdentity}, {@link selectRoutingPlatform}, and
 * {@link InMemoryDonorStore} in `identity.ts`.
 *
 * Statement (design.md, Property 35): for any collection of platform accounts
 * sharing one normalized phone number, identity resolution yields a single
 * donor profile (Req 7.4); and an alert is routed to the donor's designated
 * preferred platform, falling back to the most recently interacted platform
 * when no preferred platform is set (Req 7.4, 7.5).
 *
 * This file exercises three sub-properties, each with at least 100 fast-check
 * cases under a single fixed salt:
 *
 *   (a) Identity unification — any two surface formattings of the *same* phone
 *       number (differing only in spaces, dashes, dots, parentheses, tabs, and
 *       an optional leading `+`, all of which `normalizePhone` strips) hash to
 *       the same `phoneHash` and resolve via `resolveIdentity` to the single
 *       `DonorProfile` seeded for that hash (Req 7.4).
 *
 *   (b) Preferred routing — `selectRoutingPlatform(profile)` returns
 *       `preferredPlatform` when set, otherwise `lastInteractedPlatform`,
 *       otherwise `undefined`, across every combination of set/unset over the
 *       `Platform` values (Req 7.4, 7.5).
 *
 *   (c) No collisions — two phone numbers with *distinct* normalized canonical
 *       forms produce distinct `phoneHash` values under the same salt, so
 *       distinct donors never collapse into one profile.
 */

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import type {
  DonorId,
  DonorProfile,
  EncryptedLocation,
} from '../domain/entities.js';
import { PLATFORMS } from '../domain/types.js';
import {
  InMemoryDonorStore,
  hashPhone,
  normalizePhone,
  resolveIdentity,
  selectRoutingPlatform,
} from './identity.js';

/** Fixed salt used for every case in this file (the unification contract must
 * hold under the salt the system has chosen; we pin one for determinism). */
const SALT = 'kuruthi-thozhan-pbt-salt';

const stubLocation: EncryptedLocation = {
  ciphertext: 'iv.tag.data',
  keyRef: 'k1',
};

/** Builds a minimal valid {@link DonorProfile} for the given hash + overrides. */
function donor(
  overrides: Partial<DonorProfile> & { phoneHash: string },
): DonorProfile {
  return {
    id: 'donor-1' as DonorId,
    bloodType: 'O_NEG',
    location: stubLocation,
    status: 'available',
    consent: true,
    ...overrides,
  };
}

// A non-empty, digit-only canonical phone string. Lengths span single-digit
// short codes through long international numbers.
const canonicalPhone = fc
  .array(fc.constantFrom(...'0123456789'.split('')), {
    minLength: 1,
    maxLength: 20,
  })
  .map((digits) => digits.join(''));

// A separator run of formatting-only characters that `normalizePhone` strips.
// Crucially contains no digits, so it never alters the canonical form.
const separator = fc
  .array(fc.constantFrom(' ', '-', '.', '(', ')', '\t'), { maxLength: 4 })
  .map((chars) => chars.join(''));

// Given a canonical digit string, produce a random reformatting: random
// separator runs around and between every digit, plus an optional leading `+`.
// The result always normalizes back to `canonical`.
const reformatOf = (canonical: string) =>
  fc
    .tuple(
      fc.array(separator, {
        minLength: canonical.length + 1,
        maxLength: canonical.length + 1,
      }),
      fc.boolean(),
    )
    .map(([gaps, leadingPlus]) => {
      let out = leadingPlus ? '+' : '';
      out += gaps[0];
      for (let i = 0; i < canonical.length; i++) {
        out += canonical[i];
        out += gaps[i + 1];
      }
      return out;
    });

// Pair a canonical digit string with one random reformatting of it.
const canonicalAndReformatting = canonicalPhone.chain((canonical) =>
  reformatOf(canonical).map((reformatted) => ({ canonical, reformatted })),
);

// Either a real platform or `undefined`, matching the optional shape of
// `preferredPlatform` / `lastInteractedPlatform` on `DonorProfile`.
const platformOrUndefined = fc.option(fc.constantFrom(...PLATFORMS), {
  nil: undefined,
});

describe('Feature: kuruthi-thozhan, Property 35: Identity unification and preferred routing', () => {
  it('(a) two formattings of the same phone number resolve to the same DonorProfile', () => {
    fc.assert(
      fc.property(canonicalAndReformatting, ({ canonical, reformatted }) => {
        // Premise: the reformatting normalizes to the same canonical form.
        expect(normalizePhone(reformatted)).toBe(normalizePhone(canonical));

        // Both formattings hash identically under the fixed salt.
        const hashCanonical = hashPhone(canonical, SALT);
        const hashReformatted = hashPhone(reformatted, SALT);
        expect(hashReformatted).toBe(hashCanonical);

        // Seed one donor for that hash; both formattings resolve to it.
        const profile = donor({ phoneHash: hashCanonical });
        const store = new InMemoryDonorStore([profile]);
        const fromCanonical = resolveIdentity(canonical, SALT, store);
        const fromReformatted = resolveIdentity(reformatted, SALT, store);
        expect(fromCanonical).toBe(profile);
        expect(fromReformatted).toBe(profile);
        expect(fromReformatted).toBe(fromCanonical);
      }),
      { numRuns: 100 },
    );
  });

  it('(b) selectRoutingPlatform returns preferred ?? lastInteracted across every combination', () => {
    fc.assert(
      fc.property(
        platformOrUndefined,
        platformOrUndefined,
        (preferredPlatform, lastInteractedPlatform) => {
          const profile = donor({
            phoneHash: 'h',
            ...(preferredPlatform !== undefined ? { preferredPlatform } : {}),
            ...(lastInteractedPlatform !== undefined
              ? { lastInteractedPlatform }
              : {}),
          });

          const expected =
            preferredPlatform !== undefined
              ? preferredPlatform
              : lastInteractedPlatform;
          expect(selectRoutingPlatform(profile)).toBe(expected);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('(c) distinct normalized phone numbers produce distinct hashes (no collisions)', () => {
    fc.assert(
      fc.property(
        canonicalPhone,
        canonicalPhone,
        (a, b) => {
          // Only constrain the property to genuinely distinct canonical forms.
          fc.pre(a !== b);
          expect(hashPhone(a, SALT)).not.toBe(hashPhone(b, SALT));
        },
      ),
      { numRuns: 100 },
    );
  });
});
