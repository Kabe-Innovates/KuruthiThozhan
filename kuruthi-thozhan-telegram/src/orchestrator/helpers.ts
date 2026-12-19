/**
 * Pure helper functions and constants extracted from the conversation orchestrator.
 */

import type { Alert } from '../domain/entities.js';
import type { PlatformId } from '../ports/messaging.js';
import type { Platform, RequestStatus } from '../domain/types.js';

export const SESSION_IDLE_TIMEOUT_MS = 15 * 60 * 1000;
export const MAX_SESSIONS = 5000;
export const TERMINAL_PII_PURGE_MS = 24 * 60 * 60 * 1000;
export const STANDBY_FOLLOWUP_EXTRA_MS = 30 * 60 * 1000;
export const STANDBY_DEFAULT_FOLLOWUP_MS = 60 * 60 * 1000;
export const REQUEST_AUTO_EXPIRE_MS = 24 * 60 * 60 * 1000;

export const ACTIVE_REQUEST_STATUSES: readonly RequestStatus[] = [
  'OPEN',
  'PARTIALLY_FULFILLED',
];

export const NON_TERMINAL_REQUEST_STATUSES: readonly RequestStatus[] = [
  'PENDING_APPROVAL',
  'OPEN',
  'PARTIALLY_FULFILLED',
  'STANDBY',
];

export const TERMINAL_REQUEST_STATUSES: readonly RequestStatus[] = [
  'FULFILLED',
  'CLOSED',
  'EXPIRED',
  'REJECTED',
];

const CHAPTER_ID_RE = /^[a-zA-Z0-9_-]{1,32}$/;
const COMMAND_RE = /^\/([a-z]+)(?:@\w+)?(?:\s|$)/i;

export function sessionKey(platform: Platform, senderId: PlatformId): string {
  return `${platform}:${senderId}`;
}

/** Extract a leading slash command token (case-insensitive, supports `@bot` suffix). */
export function parseCommand(text: string): string | undefined {
  const match = COMMAND_RE.exec(text);
  return match?.[1]?.toLowerCase();
}

export function isValidChapterId(chapterId: string): boolean {
  return CHAPTER_ID_RE.test(chapterId);
}

/** Strict non-negative integer parsing (rejects decimals/trailing junk). */
export function parseStrictInt(raw: string | undefined): number {
  if (raw === undefined) return NaN;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return NaN;
  return Number(trimmed);
}

/** Strict YYYY-MM-DD UTC date parsing that rejects JS rollover (e.g. 2026-02-31). */
export function parseStrictIsoDate(raw: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (m === null) return new Date(NaN);
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return new Date(NaN);
  }
  return date;
}

export function isValidLatLng(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

export function formatMapsLink(lat: number, lng: number): string {
  return `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lng.toFixed(6)}`;
}

/** Format a phone number with leading `+` so Telegram auto-links it for 1-tap dialing. */
export function formatDialablePhone(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return undefined;
  if (trimmed.startsWith('+')) return `+${digits}`;
  if (digits.length === 10) return `+91${digits}`;
  return `+${digits}`;
}

/** Recompute request status from alerts for active/standby/fulfilled requests. */
export function recomputeReopenStatus(
  current: RequestStatus,
  acceptedCount: number,
  unitsNeeded: number,
  confirmedCount = 0,
): RequestStatus {
  if (
    current !== 'OPEN' &&
    current !== 'PARTIALLY_FULFILLED' &&
    current !== 'STANDBY' &&
    current !== 'FULFILLED'
  ) {
    return current;
  }
  if (confirmedCount >= unitsNeeded) return 'FULFILLED';
  if (acceptedCount >= unitsNeeded) return 'STANDBY';
  if (acceptedCount > 0) return 'PARTIALLY_FULFILLED';
  return 'OPEN';
}

/**
 * Determine whether a STANDBY request is due for a real-time requester
 * availability check-in (max accepted ETA + 30 min, or 1h if no ETA provided).
 */
export function isStandbyFollowupDue(
  request: { readonly status: RequestStatus; readonly lastDispatchedAt?: Date; readonly createdAt: Date },
  alerts: readonly Alert[],
  now: Date,
): boolean {
  if (request.status !== 'STANDBY') return false;
  const accepted = alerts.filter((a) => a.state === 'ACCEPTED');
  const maxEtaMin = accepted.reduce((max, a) => {
    const eta = a.etaMinutes !== undefined && a.etaMinutes > 1 ? a.etaMinutes : 0;
    return Math.max(max, eta);
  }, 0);
  const anchorMs = accepted.reduce(
    (max, a) => Math.max(max, a.sentAt.getTime()),
    (request.lastDispatchedAt ?? request.createdAt).getTime(),
  );
  const waitMs =
    maxEtaMin > 0
      ? maxEtaMin * 60 * 1000 + STANDBY_FOLLOWUP_EXTRA_MS
      : STANDBY_DEFAULT_FOLLOWUP_MS;
  return now.getTime() - anchorMs >= waitMs;
}
