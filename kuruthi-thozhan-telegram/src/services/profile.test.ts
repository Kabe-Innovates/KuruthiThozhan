import { describe, expect, it } from 'vitest';
import {
  COOLDOWN_DAYS,
  computeCooldownEnd,
  expireCooldowns,
  setAvailability,
  updateProfile,
  validateLastDonationDate,
} from './profile.js';
import type { DonorId, DonorProfile, EncryptedLocation } from '../domain/entities.js';

/**
 * Unit tests for cooldown date arithmetic and last-donation date validation
 * (Req 2.3, 2.4). Property-based coverage lives in the optional tasks 7.2/7.3;
 * these examples pin down the exact +56-day arithmetic and the inclusive
 * validation boundaries (0 days and 56 days past).
 */

const MS_PER_DAY = 24 * 60 * 60 * 1000;

describe('computeCooldownEnd', () => {
  it('adds exactly 90 days to the last-donation date', () => {
    const last = new Date('2024-01-01T00:00:00.000Z');
    const end = computeCooldownEnd(last);
    expect(end.toISOString()).toBe('2024-03-31T00:00:00.000Z'); // +90 days (2024 is leap year)
    expect(end.getTime() - last.getTime()).toBe(COOLDOWN_DAYS * MS_PER_DAY);
  });

  it('preserves the time-of-day component', () => {
    const last = new Date('2024-03-15T13:45:30.250Z');
    const end = computeCooldownEnd(last);
    expect(end.getTime() - last.getTime()).toBe(COOLDOWN_DAYS * MS_PER_DAY);
  });

  it('does not mutate the input date', () => {
    const last = new Date('2024-01-01T00:00:00.000Z');
    const before = last.getTime();
    computeCooldownEnd(last);
    expect(last.getTime()).toBe(before);
  });

  it('crosses a leap-day boundary correctly', () => {
    // 2024 is a leap year; Jan 5 + 90 days lands on April 4.
    const last = new Date('2024-01-05T00:00:00.000Z');
    const end = computeCooldownEnd(last);
    expect(end.toISOString()).toBe('2024-04-04T00:00:00.000Z');
  });
});

describe('validateLastDonationDate', () => {
  const now = new Date('2024-06-01T12:00:00.000Z');

  it('accepts the current instant (0 days past)', () => {
    expect(validateLastDonationDate(now, now)).toBe(true);
  });

  it('accepts a date within the last 56 days', () => {
    const date = new Date(now.getTime() - 30 * MS_PER_DAY);
    expect(validateLastDonationDate(date, now)).toBe(true);
  });

  it('accepts a date exactly 56 days in the past (inclusive boundary)', () => {
    const date = new Date(now.getTime() - COOLDOWN_DAYS * MS_PER_DAY);
    expect(validateLastDonationDate(date, now)).toBe(true);
  });

  it('rejects a date more than 56 days in the past', () => {
    const date = new Date(now.getTime() - COOLDOWN_DAYS * MS_PER_DAY - 1);
    expect(validateLastDonationDate(date, now)).toBe(false);
  });

  it('rejects a 91-days-past date', () => {
    const date = new Date(now.getTime() - (COOLDOWN_DAYS + 1) * MS_PER_DAY);
    expect(validateLastDonationDate(date, now)).toBe(false);
  });

  it('rejects a future date', () => {
    const date = new Date(now.getTime() + 1);
    expect(validateLastDonationDate(date, now)).toBe(false);
  });

  it('rejects a far-future date', () => {
    const date = new Date(now.getTime() + 10 * MS_PER_DAY);
    expect(validateLastDonationDate(date, now)).toBe(false);
  });

  it('rejects an invalid Date value', () => {
    expect(validateLastDonationDate(new Date('not-a-date'), now)).toBe(false);
  });
});

/**
 * Unit tests for the task 7.4 availability/profile-update/cooldown-expiry
 * operations (Req 2.1, 2.2, 2.6; Properties 8, 9, 12). Property-based coverage
 * lives in the optional tasks 7.5/7.6/7.7; these examples pin down the status
 * domain, change fidelity, cooldown derivation/clearing, and the expiry pass.
 */

