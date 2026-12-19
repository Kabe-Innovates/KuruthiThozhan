/**
 * Privacy / data-layer service for KuruthiThozhan.
 *
 * Responsibilities (design "Privacy / Data Layer"):
 *  - Encryption at rest for donor location (Req 6.1).
 *  - (Later, task 8.3) anonymized match exposure and on-accept reveal.
 *  - (Later, task 8.6) retention purge and deletion/deactivation.
 *
 * This task (8.1) implements only the encryption boundary: turning a plaintext
 * {@link Location} into an {@link EncryptedLocation} for persistence, and
 * recovering the plaintext {@link Location} transiently for in-memory matching.
 * Plaintext coordinates exist only inside these calls and are never emitted
 * outward or persisted in readable form (Req 6.1).
 *
 * Encryption uses AES-256-GCM (authenticated encryption) from Node's built-in
 * `crypto` module. The 256-bit key is never stored on the
 * {@link EncryptedLocation}; only a `keyRef` is, and the actual key material is
 * resolved through a {@link KeyProvider}. This keeps the encryption key out of
 * the persisted record and lets keys be rotated by reference.
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

import type { PlatformId } from '../adapters/port.js';
import type {
  DonorProfile,
  EncryptedLocation,
  InteractionRecord,
  Location,
  PlatformAccount,
} from '../domain/entities.js';

/** Authenticated cipher used for location encryption at rest. */
const ALGORITHM = 'aes-256-gcm';
/** AES-256 key length in bytes. */
const KEY_BYTES = 32;
/** Recommended GCM nonce/IV length in bytes. */
const IV_BYTES = 12;
/** GCM authentication tag length in bytes. */
const AUTH_TAG_BYTES = 16;
/** Separator between the IV, auth tag, and ciphertext segments. */
const SEGMENT_SEPARATOR = '.';

/**
 * Resolves opaque key references to raw key material. Implementations might be
 * backed by a KMS, an environment-provided secret, or (for tests/dev) an
 * in-memory map. The encrypted record only ever stores the `keyRef`, so the
 * key itself never leaves this boundary.
 */
export interface KeyProvider {
  /**
   * Returns the 32-byte AES key for the given reference.
   * @throws if the reference is unknown or the key is not 32 bytes.
   */
  getKey(keyRef: string): Buffer;
}

/**
 * Simple in-memory {@link KeyProvider}. Suitable for tests, local development,
 * and as a base that production code can swap for a KMS-backed provider without
 * touching the encrypt/decrypt functions.
 */
export class InMemoryKeyProvider implements KeyProvider {
  private readonly keys = new Map<string, Buffer>();

  /**
   * @param initial Optional initial set of `keyRef -> key` entries. Each key
   *   must be exactly 32 bytes.
   */
  constructor(initial?: Readonly<Record<string, Buffer>>) {
    if (initial) {
      for (const [ref, key] of Object.entries(initial)) {
        this.register(ref, key);
      }
    }
  }

  /** Registers a 32-byte key under `keyRef`. */
  register(keyRef: string, key: Buffer): void {
    if (key.length !== KEY_BYTES) {
      throw new Error(
        `key for "${keyRef}" must be ${KEY_BYTES} bytes, got ${key.length}`,
      );
    }
    this.keys.set(keyRef, Buffer.from(key));
  }

  /**
   * Generates and registers a fresh random 32-byte key under `keyRef`,
   * returning the same `keyRef` for convenience.
   */
  generate(keyRef: string): string {
    this.register(keyRef, randomBytes(KEY_BYTES));
    return keyRef;
  }

  getKey(keyRef: string): Buffer {
    const key = this.keys.get(keyRef);
    if (!key) {
      throw new Error(`unknown keyRef: "${keyRef}"`);
    }
    return key;
  }
}

/**
 * Canonical, lossless serialization of a {@link Location}. Object key order is
 * fixed and the optional `name` field is included only when present, so that
 * `decrypt(encrypt(loc))` deep-equals the original `loc`.
 */
function serializeLocation(location: Location): string {
  const ordered: { lat: number; lng: number; name?: string } = {
    lat: location.lat,
    lng: location.lng,
  };
  if (location.name !== undefined) {
    ordered.name = location.name;
  }
  return JSON.stringify(ordered);
}

/**
 * Inverse of {@link serializeLocation}. Reconstructs a {@link Location},
 * omitting `name` entirely when it was absent (honouring
 * `exactOptionalPropertyTypes`).
 */
function deserializeLocation(plaintext: string): Location {
  const parsed = JSON.parse(plaintext) as {
    lat: number;
    lng: number;
    name?: string;
  };
  return parsed.name === undefined
    ? { lat: parsed.lat, lng: parsed.lng }
    : { lat: parsed.lat, lng: parsed.lng, name: parsed.name };
}

/**
 * Encrypts a plaintext {@link Location} for storage at rest (Req 6.1).
 *
 * A fresh random IV is generated per call, so encrypting the same location
 * twice yields different ciphertext. The returned `ciphertext` packs the IV,
 * GCM auth tag, and ciphertext as base64 segments and contains no readable
 * coordinates.
 *
 * @param location Plaintext location (exists only transiently in memory).
 * @param keyRef Reference to the key used to encrypt; stored on the result.
 * @param keys Provider that resolves `keyRef` to raw key material.
 */
export function encryptLocation(
  location: Location,
  keyRef: string,
  keys: KeyProvider,
  aad?: string,
): EncryptedLocation {
  const key = keys.getKey(keyRef);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_BYTES,
  });
  if (aad !== undefined) {
    cipher.setAAD(Buffer.from(aad, 'utf8'));
  }

  const plaintext = Buffer.from(serializeLocation(location), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const ciphertext = [
    iv.toString('base64'),
    authTag.toString('base64'),
    encrypted.toString('base64'),
  ].join(SEGMENT_SEPARATOR);

  return { ciphertext, keyRef };
}

