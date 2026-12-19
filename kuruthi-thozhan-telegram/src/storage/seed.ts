/**
 * Seed data loader for initial hospitals, chapters, and coordinators.
 *
 * Reads `seed.json` (or an injected config) plus comma-separated
 * `COORDINATOR_TELEGRAM_IDS` / `ADMIN_TELEGRAM_IDS` env vars.
 */

import { existsSync, readFileSync } from 'node:fs';
import type {
  Chapter,
  Coordinator,
  Hospital,
  HospitalId,
  Location,
} from '../domain/entities.js';
import type { Platform } from '../domain/types.js';
import type { StorageRepositories } from './repositories.js';

export interface SeedHospital {
  readonly id: string;
  readonly name: string;
  readonly registrationNumber: string;
  readonly address: string;
  readonly phone: string;
  readonly email: string;
  readonly lat: number;
  readonly lng: number;
}

export interface SeedChapter {
  readonly id: string;
  readonly name: string;
  readonly lat?: number;
  readonly lng?: number;
  readonly locationName?: string;
}

export interface SeedCoordinator {
  readonly platform: Platform;
  readonly platformId: string;
  readonly name: string;
  readonly chapterId?: string;
}

export interface SeedConfig {
  readonly hospitals?: readonly SeedHospital[];
  readonly chapters?: readonly SeedChapter[];
  readonly coordinators?: readonly SeedCoordinator[];
}

export function applySeedConfig(
  storage: StorageRepositories,
  config: SeedConfig,
): void {
  for (const h of config.hospitals ?? []) {
    const location: Location = { lat: h.lat, lng: h.lng, name: h.name };
    const hospital: Hospital = {
      id: h.id as HospitalId,
      name: h.name,
      registrationNumber: h.registrationNumber,
      address: h.address,
      phone: h.phone,
      email: h.email,
      verificationStatus: 'VERIFIED',
      suspended: false,
      location,
    };
    storage.hospitals.save(hospital);
  }

  for (const c of config.chapters ?? []) {
    const location: Location | undefined =
      c.lat !== undefined && c.lng !== undefined
        ? c.locationName !== undefined
          ? { lat: c.lat, lng: c.lng, name: c.locationName }
          : { lat: c.lat, lng: c.lng }
        : undefined;
    const chapter: Chapter = {
      id: c.id,
      name: c.name,
      ...(location !== undefined ? { location } : {}),
    };
    storage.chapters.save(chapter);
  }

  for (const coord of config.coordinators ?? []) {
    const coordinator: Coordinator = {
      platform: coord.platform,
      platformId: coord.platformId,
      name: coord.name,
      ...(coord.chapterId !== undefined ? { chapterId: coord.chapterId } : {}),
      active: true,
    };
    storage.coordinators.save(coordinator);
  }
}

export function loadSeedFile(
  storage: StorageRepositories,
  seedPath: string,
): boolean {
  if (!existsSync(seedPath)) {
    return false;
  }
  const raw = readFileSync(seedPath, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `Invalid JSON in seed file "${seedPath}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(
      `Invalid seed file "${seedPath}": expected a top-level JSON object.`,
    );
  }
  applySeedConfig(storage, parsed as SeedConfig);
  return true;
}

export function loadCoordinatorsFromEnv(
  storage: StorageRepositories,
  env: Readonly<Record<string, string | undefined>> = process.env,
): number {
  const combined = [
    env['COORDINATOR_TELEGRAM_IDS'] ?? '',
    env['ADMIN_TELEGRAM_IDS'] ?? '',
  ]
    .join(',')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const unique = [...new Set(combined)];
  let loaded = 0;
  for (const id of unique) {
    if (!/^-?\d+$/.test(id)) {
      console.warn(
        `[KuruthiThozhan] WARNING: Skipping non-numeric coordinator ID "${id}". ` +
          'Telegram Bot API requires numeric chat IDs (send /myid to the bot to get yours).',
      );
      continue;
    }
    if (storage.coordinators.find('TELEGRAM', id) === undefined) {
      storage.coordinators.save({
        platform: 'TELEGRAM',
        platformId: id,
        name: `Coordinator ${id}`,
        active: true,
      });
    }
    loaded += 1;
  }
  return loaded;
}
