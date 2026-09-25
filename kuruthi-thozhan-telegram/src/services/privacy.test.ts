import { describe, expect, it } from 'vitest';

import type {
  DonorId,
  DonorProfile,
  Location,
  PlatformAccount,
} from '../domain/entities.js';
import {
  InMemoryKeyProvider,
  anonymizedMatchCount,
  decryptLocation,
  encryptLocation,
  revealOnAccept,
} from './privacy.js';

function newKeys(ref = 'key-1'): { keys: InMemoryKeyProvider; ref: string } {
  const keys = new InMemoryKeyProvider();
  keys.generate(ref);
  return { keys, ref };
}

describe('location encryption (task 8.1)', () => {
  it('round-trips a location with a city/district name losslessly', () => {
    const { keys, ref } = newKeys();
    const loc: Location = { lat: 13.0827, lng: 80.2707, name: 'Chennai' };

    const encrypted = encryptLocation(loc, ref, keys);
    const decrypted = decryptLocation(encrypted, keys);

    expect(decrypted).toEqual(loc);
  });

  it('round-trips a location without a name, omitting the field', () => {
    const { keys, ref } = newKeys();
    const loc: Location = { lat: -33.8688, lng: 151.2093 };

    const decrypted = decryptLocation(encryptLocation(loc, ref, keys), keys);

    expect(decrypted).toEqual(loc);
    expect('name' in decrypted).toBe(false);
  });

  it('stores the keyRef on the encrypted record (never the key)', () => {
    const { keys, ref } = newKeys('rotating-key-2024');
    const encrypted = encryptLocation(
      { lat: 1, lng: 2 },
      'rotating-key-2024',
      keys,
    );

    expect(encrypted.keyRef).toBe(ref);
  });

  it('does not leak plaintext coordinates in the ciphertext', () => {
    const { keys, ref } = newKeys();
    // A long, unique sentinel name: if the ciphertext leaked the name
    // verbatim this distinctive token would appear. Robust non-leakage is
    // asserted by checking that the exact canonical plaintext JSON (the string
    // actually encrypted) and this sentinel are both absent — rather than naive
    // substring searches for raw numbers, which false-positive on edge inputs
    // like {lat:0,lng:0} where the digit "0" appears in base64 by chance.
    const sentinel = 'SENTINEL-Bengaluru-do-not-leak-7f3a9c1e-2b8d';
    const loc: Location = { lat: 12.9716, lng: 77.5946, name: sentinel };

    const { ciphertext } = encryptLocation(loc, ref, keys);

    // The exact plaintext string fed to the cipher must not survive.
    const canonicalPlaintext = JSON.stringify({
      lat: loc.lat,
      lng: loc.lng,
      name: loc.name,
    });
    expect(ciphertext).not.toContain(canonicalPlaintext);
    // The distinctive sentinel name must not appear verbatim.
    expect(ciphertext).not.toContain(sentinel);
    // Structural field names must not leak either.
    expect(ciphertext.toLowerCase()).not.toContain('lat');
    expect(ciphertext.toLowerCase()).not.toContain('lng');
  });

  it('uses a fresh IV so repeated encryption yields different ciphertext', () => {
    const { keys, ref } = newKeys();
    const loc: Location = { lat: 19.076, lng: 72.8777 };

    const a = encryptLocation(loc, ref, keys);
    const b = encryptLocation(loc, ref, keys);

    expect(a.ciphertext).not.toBe(b.ciphertext);
    expect(decryptLocation(a, keys)).toEqual(loc);
    expect(decryptLocation(b, keys)).toEqual(loc);
  });

  it('fails authentication when the ciphertext is tampered with', () => {
    const { keys, ref } = newKeys();
    const encrypted = encryptLocation({ lat: 1, lng: 2 }, ref, keys);
    const [iv, tag, dataB64] = encrypted.ciphertext.split('.') as [
      string,
      string,
      string,
    ];
    const data = Buffer.from(dataB64, 'base64');
    const firstByte = data[0];
    if (firstByte === undefined) {
      throw new Error('expected non-empty ciphertext payload');
    }
    data[0] = firstByte ^ 0xff; // flip a byte in the ciphertext payload
    const tampered = {
      ...encrypted,
      ciphertext: [iv, tag, data.toString('base64')].join('.'),
    };

    expect(() => decryptLocation(tampered, keys)).toThrow();
  });

  it('throws for an unknown keyRef', () => {
    const { keys, ref } = newKeys();
    const encrypted = encryptLocation({ lat: 1, lng: 2 }, ref, keys);
    const otherKeys = new InMemoryKeyProvider();

    expect(() => decryptLocation(encrypted, otherKeys)).toThrow(/unknown keyRef/);
  });
});