const encLoc = (ref: string): EncryptedLocation => ({
  ciphertext: `cipher-${ref}`,
  keyRef: ref,
});

const baseDonor = (overrides: Partial<DonorProfile> = {}): DonorProfile => ({
  id: 'donor-1' as DonorId,
  phoneHash: 'hash-1',
  bloodType: 'O_NEG',
  location: encLoc('k1'),
  status: 'available',
  consent: true,
  ...overrides,
});

describe('setAvailability - status domain (Property 9, Req 2.2)', () => {
  const now = new Date('2024-06-01T12:00:00.000Z');

  it.each(['available', 'unavailable'])(
    'accepts the non-cooldown status %s',
    (status) => {
      const result = setAvailability(baseDonor(), status, undefined, now);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.status).toBe(status);
    },
  );

  it.each(['Available', 'AVAILABLE', 'busy', '', 'cooldown ', 'donate'])(
    'rejects the invalid status "%s"',
    (status) => {
      const result = setAvailability(baseDonor(), status, undefined, now);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.reason).toBe('invalid-status');
    },
  );
});

describe('setAvailability - cooldown handling (Req 2.3, 2.4)', () => {
  const now = new Date('2024-06-01T12:00:00.000Z');

  it('sets cooldownEndDate to last donation + 56 days', () => {
    const last = new Date('2024-05-20T00:00:00.000Z');
    const result = setAvailability(baseDonor(), 'cooldown', last, now);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.status).toBe('cooldown');
    expect(result.value.cooldownEndDate?.getTime()).toBe(
      computeCooldownEnd(last).getTime(),
    );
  });

  it('rejects cooldown without a last donation date', () => {
    const result = setAvailability(baseDonor(), 'cooldown', undefined, now);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.reason).toBe('missing-last-donation-date');
  });

  it('rejects cooldown with a future last donation date', () => {
    const future = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const result = setAvailability(baseDonor(), 'cooldown', future, now);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.reason).toBe('invalid-last-donation-date');
  });

  it('clears a stale cooldownEndDate when moving to available', () => {
    const inCooldown = baseDonor({
      status: 'cooldown',
      cooldownEndDate: new Date('2024-07-15T00:00:00.000Z'),
    });
    const result = setAvailability(inCooldown, 'available', undefined, now);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.status).toBe('available');
    expect(result.value.cooldownEndDate).toBeUndefined();
  });

  it('does not mutate the input profile', () => {
    const donor = baseDonor();
    setAvailability(donor, 'cooldown', new Date('2024-05-20T00:00:00.000Z'), now);
    expect(donor.status).toBe('available');
    expect(donor.cooldownEndDate).toBeUndefined();
  });
});

describe('updateProfile - change fidelity (Property 8, Req 2.1)', () => {
  it('applies exactly the supplied changes and preserves the rest', () => {
    const donor = baseDonor();
    const newLoc = encLoc('k2');
    const updated = updateProfile(donor, {
      location: newLoc,
      status: 'unavailable',
      preferredPlatform: 'WHATSAPP',
    });
    expect(updated.location).toBe(newLoc);
    expect(updated.status).toBe('unavailable');
    expect(updated.preferredPlatform).toBe('WHATSAPP');
    // unchanged fields preserved
    expect(updated.id).toBe(donor.id);
    expect(updated.phoneHash).toBe(donor.phoneHash);
    expect(updated.bloodType).toBe(donor.bloodType);
    expect(updated.consent).toBe(donor.consent);
  });

  it('an empty change set returns an equal profile', () => {
    const donor = baseDonor({ preferredPlatform: 'TELEGRAM' });
    expect(updateProfile(donor, {})).toEqual(donor);
  });

  it('does not mutate the input profile', () => {
    const donor = baseDonor();
    updateProfile(donor, { status: 'unavailable' });
    expect(donor.status).toBe('available');
  });
});

