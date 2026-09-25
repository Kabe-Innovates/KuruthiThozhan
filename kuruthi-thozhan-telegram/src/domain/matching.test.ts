import { describe, expect, it } from 'vitest';
import type {
  BloodRequest,
  DonorId,
  DonorProfile,
  EncryptedLocation,
  HospitalId,
  Location,
  RequestId,
} from './entities.js';
import type { AvailabilityStatus, BloodType } from './types.js';
import { eligible, match, rankByTier, type MatchCandidate } from './matching.js';

/**
 * Unit tests for the matching engine (Req 4.4, 2.5, 10.2, 10.3). These cover
 * eligibility, the four-way match filter (compatibility AND vicinity AND
 * availability AND uncommitted), and tiered ranking. Coordinates are coarse
 * test fixtures; matching never decrypts and is supplied plaintext locations.
 */

const NOW = new Date('2024-01-01T00:00:00Z');

const hospitalLocation: Location = { lat: 13.0827, lng: 80.2707, name: 'Chennai' };
// ~0.0899 deg lng east at the equator is ~10 km; at Chennai's latitude it is
// well under 10 km, so this point sits comfortably inside the default radius.
const nearLocation: Location = { lat: 13.0837, lng: 80.2717 };
// Bengaluru is ~290 km from Chennai — far outside any default radius.
const farLocation: Location = { lat: 12.9716, lng: 77.5946, name: 'Bengaluru' };

const encryptedLocation: EncryptedLocation = {
  ciphertext: 'cipher',
  keyRef: 'key-1',
};

function makeDonor(
  id: string,
  bloodType: BloodType,
  status: AvailabilityStatus = 'available',
): DonorProfile {
  return {
    id: id as DonorId,
    phoneHash: `hash-${id}`,
    bloodType,
    location: encryptedLocation,
    status,
    consent: true,
  };
}

function makeCandidate(
  donor: DonorProfile,
  location: Location,
  committedToActiveRequest = false,
): MatchCandidate {
  return { donor, location, committedToActiveRequest };
}

function makeRequest(bloodType: BloodType): BloodRequest {
  return {
    id: 'req-1' as RequestId,
    hospitalId: 'hosp-1' as HospitalId,
    bloodType,
    unitsNeeded: 2,
    urgency: 'critical',
    hospitalLocation,
    matchPreference: 'EXACT_AND_COMPATIBLE',
    status: 'OPEN',
    currentRadiusKm: 10,
    createdAt: NOW,
  };
}

describe('eligible', () => {
  it('is true for an available donor', () => {
    expect(eligible(makeDonor('d1', 'O_NEG', 'available'), NOW)).toBe(true);
  });

  it('is false for an unavailable donor', () => {
    expect(eligible(makeDonor('d1', 'O_NEG', 'unavailable'), NOW)).toBe(false);
  });

  it('is false for a donor in cooldown', () => {
    expect(eligible(makeDonor('d1', 'O_NEG', 'cooldown'), NOW)).toBe(false);
  });
});

