/**
 * Property-based test for Property 29: Location encryption round-trip and
 * non-leakage (task 8.2, validates Requirements 6.1).
 *
 * Subject under test: {@link encryptLocation} / {@link decryptLocation} and the
 * {@link InMemoryKeyProvider} in `privacy.ts`.
 *
 * Statement (design.md, Property 29 / Req 6.1): donor location is stored
 * encrypted at rest and recovered only transiently for matching. This breaks
 * into three sub-properties, each exercised over at least 100 generated cases:
 *
 *   (a) Round-trip (lossless): for any plaintext {@link Location} and any
 *       registered key, `decryptLocation(encryptLocation(loc, ref, keys), keys)`
 *       deep-equals `loc` — including when `name` is absent, in which case the
 *       decrypted value must also omit the field entirely.
 *   (b) Non-leakage: the ciphertext string does not reveal the plaintext. This
 *       is asserted robustly (no seed-sensitive substring search for a raw
 *       number): the exact canonical JSON that gets encrypted does NOT appear
 *       as a substring of the ciphertext, and a long random sentinel `name`
 *       token does NOT appear verbatim in the ciphertext.
 *   (c) Fresh IV: encrypting the same location twice yields different
 *       ciphertext, yet both decrypt back to the original.
 *
 * **Validates: Requirements 6.1**
 *
 * Why the non-leakage check is built this way: a naive `not.toContain(rawNumber)`
 * gives false confidence and false failures. A coordinate like `0` is a single
 * digit that appears in almost any base64 payload by chance, so such a check is
 * seed-sensitive and meaningless. Instead we assert that the *entire* plaintext
 * string actually fed to the cipher (the canonical JSON serialization) is absent
 * from the ciphertext, and that a long, unique, high-entropy sentinel name token
 * does not survive into the ciphertext. Both are strong, deterministic signals
 * of genuine encryption with negligible collision probability.
 */

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import type { Location } from '../domain/entities.js';
import {
  InMemoryKeyProvider,
  decryptLocation,
  encryptLocation,
} from './privacy.js';

/**
 * Canonical, lossless serialization of a {@link Location}, mirroring the
 * private `serializeLocation` in `privacy.ts`: fixed key order `lat, lng, name`
 * with `name` included only when present. This is the EXACT plaintext string
 * that `encryptLocation` encrypts, so its absence from the ciphertext is the
 * meaningful non-leakage assertion.
 */
function canonicalPlaintext(location: Location): string {
  const ordered: { lat: number; lng: number; name?: string } = {
    lat: location.lat,
    lng: location.lng,
  };
  if (location.name !== undefined) {
    ordered.name = location.name;
  }
  return JSON.stringify(ordered);
}

// Six-decimal-place fractional coordinates produced via integer-then-divide so
// the values span the full valid ranges with realistic precision.
const latArb = fc
  .integer({ min: -90_000_000, max: 90_000_000 })
  .map((n) => n / 1_000_000);
const lngArb = fc
  .integer({ min: -180_000_000, max: 180_000_000 })
  .map((n) => n / 1_000_000);

// Optional human-readable name. Under `exactOptionalPropertyTypes`, an absent
// `name` and `name: undefined` differ, so the arbitrary omits the key entirely
// when no name is generated.
const nameArb = fc.option(fc.string({ minLength: 0, maxLength: 100 }), {
  nil: undefined,
});

const locationArb: fc.Arbitrary<Location> = fc
  .tuple(latArb, lngArb, nameArb)
  .map(([lat, lng, name]) =>
    name === undefined ? { lat, lng } : { lat, lng, name },
  );

// Any non-empty string is a valid keyRef to register a generated key under.
const keyRefArb = fc.string({ minLength: 1, maxLength: 32 });

function keysFor(keyRef: string): InMemoryKeyProvider {
  const keys = new InMemoryKeyProvider();
  keys.generate(keyRef);
  return keys;
}

describe('Feature: kuruthi-thozhan, Property 29: Location encryption round-trip and non-leakage', () => {
  it('(a) round-trip: decryptLocation(encryptLocation(loc, ref, keys), keys) deep-equals loc', () => {
    fc.assert(
      fc.property(locationArb, keyRefArb, (loc, keyRef) => {
        const keys = keysFor(keyRef);

        const encrypted = encryptLocation(loc, keyRef, keys);
        const decrypted = decryptLocation(encrypted, keys);

        expect(decrypted).toEqual(loc);
        // When name was absent, it must remain absent (not present-as-undefined).
        expect('name' in decrypted).toBe('name' in loc);
        // keyRef is stored on the record (never the key material itself).
        expect(encrypted.keyRef).toBe(keyRef);
      }),
      { numRuns: 200 },
    );
  });

  it('(b) non-leakage: ciphertext contains neither the canonical plaintext JSON nor a sentinel name', () => {
    // A long, high-entropy unique token used as the location name. If the
    // ciphertext leaked the name verbatim, this distinctive token would appear.
    const sentinelArb = fc
      .uuid()
      .map((u) => `SENTINEL-${u}-${u}-do-not-leak-this-token`);

    fc.assert(
      fc.property(
        latArb,
        lngArb,
        sentinelArb,
        keyRefArb,
        (lat, lng, sentinel, keyRef) => {
          const loc: Location = { lat, lng, name: sentinel };
          const keys = keysFor(keyRef);

          const { ciphertext } = encryptLocation(loc, keyRef, keys);

          // The exact plaintext string fed to the cipher must not survive.
          expect(ciphertext).not.toContain(canonicalPlaintext(loc));
          // The distinctive sentinel name must not appear verbatim.
          expect(ciphertext).not.toContain(sentinel);
          // Structural JSON field names must not leak either.
          expect(ciphertext).not.toContain('"lat":');
          expect(ciphertext).not.toContain('"lng":');
        },
      ),
      { numRuns: 200 },
    );
  });

  it('(c) fresh IV: encrypting the same location twice differs yet both decrypt to the original', () => {
    fc.assert(
      fc.property(locationArb, keyRefArb, (loc, keyRef) => {
        const keys = keysFor(keyRef);

        const a = encryptLocation(loc, keyRef, keys);
        const b = encryptLocation(loc, keyRef, keys);

        expect(a.ciphertext).not.toBe(b.ciphertext);
        expect(decryptLocation(a, keys)).toEqual(loc);
        expect(decryptLocation(b, keys)).toEqual(loc);
      }),
      { numRuns: 200 },
    );
  });
});