describe('expireCooldowns (Property 12, Req 2.6)', () => {
  const now = new Date('2024-06-01T12:00:00.000Z');

  it('flips expired cooldown donors to available and notifies them', () => {
    const expired = baseDonor({
      id: 'donor-expired' as DonorId,
      status: 'cooldown',
      cooldownEndDate: new Date(now.getTime() - 1),
    });
    const { donors, notifications } = expireCooldowns(now, [expired]);
    expect(donors[0]!.status).toBe('available');
    expect(donors[0]!.cooldownEndDate).toBeUndefined();
    expect(notifications).toHaveLength(1);
    expect(notifications[0]!.donorId).toBe('donor-expired');
  });

  it('treats a cooldown ending exactly at now as expired (inclusive)', () => {
    const atBoundary = baseDonor({
      status: 'cooldown',
      cooldownEndDate: new Date(now.getTime()),
    });
    const { donors, notifications } = expireCooldowns(now, [atBoundary]);
    expect(donors[0]!.status).toBe('available');
    expect(notifications).toHaveLength(1);
  });

  it('leaves donors whose cooldown has not yet ended untouched', () => {
    const future = baseDonor({
      status: 'cooldown',
      cooldownEndDate: new Date(now.getTime() + 60_000),
    });
    const { donors, notifications } = expireCooldowns(now, [future]);
    expect(donors[0]).toBe(future);
    expect(notifications).toHaveLength(0);
  });

  it('ignores non-cooldown donors even with a stale end date', () => {
    const unavailable = baseDonor({
      status: 'unavailable',
      cooldownEndDate: new Date(now.getTime() - 1),
    });
    const available = baseDonor({ id: 'd2' as DonorId, status: 'available' });
    const { donors, notifications } = expireCooldowns(now, [
      unavailable,
      available,
    ]);
    expect(donors[0]).toBe(unavailable);
    expect(donors[1]).toBe(available);
    expect(notifications).toHaveLength(0);
  });

  it('preserves order and only notifies the expired subset', () => {
    const a = baseDonor({
      id: 'a' as DonorId,
      status: 'cooldown',
      cooldownEndDate: new Date(now.getTime() - 5),
    });
    const b = baseDonor({ id: 'b' as DonorId, status: 'available' });
    const c = baseDonor({
      id: 'c' as DonorId,
      status: 'cooldown',
      cooldownEndDate: new Date(now.getTime() + 5),
    });
    const { donors, notifications } = expireCooldowns(now, [a, b, c]);
    expect(donors.map((d) => d.id)).toEqual(['a', 'b', 'c']);
    expect(donors[0]!.status).toBe('available');
    expect(donors[2]!.status).toBe('cooldown');
    expect(notifications.map((n) => n.donorId)).toEqual(['a']);
  });

  it('does not mutate input donors', () => {
    const expired = baseDonor({
      status: 'cooldown',
      cooldownEndDate: new Date(now.getTime() - 1),
    });
    expireCooldowns(now, [expired]);
    expect(expired.status).toBe('cooldown');
    expect(expired.cooldownEndDate).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Property-based tests
// ---------------------------------------------------------------------------

import fc from 'fast-check';

/**
 * Property 10 (design.md): for any valid last-donation date, the computed
 * cooldown end date equals that date plus exactly 56 days. The arithmetic is
 * performed in absolute UTC milliseconds, so the test pins down two things:
 *
 *   (a) the delta `end - input` is exactly `COOLDOWN_DAYS * 86_400_000` ms
 *       for every generated Date (Req 2.3);
 *   (b) `computeCooldownEnd` does not mutate its input (the function is pure).
 *
 * Dates are sampled across a wide-but-reasonable range (1970-01-01 through
 * 2100-01-01 UTC) so coverage includes leap years, DST boundaries in
 * non-UTC zones, and millisecond-precision time-of-day values. Both
 * sub-properties run with at least 100 fast-check cases.
 */
describe('Feature: kuruthi-thozhan, Property 10: Cooldown end-date arithmetic', () => {
  const COOLDOWN_MS = COOLDOWN_DAYS * MS_PER_DAY;

  // A broad, deterministic range of last-donation Dates. fc.date covers the
  // full timeline; we constrain it so generated cases stay within timestamps
  // any JS Date can represent comfortably while still spanning leap years.
  const lastDonationDate = fc.date({
    min: new Date('1970-01-01T00:00:00.000Z'),
    max: new Date('2100-01-01T00:00:00.000Z'),
    noInvalidDate: true,
  });

  it('computeCooldownEnd(date) - date === 56 days in milliseconds for every date', () => {
    fc.assert(
      fc.property(lastDonationDate, (date) => {
        const end = computeCooldownEnd(date);
        expect(end.getTime() - date.getTime()).toBe(COOLDOWN_MS);
      }),
      { numRuns: 100 },
    );
  });

  it('does not mutate the input date', () => {
    fc.assert(
      fc.property(lastDonationDate, (date) => {
        const before = date.getTime();
        computeCooldownEnd(date);
        expect(date.getTime()).toBe(before);
      }),
      { numRuns: 100 },
    );
  });
});

/**
 * Property-based test for last-donation date validation (Req 2.4, task 7.3).
 *
 * Generates a reference instant `now` and an offset in milliseconds relative to
 * `now`; the candidate `date` is `now + offsetMs`. The oracle is purely
 * arithmetic: the candidate is acceptable iff the offset is non-positive and at
 * least `-56 * 86_400_000` (i.e. the date is in `[now - 56 days, now]`
 * inclusive). The generator deliberately mixes broad random offsets with the
 * exact boundary values (`0`, `-56 days`, `-56 days - 1 ms`, `+1 ms`,
 * `-57 days`) so each fast-check run exercises both interior and edge cases.
 */
describe('validateLastDonationDate - property tests', () => {
  // Feature: kuruthi-thozhan, Property 11: Last-donation date validation
  // Validates: Requirements 2.4
  it('Feature: kuruthi-thozhan, Property 11: Last-donation date validation - date is valid iff offset is in [-56 days, 0]', () => {
    const COOLDOWN_MS = COOLDOWN_DAYS * MS_PER_DAY;

    // Reference instants spread across roughly the years 2000–2100 so date
    // arithmetic never escapes the safe integer range nor produces an invalid
    // Date. Expressed as UTC milliseconds since the epoch.
    const nowMsArb = fc.integer({
      min: Date.UTC(2000, 0, 1),
      max: Date.UTC(2100, 0, 1),
    });

    // Offset relative to `now`, mixing:
    //  - generous random offsets over roughly ±100 days, ensuring both valid
    //    and invalid regions are exercised on every run,
    //  - the exact boundary instants the requirement pins down.
    const offsetMsArb = fc.oneof(
      { weight: 10, arbitrary: fc.integer({ min: -100 * MS_PER_DAY, max: 100 * MS_PER_DAY }) },
      { weight: 1, arbitrary: fc.constant(0) },                       // 0 days past — valid
      { weight: 1, arbitrary: fc.constant(-COOLDOWN_MS) },            // exactly 56 days past — valid
      { weight: 1, arbitrary: fc.constant(-COOLDOWN_MS - 1) },        // 56 days + 1 ms past — invalid
      { weight: 1, arbitrary: fc.constant(-57 * MS_PER_DAY) },        // 57 days past — invalid
      { weight: 1, arbitrary: fc.constant(1) },                       // 1 ms in future — invalid
      { weight: 1, arbitrary: fc.constant(-1) },                      // 1 ms in past — valid
    );

    fc.assert(
      fc.property(nowMsArb, offsetMsArb, (nowMs, offsetMs) => {
        const now = new Date(nowMs);
        const date = new Date(nowMs + offsetMs);
        const expected = offsetMs <= 0 && offsetMs >= -COOLDOWN_MS;
        return validateLastDonationDate(date, now) === expected;
      }),
      { numRuns: 200 },
    );
  });
});