describe('match', () => {
  it('matches a compatible, in-radius, available, uncommitted donor', () => {
    const request = makeRequest('A_POS');
    // O_NEG is the universal donor, compatible with A_POS.
    const candidate = makeCandidate(makeDonor('d1', 'O_NEG'), nearLocation);

    const result = match(request, [candidate], 10, NOW);

    expect(result.radiusKm).toBe(10);
    expect(result.matches).toEqual([candidate]);
  });

  it('excludes an incompatible donor', () => {
    const request = makeRequest('O_NEG'); // only O_NEG can donate to O_NEG
    const candidate = makeCandidate(makeDonor('d1', 'A_POS'), nearLocation);

    expect(match(request, [candidate], 10, NOW).matches).toEqual([]);
  });

  it('excludes a donor outside the radius', () => {
    const request = makeRequest('A_POS');
    const candidate = makeCandidate(makeDonor('d1', 'O_NEG'), farLocation);

    expect(match(request, [candidate], 10, NOW).matches).toEqual([]);
  });

  it('excludes an unavailable donor', () => {
    const request = makeRequest('A_POS');
    const candidate = makeCandidate(
      makeDonor('d1', 'O_NEG', 'unavailable'),
      nearLocation,
    );

    expect(match(request, [candidate], 10, NOW).matches).toEqual([]);
  });

  it('excludes a donor in cooldown', () => {
    const request = makeRequest('A_POS');
    const candidate = makeCandidate(
      makeDonor('d1', 'O_NEG', 'cooldown'),
      nearLocation,
    );

    expect(match(request, [candidate], 10, NOW).matches).toEqual([]);
  });

  it('excludes a donor committed to another active request', () => {
    const request = makeRequest('A_POS');
    const candidate = makeCandidate(makeDonor('d1', 'O_NEG'), nearLocation, true);

    expect(match(request, [candidate], 10, NOW).matches).toEqual([]);
  });

  it('returns only the donors meeting every condition and preserves order', () => {
    const request = makeRequest('A_POS');
    const ok1 = makeCandidate(makeDonor('d1', 'A_POS'), nearLocation);
    const incompatible = makeCandidate(makeDonor('d2', 'B_POS'), nearLocation);
    const outOfRange = makeCandidate(makeDonor('d3', 'O_NEG'), farLocation);
    const ok2 = makeCandidate(makeDonor('d4', 'O_POS'), nearLocation);
    const committed = makeCandidate(
      makeDonor('d5', 'A_NEG'),
      nearLocation,
      true,
    );

    const result = match(
      request,
      [ok1, incompatible, outOfRange, ok2, committed],
      10,
      NOW,
    );

    expect(result.matches).toEqual([ok1, ok2]);
  });

  it('admits a donor at a widened radius that excludes them at the default', () => {
    const request = makeRequest('A_POS');
    const candidate = makeCandidate(makeDonor('d1', 'O_NEG'), farLocation);

    expect(match(request, [candidate], 10, NOW).matches).toEqual([]);
    expect(match(request, [candidate], 300, NOW).matches).toEqual([candidate]);
  });
});

describe('rankByTier', () => {
  it('separates exact matches from compatible-but-non-identical matches', () => {
    const request = makeRequest('A_POS');
    const exactDonor = makeCandidate(makeDonor('d1', 'A_POS'), nearLocation);
    const compatibleDonor = makeCandidate(makeDonor('d2', 'O_NEG'), nearLocation);

    const tiered = rankByTier(
      match(request, [exactDonor, compatibleDonor], 10, NOW).matches,
      'A_POS',
    );

    expect(tiered.exact).toEqual([{ candidate: exactDonor, tier: 'EXACT' }]);
    expect(tiered.compatible).toEqual([
      { candidate: compatibleDonor, tier: 'COMPATIBLE' },
    ]);
  });

  it('tags every candidate with its tier and preserves order within tiers', () => {
    const e1 = makeCandidate(makeDonor('d1', 'O_NEG'), nearLocation);
    const c1 = makeCandidate(makeDonor('d2', 'A_POS'), nearLocation);
    const e2 = makeCandidate(makeDonor('d3', 'O_NEG'), nearLocation);
    const c2 = makeCandidate(makeDonor('d4', 'B_POS'), nearLocation);

    const tiered = rankByTier([e1, c1, e2, c2], 'O_NEG');

    expect(tiered.exact).toEqual([
      { candidate: e1, tier: 'EXACT' },
      { candidate: e2, tier: 'EXACT' },
    ]);
    expect(tiered.compatible).toEqual([
      { candidate: c1, tier: 'COMPATIBLE' },
      { candidate: c2, tier: 'COMPATIBLE' },
    ]);
  });

  it('returns empty tiers for no matches', () => {
    expect(rankByTier([], 'A_POS')).toEqual({ exact: [], compatible: [] });
  });
});