function makeDonor(overrides: Partial<DonorProfile> = {}): DonorProfile {
  const keys = new InMemoryKeyProvider();
  keys.generate('k');
  return {
    id: 'donor-1' as DonorId,
    phoneHash: 'hash',
    bloodType: 'O_NEG',
    location: encryptLocation({ lat: 13.0827, lng: 80.2707 }, 'k', keys),
    status: 'available',
    consent: true,
    ...overrides,
  };
}

function acc(
  platform: PlatformAccount['platform'],
  platformId: string,
  donorId: DonorId = 'donor-1' as DonorId,
): PlatformAccount {
  return { platform, platformId, donorId };
}

describe('anonymizedMatchCount (task 8.3)', () => {
  it('returns 0 for no matches', () => {
    expect(anonymizedMatchCount([])).toBe(0);
  });

  it('returns the integer count of matched donors', () => {
    const matches = [makeDonor(), makeDonor(), makeDonor()];
    expect(anonymizedMatchCount(matches)).toBe(3);
  });

  it('exposes only a number, never donor identifying info or coordinates', () => {
    const result = anonymizedMatchCount([makeDonor(), makeDonor()]);
    expect(typeof result).toBe('number');
  });
});

describe('revealOnAccept (task 8.3)', () => {
  it('returns only the platform id string, never coordinates', () => {
    const donor = makeDonor();
    const revealed = revealOnAccept(donor, [acc('TELEGRAM', 'tg-123')]);

    expect(revealed).toBe('tg-123');
    expect(JSON.stringify(revealed)).not.toContain('13.0827');
    expect(JSON.stringify(revealed)).not.toContain('80.2707');
  });

  it('prefers the donor preferred platform when set', () => {
    const donor = makeDonor({
      preferredPlatform: 'WHATSAPP',
      lastInteractedPlatform: 'TELEGRAM',
    });
    const revealed = revealOnAccept(donor, [
      acc('TELEGRAM', 'tg-1'),
      acc('WHATSAPP', 'wa-9'),
    ]);

    expect(revealed).toBe('wa-9');
  });

  it('falls back to last-interacted platform when no preferred set', () => {
    const donor = makeDonor({ lastInteractedPlatform: 'DISCORD' });
    const revealed = revealOnAccept(donor, [
      acc('TELEGRAM', 'tg-1'),
      acc('DISCORD', 'dc-7'),
    ]);

    expect(revealed).toBe('dc-7');
  });

  it('falls back to the first linked account when no routing hints', () => {
    const donor = makeDonor();
    const revealed = revealOnAccept(donor, [
      acc('TELEGRAM', 'tg-first'),
      acc('WHATSAPP', 'wa-second'),
    ]);

    expect(revealed).toBe('tg-first');
  });

  it('ignores platform accounts belonging to other donors', () => {
    const donor = makeDonor();
    const revealed = revealOnAccept(donor, [
      acc('TELEGRAM', 'other', 'donor-2' as DonorId),
      acc('WHATSAPP', 'mine'),
    ]);

    expect(revealed).toBe('mine');
  });

  it('throws when the donor has no linked platform account', () => {
    const donor = makeDonor();
    expect(() => revealOnAccept(donor, [])).toThrow();
  });
});

// Property-based tests for location encryption (Property 29, task 8.2) live in
// the co-located file `privacy.location.pbt.test.ts`.
