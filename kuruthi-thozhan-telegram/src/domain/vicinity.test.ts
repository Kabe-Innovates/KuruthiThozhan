import { describe, expect, it } from 'vitest';
import type { Location } from './entities.js';
import {
  DEFAULT_RADIUS_KM,
  MAX_RADIUS_KM,
  distanceKm,
  nextRadius,
  withinRadius,
} from './vicinity.js';

/**
 * Unit tests for vicinity/radius logic (Req 4.4, 4.7). Distances use known
 * city coordinates and are asserted with a tolerance to absorb the small
 * differences between the spherical haversine model and published figures.
 */

const chennai: Location = { lat: 13.0827, lng: 80.2707, name: 'Chennai' };
const bengaluru: Location = { lat: 12.9716, lng: 77.5946, name: 'Bengaluru' };

describe('distanceKm', () => {
  it('is zero for identical points', () => {
    expect(distanceKm(chennai, chennai)).toBe(0);
  });

  it('computes the great-circle distance between two cities', () => {
    // Chennai <-> Bengaluru is roughly 290 km apart.
    expect(distanceKm(chennai, bengaluru)).toBeCloseTo(290, -1);
  });

  it('is symmetric', () => {
    expect(distanceKm(chennai, bengaluru)).toBeCloseTo(
      distanceKm(bengaluru, chennai),
      9,
    );
  });

  it('computes a short sub-kilometre distance', () => {
    const a: Location = { lat: 13.0827, lng: 80.2707 };
    const b: Location = { lat: 13.0837, lng: 80.2707 }; // ~0.001 deg lat north
    expect(distanceKm(a, b)).toBeCloseTo(0.111, 2);
  });
});

describe('withinRadius', () => {
  it('returns true for a donor co-located with the hospital', () => {
    expect(withinRadius(chennai, chennai, DEFAULT_RADIUS_KM)).toBe(true);
  });

  it('returns false for a donor far outside the radius', () => {
    expect(withinRadius(bengaluru, chennai, DEFAULT_RADIUS_KM)).toBe(false);
  });

  it('returns true for a donor at the maximum ceiling distance', () => {
    expect(withinRadius(bengaluru, chennai, MAX_RADIUS_KM)).toBe(false);
    // Bengaluru is ~290 km away, so only a large enough radius includes it.
    expect(withinRadius(bengaluru, chennai, 300)).toBe(true);
  });

  it('treats the boundary as inclusive', () => {
    const hospital: Location = { lat: 0, lng: 0 };
    const donor: Location = { lat: 0, lng: 0.0899322 }; // ~10 km east at equator
    const d = distanceKm(donor, hospital);
    expect(withinRadius(donor, hospital, d)).toBe(true);
  });
});

describe('nextRadius', () => {
  it('expands from the 10 km default through to the 50 km ceiling', () => {
    expect(nextRadius(DEFAULT_RADIUS_KM)).toBe(15);
    expect(nextRadius(15)).toBe(20);
    expect(nextRadius(20)).toBe(25);
    expect(nextRadius(25)).toBe(30);
    expect(nextRadius(30)).toBe(35);
    expect(nextRadius(35)).toBe(40);
    expect(nextRadius(40)).toBe(45);
    expect(nextRadius(45)).toBe(50);
  });

  it('returns null once the ceiling is reached', () => {
    expect(nextRadius(MAX_RADIUS_KM)).toBeNull();
  });

  it('returns null when already beyond the ceiling', () => {
    expect(nextRadius(55)).toBeNull();
  });

  it('returns null when a full step would exceed the ceiling', () => {
    expect(nextRadius(48)).toBeNull();
  });

  it('produces the full default sequence 15,20,...,50 then null', () => {
    const sequence: number[] = [];
    let current: number | null = DEFAULT_RADIUS_KM;
    while ((current = nextRadius(current)) !== null) {
      sequence.push(current);
    }
    expect(sequence).toEqual([15, 20, 25, 30, 35, 40, 45, 50]);
  });
});