/**
 * Decrypts an {@link EncryptedLocation} back to its plaintext {@link Location}
 * for in-memory vicinity matching (Req 6.1). The recovered plaintext must never
 * be persisted or emitted outward.
 *
 * The round-trip is lossless: `decryptLocation(encryptLocation(loc, ref, k), k)`
 * deep-equals `loc`. GCM authentication fails (throws) if the ciphertext, IV,
 * tag, or key do not match, so tampering or a wrong key is detected.
 *
 * @param encrypted The encrypted-at-rest location record.
 * @param keys Provider that resolves the record's `keyRef` to key material.
 * @param aad Optional additional authenticated data that must match encryption.
 */
export function decryptLocation(
  encrypted: EncryptedLocation,
  keys: KeyProvider,
  aad?: string,
): Location {
  const key = keys.getKey(encrypted.keyRef);
  const segments = encrypted.ciphertext.split(SEGMENT_SEPARATOR);
  if (segments.length !== 3) {
    throw new Error('malformed ciphertext: expected iv.tag.data segments');
  }
  const [ivB64, tagB64, dataB64] = segments as [string, string, string];

  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(tagB64, 'base64');
  const data = Buffer.from(dataB64, 'base64');

  if (iv.length !== IV_BYTES) {
    throw new Error(`malformed ciphertext: expected ${IV_BYTES}-byte IV, got ${iv.length}`);
  }
  if (authTag.length !== AUTH_TAG_BYTES) {
    throw new Error(
      `malformed ciphertext: expected ${AUTH_TAG_BYTES}-byte auth tag, got ${authTag.length}`,
    );
  }

  const decipher = createDecipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_BYTES,
  });
  decipher.setAuthTag(authTag);
  if (aad !== undefined) {
    decipher.setAAD(Buffer.from(aad, 'utf8'));
  }

  const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
  return deserializeLocation(decrypted.toString('utf8'));
}

/**
 * Returns ONLY the integer number of matched donors, with no donor-identifying
 * information and no coordinates (Req 6.2, 6.3; Property 30).
 *
 * Before a donor has accepted an alert, the requesting hospital must see the
 * pool of available matches solely as an anonymized count — never contact
 * details, platform identifiers, or location (Req 6.2, 6.3). This function is
 * the privacy boundary that enforces that: it accepts the collection of
 * matched donors/candidates and collapses it to a bare count, structurally
 * discarding every other attribute.
 *
 * It is intentionally generic over the element type so it can count whatever
 * representation the matching engine produces (donors, match records, etc.)
 * while guaranteeing nothing but the cardinality can leak through its return
 * type (`number`).
 *
 * @param matches The matched donors/candidates to count.
 * @returns The non-negative integer count of matches.
 */
export function anonymizedMatchCount(matches: readonly unknown[]): number {
  return matches.length;
}

/**
 * On acceptance, reveals ONLY the accepting donor's platform identifier to the
 * requesting hospital — never location/coordinates or any other field
 * (Req 6.4; Property 31).
 *
 * A {@link DonorProfile} does not itself carry a platform id (that lives on
 * {@link PlatformAccount}, since one donor may link several platform accounts —
 * Req 7.4). So this function takes the donor together with their linked
 * platform accounts and returns the single {@link PlatformId} the hospital
 * should be given. The return type is a bare string, so by construction no
 * coordinates or other donor data can be exposed through this boundary.
 *
 * Which account is revealed follows the same routing precedence used elsewhere
 * for outbound contact (Req 7.4, 7.5): the donor's preferred platform if set,
 * otherwise their most-recently-interacted platform, otherwise the first
 * linked account.
 *
 * @param donor The donor who accepted the alert.
 * @param platformAccounts The donor's linked platform accounts.
 * @returns The platform identifier to share with the hospital — nothing else.
 * @throws if no platform account belongs to the donor.
 */
export function revealOnAccept(
  donor: DonorProfile,
  platformAccounts: readonly PlatformAccount[],
): PlatformId {
  const own = platformAccounts.filter((acc) => acc.donorId === donor.id);
  if (own.length === 0) {
    throw new Error(
      `no platform account linked to donor "${donor.id}" to reveal`,
    );
  }

  const preferred =
    donor.preferredPlatform !== undefined
      ? own.find((acc) => acc.platform === donor.preferredPlatform)
      : undefined;
  const lastInteracted =
    donor.lastInteractedPlatform !== undefined
      ? own.find((acc) => acc.platform === donor.lastInteractedPlatform)
      : undefined;

  const chosen = preferred ?? lastInteracted ?? own[0]!;
  return chosen.platformId;
}

/** Retention period for donor interaction history (Req 6.5). */
export const INTERACTION_RETENTION_DAYS = 90;

/**
 * Computes the cutoff timestamp before which interaction history must be purged.
 */
export function retentionCutoff(
  now: Date,
  retentionDays: number = INTERACTION_RETENTION_DAYS,
): Date {
  return new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
}

/**
 * Purges interaction history records aged >= `retentionDays` (default 90 days).
 */
export function purgeInteractionHistory(
  records: readonly InteractionRecord[],
  now: Date,
  retentionDays: number = INTERACTION_RETENTION_DAYS,
): { readonly kept: InteractionRecord[]; readonly purgedCount: number } {
  const cutoffMs = retentionCutoff(now, retentionDays).getTime();
  const kept: InteractionRecord[] = [];
  let purgedCount = 0;

  for (const record of records) {
    if (record.createdAt.getTime() <= cutoffMs) {
      purgedCount += 1;
    } else {
      kept.push(record);
    }
  }

  return { kept, purgedCount };
}
