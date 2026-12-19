import { describe, expect, it } from 'vitest';

import type {
  DonorId,
  DonorProfile,
  EncryptedLocation,
} from '../domain/entities.js';
import type { Platform } from '../domain/types.js';
import {
  InMemoryDonorStore,
  hashPhone,
  normalizePhone,
  resolveIdentity,
  selectRoutingPlatform,
} from './identity.js';

/**
 * Unit tests for cross-platform identity resolution (Req 7.2, 7.4, 7.5).
 * Property-based coverage lives in the optional task 9.2 (Property 35); these
 * examples pin down phone normalization, salted-hash unification, single-profile
 * resolution across platforms, and the preferred/last-interacted routing order.
 */

const SALT = 'test-salt';

const stubLocation: EncryptedLocation = {
  ciphertext: 'iv.tag.data',
  keyRef: 'k1',
};

function donor(overrides: Partial<DonorProfile> & { phoneHash: string }): DonorProfile {
  return {
    id: 'donor-1' as DonorId,
    bloodType: 'O_NEG',
    location: stubLocation,
    status: 'available',
    consent: true,
    ...overrides,
  };
}

describe('normalizePhone', () => {
  it('strips formatting and normalizes 10-digit/leading-0 Indian numbers to 91+10 digits', () => {
    expect(normalizePhone('+91 98765-43210')).toBe('919876543210');
    expect(normalizePhone('(987) 654.3210')).toBe('919876543210');
    expect(normalizePhone('09876543210')).toBe('919876543210');
  });

  it('maps different formattings of the same number to one canonical form', () => {
    const canonical = '919876543210';
    expect(normalizePhone('+919876543210')).toBe(canonical);
    expect(normalizePhone('919876543210')).toBe(canonical);
    expect(normalizePhone('+91-98765-43210')).toBe(canonical);
  });

  it('throws when there are no digits', () => {
    expect(() => normalizePhone('+-- ()')).toThrow();
    expect(() => normalizePhone('')).toThrow();
  });
});

describe('hashPhone', () => {
  it('is deterministic for the same number and salt', () => {
    expect(hashPhone('+919876543210', SALT)).toBe(hashPhone('+919876543210', SALT));
  });

  it('produces the same hash for different formattings of the same number', () => {
    expect(hashPhone('+91 98765 43210', SALT)).toBe(hashPhone('919876543210', SALT));
  });

  it('produces different hashes for different numbers', () => {
    expect(hashPhone('919876543210', SALT)).not.toBe(hashPhone('919876543211', SALT));
  });

  it('produces different hashes under different salts (salting is effective)', () => {
    expect(hashPhone('919876543210', 'salt-a')).not.toBe(
      hashPhone('919876543210', 'salt-b'),
    );
  });

  it('does not expose the raw or normalized phone number in the hash', () => {
    const hash = hashPhone('919876543210', SALT);
    expect(hash).not.toContain('919876543210');
    expect(hash).toMatch(/^[0-9a-f]{64}$/); // hex SHA-256
  });
});

describe('resolveIdentity', () => {
  it('returns the single profile matching a phone number', () => {
    const phoneHash = hashPhone('+919876543210', SALT);
    const profile = donor({ phoneHash });
    const store = new InMemoryDonorStore([profile]);

    expect(resolveIdentity('+919876543210', SALT, store)).toBe(profile);
  });

  it('resolves to the same donor regardless of phone formatting', () => {
    const phoneHash = hashPhone('919876543210', SALT);
    const profile = donor({ phoneHash });
    const store = new InMemoryDonorStore([profile]);

    expect(resolveIdentity('+91 98765-43210', SALT, store)).toBe(profile);
  });

  it('unifies multiple platform accounts on the same phone to one profile', () => {
    // Both a Telegram and a WhatsApp registration share one phone number, so
    // both resolve to a single DonorProfile (Req 7.4).
    const phoneHash = hashPhone('919876543210', SALT);
    const unified = donor({ id: 'unified' as DonorId, phoneHash });
    const store = new InMemoryDonorStore([unified]);

    const fromTelegram = resolveIdentity('+919876543210', SALT, store);
    const fromWhatsApp = resolveIdentity('91 98765 43210', SALT, store);
    expect(fromTelegram).toBe(unified);
    expect(fromWhatsApp).toBe(unified);
    expect(fromTelegram).toBe(fromWhatsApp);
  });

  it('returns undefined when no donor has registered the number', () => {
    const store = new InMemoryDonorStore();
    expect(resolveIdentity('+919876543210', SALT, store)).toBeUndefined();
  });
});

describe('InMemoryDonorStore', () => {
  it('keeps a single profile per phone hash (no duplicates)', () => {
    const phoneHash = hashPhone('919876543210', SALT);
    const first = donor({ id: 'first' as DonorId, phoneHash });
    const second = donor({ id: 'second' as DonorId, phoneHash });
    const store = new InMemoryDonorStore();

    store.add(first);
    store.add(second);

    expect(store.findByPhoneHash(phoneHash)).toBe(second);
  });
});

describe('selectRoutingPlatform', () => {
  const preferred: Platform = 'WHATSAPP';
  const lastInteracted: Platform = 'TELEGRAM';

  it('uses the preferred platform when set', () => {
    const profile = donor({
      phoneHash: 'h',
      preferredPlatform: preferred,
      lastInteractedPlatform: lastInteracted,
    });
    expect(selectRoutingPlatform(profile)).toBe(preferred);
  });

  it('falls back to last-interacted platform when no preferred is set', () => {
    const profile = donor({
      phoneHash: 'h',
      lastInteractedPlatform: lastInteracted,
    });
    expect(selectRoutingPlatform(profile)).toBe(lastInteracted);
  });

  it('returns undefined when neither platform is known', () => {
    const profile = donor({ phoneHash: 'h' });
    expect(selectRoutingPlatform(profile)).toBeUndefined();
  });
});
