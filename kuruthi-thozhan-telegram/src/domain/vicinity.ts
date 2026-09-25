/**
 * Vicinity and radius logic for KuruthiThozhan (pure domain core).
 *
 * These functions decide whether a donor falls inside the hospital's current
 * search radius and how that radius expands when no donors are found. They are
 * deterministic, side-effect free, and operate on plaintext {@link Location}
 * values supplied transiently by the matching computation (Req 6.1) — nothing
 * here persists or emits coordinates.
 *
 * - {@link distanceKm} computes the great-circle distance between two points
 *   using the haversine formula.
 * - {@link withinRadius} tests a donor against a hospital at a given radius
 *   (Req 4.4).
 * - {@link nextRadius} advances the search radius in 5 km steps up to a 50 km
 *   ceiling (Req 4.7).
 */

import type { Location } from './entities.js';

/** Default vicinity radius in km for a new request (Req 4.4). */
export const DEFAULT_RADIUS_KM = 10;

/** Step by which the search radius expands when no donors are found (Req 4.7). */
export const RADIUS_STEP_KM = 5;

/** Maximum search radius in km; expansion stops at this ceiling (Req 4.7). */
export const MAX_RADIUS_KM = 50;

/** Mean radius of the Earth in km, used by the haversine computation. */
const EARTH_RADIUS_KM = 6371;

/** Convert decimal degrees to radians. */
function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/**
 * Great-circle distance in kilometres between two locations using the
 * haversine formula. The result is symmetric and is `0` for identical points.
 *
 * @param a - first location (lat/lng in decimal degrees)
 * @param b - second location (lat/lng in decimal degrees)
 * @returns the distance between `a` and `b` in kilometres
 */
export function distanceKm(a: Location, b: Location): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);

  const h =
    sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));

  return EARTH_RADIUS_KM * c;
}

/**
 * Whether a donor is within `radiusKm` of a hospital (Req 4.4). The boundary is
 * inclusive: a donor exactly `radiusKm` away is considered within range.
 *
 * @param donorLocation - the donor's plaintext location
 * @param hospitalLocation - the requesting hospital's location
 * @param radiusKm - the current search radius in kilometres
 * @returns `true` iff the great-circle distance is at most `radiusKm`
 */
export function withinRadius(
  donorLocation: Location,
  hospitalLocation: Location,
  radiusKm: number,
): boolean {
  return distanceKm(donorLocation, hospitalLocation) <= radiusKm;
}

/**
 * The next search radius after `currentKm`, expanding by exactly
 * {@link RADIUS_STEP_KM} km (Req 4.7). Returns `null` once the
 * {@link MAX_RADIUS_KM} ceiling has been reached — that is, when `currentKm`
 * is already at or beyond the ceiling, or when a full step would exceed it.
 *
 * Starting from the {@link DEFAULT_RADIUS_KM} of 10 km the sequence is
 * 15, 20, …, 50, then `null` (Property 23).
 *
 * @param currentKm - the current search radius in kilometres
 * @returns the next radius in kilometres, or `null` if expansion is exhausted
 */
export function nextRadius(currentKm: number): number | null {
  if (currentKm >= MAX_RADIUS_KM) {
    return null;
  }
  const candidate = currentKm + RADIUS_STEP_KM;
  return candidate > MAX_RADIUS_KM ? null : candidate;
}
