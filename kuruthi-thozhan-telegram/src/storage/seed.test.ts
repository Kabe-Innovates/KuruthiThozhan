import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HospitalId } from '../domain/entities.js';
import type { StorageRepositories } from './repositories.js';
import {
  applySeedConfig,
  loadCoordinatorsFromEnv,
  loadSeedFile,
  type SeedConfig,
} from './seed.js';
import { openSqliteStorage } from './sqlite.js';

describe('seed loader', () => {
  const openDbs: StorageRepositories[] = [];
  const tempDirs: string[] = [];

  function createStorage(): StorageRepositories {
    const storage = openSqliteStorage(':memory:');
    openDbs.push(storage);
    return storage;
  }

  function createTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'kt-seed-test-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    for (const s of openDbs.splice(0)) s.close();
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe('applySeedConfig', () => {
    it('seeds hospitals with coordinates, chapters, and coordinators cleanly', () => {
      const storage = createStorage();
      const config: SeedConfig = {
        hospitals: [
          {
            id: 'hosp-1',
            name: 'Apollo Greams',
            registrationNumber: 'TN-100',
            address: 'Greams Rd, Chennai',
            phone: '04428290200',
            email: 'bloodbank@apollo.example',
            lat: 13.063,
            lng: 80.251,
          },
        ],
        chapters: [
          {
            id: 'nss_loyola',
            name: 'NSS Loyola',
            lat: 13.061,
            lng: 80.233,
            locationName: 'Nungambakkam',
          },
          {
            id: 'rotary_central',
            name: 'Rotary Central',
          },
        ],
        coordinators: [
          {
            platform: 'TELEGRAM',
            platformId: '123456',
            name: 'Alice',
            chapterId: 'nss_loyola',
          },
        ],
      };

      applySeedConfig(storage, config);

      const hospital = storage.hospitals.findById('hosp-1' as HospitalId);
      expect(hospital).toEqual({
        id: 'hosp-1',
        name: 'Apollo Greams',
        registrationNumber: 'TN-100',
        address: 'Greams Rd, Chennai',
        phone: '04428290200',
        email: 'bloodbank@apollo.example',
        verificationStatus: 'VERIFIED',
        suspended: false,
        location: { lat: 13.063, lng: 80.251, name: 'Apollo Greams' },
      });

      expect(storage.chapters.findById('nss_loyola')).toEqual({
        id: 'nss_loyola',
        name: 'NSS Loyola',
        location: { lat: 13.061, lng: 80.233, name: 'Nungambakkam' },
      });
      expect(storage.chapters.findById('rotary_central')).toEqual({
        id: 'rotary_central',
        name: 'Rotary Central',
      });

      expect(storage.coordinators.find('TELEGRAM', '123456')).toEqual({
        platform: 'TELEGRAM',
        platformId: '123456',
        name: 'Alice',
        chapterId: 'nss_loyola',
        active: true,
      });
    });
  });

  describe('loadSeedFile', () => {
    it('returns false when seed file does not exist', () => {
      const storage = createStorage();
      const missing = join(createTempDir(), 'missing-seed.json');
      expect(loadSeedFile(storage, missing)).toBe(false);
    });

    it('throws a clear error on corrupt JSON', () => {
      const storage = createStorage();
      const file = join(createTempDir(), 'corrupt.json');
      writeFileSync(file, '{ not valid json', 'utf8');

      expect(() => loadSeedFile(storage, file)).toThrow(
        /Invalid JSON in seed file/,
      );
    });

    it.each(['[]', '"string"', 'null'])(
      'throws a clear error on non-object JSON: %s',
      (payload) => {
        const storage = createStorage();
        const file = join(createTempDir(), 'non-object.json');
        writeFileSync(file, payload, 'utf8');

        expect(() => loadSeedFile(storage, file)).toThrow(
          /expected a top-level JSON object/,
        );
      },
    );

    it('loads a valid seed file cleanly', () => {
      const storage = createStorage();
      const file = join(createTempDir(), 'seed.json');
      writeFileSync(
        file,
        JSON.stringify({
          hospitals: [
            {
              id: 'hosp-file',
              name: 'File Hospital',
              registrationNumber: 'TN-200',
              address: '2 Anna Salai',
              phone: '04411112222',
              email: 'fh@example.org',
              lat: 13.08,
              lng: 80.27,
            },
          ],
        }),
        'utf8',
      );

      expect(loadSeedFile(storage, file)).toBe(true);
      expect(
        storage.hospitals.findById('hosp-file' as HospitalId)?.name,
      ).toBe('File Hospital');
    });
  });

  describe('loadCoordinatorsFromEnv', () => {
    it('skips non-numeric IDs and loads deduplicated numeric IDs from both env vars', () => {
      const storage = createStorage();
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const loaded = loadCoordinatorsFromEnv(storage, {
        COORDINATOR_TELEGRAM_IDS: ' 101, @alice , 202 , , 101 ',
        ADMIN_TELEGRAM_IDS: '202, 303, not-a-number, -404',
      });

      expect(loaded).toBe(4);
      expect(
        storage.coordinators
          .listActive('TELEGRAM')
          .map((c) => c.platformId)
          .sort(),
      ).toEqual(['-404', '101', '202', '303']);
      expect(storage.coordinators.find('TELEGRAM', '@alice')).toBeUndefined();
      expect(
        storage.coordinators.find('TELEGRAM', 'not-a-number'),
      ).toBeUndefined();
      expect(warnSpy).toHaveBeenCalledTimes(2);
    });
  });
});
