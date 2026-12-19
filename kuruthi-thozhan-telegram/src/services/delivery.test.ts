/**
 * Unit tests for the delivery retry / preferred-platform failover service
 * (task 15.8). These verify the Req 7.7 policy — up to 3 attempts within a
 * 60-second budget, then failover to the donor's next preferred platform —
 * together with the identity-routing order (Req 7.4, 7.5).
 *
 * A virtual clock is used so no real time elapses: the injected `delay`
 * advances the clock the requested number of milliseconds, letting the
 * RETRY_WINDOW_MS budget be exercised deterministically.
 */

import { describe, expect, it } from 'vitest';

import type {
  DeliveryResult,
  OutboundMessage,
  PlatformAdapter,
  PlatformId,
  PlatformPayload,
} from '../adapters/port.js';
import type { DonorProfile, PlatformAccount } from '../domain/entities.js';
import type { Platform } from '../domain/types.js';
import {
  MAX_ATTEMPTS,
  RETRY_WINDOW_MS,
  deliverWithRetry,
} from './delivery.js';

/** A virtual clock whose time only advances when `delay` is awaited. */
function virtualClock(): { now: () => number; delay: (ms: number) => Promise<void> } {
  let t = 0;
  return {
    now: () => t,
    delay: (ms: number) => {
      t += ms;
      return Promise.resolve();
    },
  };
}

/**
 * Builds a fake adapter that fails its first `failTimes` sends then succeeds.
 * Records every recipient/attempt for assertions.
 */
function fakeAdapter(
  platform: Platform,
  failTimes: number,
): PlatformAdapter & { calls: number } {
  const adapter = {
    platform,
    calls: 0,
    parseInbound() {
      throw new Error('not used');
    },
    render(msg: OutboundMessage): PlatformPayload {
      return { platform, payload: msg, source: msg };
    },
    async send(recipient: PlatformId): Promise<DeliveryResult> {
      adapter.calls += 1;
      const ok = adapter.calls > failTimes;
      return ok
        ? { ok, platform, recipient }
        : { ok, platform, recipient, error: `unreachable (${platform})` };
    },
    supportsQuickReplies() {
      return true;
    },
  };
  return adapter;
}

const message: OutboundMessage = { body: 'Urgent blood request' };

function donor(overrides: Partial<DonorProfile> = {}): DonorProfile {
  return {
    id: 'd1' as DonorProfile['id'],
    phoneHash: 'hash',
    bloodType: 'O_NEG',
    location: { ciphertext: 'x', keyRef: 'k' },
    status: 'available',
    consent: true,
    ...overrides,
  };
}

function account(platform: Platform, platformId: string): PlatformAccount {
  return { platform, platformId, donorId: 'd1' as PlatformAccount['donorId'] };
}

describe('deliverWithRetry', () => {
  it('succeeds on the first attempt to the preferred platform without failover', async () => {
    const tg = fakeAdapter('TELEGRAM', 0);
    const clock = virtualClock();
    const result = await deliverWithRetry(
      message,
      donor({ preferredPlatform: 'TELEGRAM' }),
      [account('TELEGRAM', 'tg-1'), account('WHATSAPP', 'wa-1')],
      { adapters: new Map([['TELEGRAM', tg]]), ...clock },
    );

    expect(result.ok).toBe(true);
    expect(result.platform).toBe('TELEGRAM');
    expect(result.recipient).toBe('tg-1');
    expect(result.attempts).toBe(1);
    expect(result.failedOver).toBe(false);
    expect(result.platformsAttempted).toEqual(['TELEGRAM']);
    expect(tg.calls).toBe(1);
  });

  it('retries up to MAX_ATTEMPTS on a flaky platform then succeeds within the window', async () => {
    const tg = fakeAdapter('TELEGRAM', MAX_ATTEMPTS - 1); // fail twice, succeed on 3rd
    const clock = virtualClock();
    const result = await deliverWithRetry(
      message,
      donor({ preferredPlatform: 'TELEGRAM' }),
      [account('TELEGRAM', 'tg-1')],
      { adapters: new Map([['TELEGRAM', tg]]), ...clock },
    );

    expect(result.ok).toBe(true);
    expect(result.attempts).toBe(MAX_ATTEMPTS);
    expect(result.failedOver).toBe(false);
    expect(tg.calls).toBe(MAX_ATTEMPTS);
    // All retries happened within the 60s budget.
    expect(clock.now()).toBeLessThan(RETRY_WINDOW_MS);
  });

  it('fails over to the next preferred platform after exhausting retries on the first', async () => {
    const tg = fakeAdapter('TELEGRAM', Infinity); // always fails
    const wa = fakeAdapter('WHATSAPP', 0); // succeeds immediately
    const clock = virtualClock();
    const result = await deliverWithRetry(
      message,
      donor({ preferredPlatform: 'TELEGRAM', lastInteractedPlatform: 'WHATSAPP' }),
      [account('TELEGRAM', 'tg-1'), account('WHATSAPP', 'wa-1')],
      {
        adapters: new Map([
          ['TELEGRAM', tg],
          ['WHATSAPP', wa],
        ]),
        ...clock,
      },
    );

    expect(result.ok).toBe(true);
    expect(result.platform).toBe('WHATSAPP');
    expect(result.recipient).toBe('wa-1');
    expect(result.failedOver).toBe(true);
    expect(result.platformsAttempted).toEqual(['TELEGRAM', 'WHATSAPP']);
    expect(tg.calls).toBe(MAX_ATTEMPTS); // tried 3 times before failover
  });

  it('reports failure with failover context when all platforms are unreachable', async () => {
    const tg = fakeAdapter('TELEGRAM', Infinity);
    const wa = fakeAdapter('WHATSAPP', Infinity);
    const clock = virtualClock();
    const result = await deliverWithRetry(
      message,
      donor({ preferredPlatform: 'TELEGRAM', lastInteractedPlatform: 'WHATSAPP' }),
      [account('TELEGRAM', 'tg-1'), account('WHATSAPP', 'wa-1')],
      {
        adapters: new Map([
          ['TELEGRAM', tg],
          ['WHATSAPP', wa],
        ]),
        ...clock,
      },
    );

    expect(result.ok).toBe(false);
    expect(result.failedOver).toBe(true);
    expect(result.platformsAttempted).toEqual(['TELEGRAM', 'WHATSAPP']);
    expect(tg.calls).toBe(MAX_ATTEMPTS);
    expect(wa.calls).toBe(MAX_ATTEMPTS);
  });

  it('routes using preferred platform first, then last-interacted', async () => {
    const tg = fakeAdapter('TELEGRAM', Infinity);
    const dc = fakeAdapter('DISCORD', 0);
    const clock = virtualClock();
    const result = await deliverWithRetry(
      message,
      // preferred DISCORD should be tried before last-interacted TELEGRAM
      donor({ preferredPlatform: 'DISCORD', lastInteractedPlatform: 'TELEGRAM' }),
      [account('TELEGRAM', 'tg-1'), account('DISCORD', 'dc-1')],
      {
        adapters: new Map([
          ['TELEGRAM', tg],
          ['DISCORD', dc],
        ]),
        ...clock,
      },
    );

    expect(result.ok).toBe(true);
    expect(result.platform).toBe('DISCORD');
    expect(result.failedOver).toBe(false);
    expect(result.platformsAttempted).toEqual(['DISCORD']);
    expect(tg.calls).toBe(0);
  });

  it('falls back to last-interacted platform when no preferred is set', async () => {
    const wa = fakeAdapter('WHATSAPP', 0);
    const clock = virtualClock();
    const result = await deliverWithRetry(
      message,
      donor({ lastInteractedPlatform: 'WHATSAPP' }),
      [account('WHATSAPP', 'wa-1'), account('TELEGRAM', 'tg-1')],
      { adapters: new Map([['WHATSAPP', wa]]), ...clock },
    );

    expect(result.ok).toBe(true);
    expect(result.platform).toBe('WHATSAPP');
    expect(result.platformsAttempted[0]).toBe('WHATSAPP');
  });

  it('skips a platform with no registered adapter and delivers via the next available platform', async () => {
    // Preferred TELEGRAM has no adapter; skip it without counting as a failed attempt.
    const wa = fakeAdapter('WHATSAPP', 0);
    const clock = virtualClock();
    const result = await deliverWithRetry(
      message,
      donor({ preferredPlatform: 'TELEGRAM', lastInteractedPlatform: 'WHATSAPP' }),
      [account('TELEGRAM', 'tg-1'), account('WHATSAPP', 'wa-1')],
      { adapters: new Map([['WHATSAPP', wa]]), ...clock },
    );

    expect(result.ok).toBe(true);
    expect(result.platform).toBe('WHATSAPP');
    expect(result.failedOver).toBe(false);
    expect(result.platformsAttempted).toEqual(['WHATSAPP']);
  });

  it('throws when the donor has no linked platform accounts', async () => {
    await expect(
      deliverWithRetry(message, donor(), [], { adapters: new Map() }),
    ).rejects.toThrow(/no linked platform accounts/);
  });
});
