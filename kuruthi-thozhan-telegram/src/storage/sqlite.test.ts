import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  AlertId,
  DonorId,
  DonorProfile,
  HospitalId,
  InteractionId,
  LegitimacyReportId,
  RequestId,
} from '../domain/entities.js';
import type { BloodType } from '../domain/types.js';
import type { StorageRepositories } from '../ports/storage.js';
import { openSqliteStorage } from './sqlite.js';
import { applyMigrations, CURRENT_SCHEMA_VERSION } from './sqlite/schema.js';

function makeDonor(
  id: string,
  overrides: Partial<DonorProfile> = {},
): DonorProfile {
  return {
    id: id as DonorId,
    phoneHash: `hash-${id}`,
    bloodType: 'O_POS' as BloodType,
    location: { ciphertext: 'ct', keyRef: 'k1' },
    status: 'available',
    consent: true,
    ...overrides,
  };
}

describe('SQLite storage', () => {
  const openDbs: StorageRepositories[] = [];
  const rawDbs: Database.Database[] = [];

  function createStorage(): StorageRepositories {
    const storage = openSqliteStorage(':memory:');
    openDbs.push(storage);
    return storage;
  }

  afterEach(() => {
    for (const s of openDbs.splice(0)) s.close();
    for (const db of rawDbs.splice(0)) db.close();
  });

  describe('schema migrations', () => {
    it('migrates a fresh database to CURRENT_SCHEMA_VERSION (3) idempotently', () => {
      const db = new Database(':memory:');
      rawDbs.push(db);

      expect(db.pragma('user_version', { simple: true })).toBe(0);
      applyMigrations(db);
      expect(CURRENT_SCHEMA_VERSION).toBe(3);
      expect(db.pragma('user_version', { simple: true })).toBe(3);

      // Re-running is a no-op
      applyMigrations(db);
      expect(db.pragma('user_version', { simple: true })).toBe(3);

      const tables = (
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
          )
          .all() as { name: string }[]
      ).map((r) => r.name);

      expect(tables).toEqual(
        expect.arrayContaining([
          'chapters',
          'hospitals',
          'coordinators',
          'donors',
          'platform_accounts',
          'blood_requests',
          'alerts',
          'interactions',
          'legitimacy_reports',
          'bot_state',
          'sessions',
          'request_escalations',
          'outbox',
        ]),
      );

      const indexes = (
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
          .all() as { name: string }[]
      ).map((r) => r.name);
      expect(indexes).toEqual(
        expect.arrayContaining([
          'idx_reports_unique',
          'idx_sessions_activity',
          'idx_outbox_due',
          'idx_outbox_created',
        ]),
      );
    });

    it('upgrades a pre-existing v0 database missing requester_contact and with duplicate reports', () => {
      const db = new Database(':memory:');
      rawDbs.push(db);

      db.exec(`
        CREATE TABLE blood_requests (
          id TEXT PRIMARY KEY,
          hospital_id TEXT NOT NULL,
          blood_type TEXT NOT NULL,
          units_needed INTEGER NOT NULL,
          urgency TEXT NOT NULL,
          hospital_lat REAL NOT NULL,
          hospital_lng REAL NOT NULL,
          hospital_location_name TEXT,
          match_preference TEXT NOT NULL,
          status TEXT NOT NULL,
          current_radius_km REAL NOT NULL,
          created_at TEXT NOT NULL,
          requester_platform TEXT,
          requester_platform_id TEXT,
          requester_lat REAL,
          requester_lng REAL,
          requester_location_name TEXT,
          patient_ref TEXT,
          slip_photo_file_id TEXT,
          flagged_reason TEXT,
          approved_by TEXT,
          tier_stage TEXT,
          last_dispatched_at TEXT
        );
        CREATE TABLE legitimacy_reports (
          id TEXT PRIMARY KEY,
          hospital_id TEXT NOT NULL,
          donor_id TEXT NOT NULL,
          request_id TEXT,
          created_at TEXT NOT NULL
        );
        INSERT INTO legitimacy_reports VALUES ('r1', 'h1', 'd1', 'req1', '2026-01-01T00:00:00.000Z');
        INSERT INTO legitimacy_reports VALUES ('r2', 'h1', 'd1', 'req1', '2026-01-02T00:00:00.000Z');
      `);

      expect(db.pragma('user_version', { simple: true })).toBe(0);
      applyMigrations(db);
      expect(db.pragma('user_version', { simple: true })).toBe(3);

      const cols = (
        db.prepare('PRAGMA table_info(blood_requests)').all() as { name: string }[]
      ).map((c) => c.name);
      expect(cols).toContain('requester_contact');

      const reportRows = db
        .prepare('SELECT id FROM legitimacy_reports')
        .all() as { id: string }[];
      expect(reportRows).toEqual([{ id: 'r1' }]);
    });
  });

  describe('sessions store', () => {
    it('supports CRUD, listExpired, count, and evictOldest', () => {
      const { sessions } = createStorage();

      expect(sessions.count()).toBe(0);
      expect(sessions.get('missing')).toBeUndefined();

      sessions.set({ key: 's1', valueJson: '{"step":1}', lastActivityMs: 100 });
      sessions.set({ key: 's2', valueJson: '{"step":2}', lastActivityMs: 200 });
      sessions.set({ key: 's3', valueJson: '{"step":3}', lastActivityMs: 300 });
      sessions.set({ key: 's4', valueJson: '{"step":4}', lastActivityMs: 400 });

      expect(sessions.count()).toBe(4);
      expect(sessions.get('s2')).toEqual({
        key: 's2',
        valueJson: '{"step":2}',
        lastActivityMs: 200,
      });

      // Upsert existing session
      sessions.set({ key: 's2', valueJson: '{"step":22}', lastActivityMs: 250 });
      expect(sessions.get('s2')).toEqual({
        key: 's2',
        valueJson: '{"step":22}',
        lastActivityMs: 250,
      });

      // listExpired includes <= cutoffMs ordered oldest first
      expect(sessions.listExpired(250).map((s) => s.key)).toEqual(['s1', 's2']);

      // evictOldest no-op when count <= maxEntries
      expect(sessions.evictOldest(4)).toBe(0);
      expect(sessions.count()).toBe(4);

      // evictOldest removes oldest rows beyond cap
      expect(sessions.evictOldest(2)).toBe(2);
      expect(sessions.count()).toBe(2);
      expect(sessions.get('s1')).toBeUndefined();
      expect(sessions.get('s2')).toBeUndefined();
      expect(sessions.get('s3')).toBeDefined();
      expect(sessions.get('s4')).toBeDefined();

      // Explicit delete
      sessions.delete('s3');
      expect(sessions.get('s3')).toBeUndefined();
      expect(sessions.count()).toBe(1);
    });
  });

  describe('escalations store', () => {
    it('supports listLevels, idempotent markSent, and deleteForRequest', () => {
      const { escalations } = createStorage();
      const reqId = 'req-1' as RequestId;
      const otherReqId = 'req-2' as RequestId;

      expect(escalations.listLevels(reqId)).toEqual(new Set());

      escalations.markSent(reqId, 'L1', new Date('2026-01-01T10:00:00.000Z'));
      escalations.markSent(reqId, 'L1', new Date('2026-01-01T11:00:00.000Z'));
      escalations.markSent(reqId, 'L2', new Date('2026-01-01T12:00:00.000Z'));
      escalations.markSent(otherReqId, 'L1', new Date('2026-01-01T10:00:00.000Z'));

      expect(escalations.listLevels(reqId)).toEqual(new Set(['L1', 'L2']));
      expect(escalations.listLevels(otherReqId)).toEqual(new Set(['L1']));

      escalations.deleteForRequest(reqId);
      expect(escalations.listLevels(reqId)).toEqual(new Set());
      expect(escalations.listLevels(otherReqId)).toEqual(new Set(['L1']));
    });
  });

  describe('outbox repository', () => {
    it('enqueues, lists due messages, retries, marks sent/failed, and purges old completed rows', () => {
      const { outbox } = createStorage();
      const t0 = new Date('2026-01-01T00:00:00.000Z');
      const t1 = new Date('2026-01-01T00:01:00.000Z');
      const t2 = new Date('2026-01-01T00:02:00.000Z');
      const t5 = new Date('2026-01-01T00:05:00.000Z');

      outbox.enqueue({
        id: 'm2',
        platform: 'TELEGRAM',
        recipient: 'chat-2',
        donorId: 'd2' as DonorId,
        message: { body: 'second' },
        nextAttemptAt: t2,
        createdAt: t0,
      });
      outbox.enqueue({
        id: 'm1',
        platform: 'TELEGRAM',
        recipient: 'chat-1',
        donorId: 'd1' as DonorId,
        message: { title: 'Alert', body: 'first' },
        nextAttemptAt: t1,
        createdAt: t0,
      });
      outbox.enqueue({
        id: 'm3',
        platform: 'WHATSAPP',
        recipient: 'wa-3',
        message: { body: 'future' },
        nextAttemptAt: t5,
        createdAt: t0,
      });
      // Duplicate id is ignored
      outbox.enqueue({
        id: 'm1',
        platform: 'TELEGRAM',
        recipient: 'chat-1',
        message: { body: 'ignored' },
        nextAttemptAt: t1,
        createdAt: t0,
      });

      expect(outbox.countPending()).toBe(3);

      const dueAtT2 = outbox.listDue(t2, 10);
      expect(dueAtT2.map((m) => m.id)).toEqual(['m1', 'm2']);
      expect(dueAtT2[0]).toMatchObject({
        id: 'm1',
        platform: 'TELEGRAM',
        recipient: 'chat-1',
        donorId: 'd1',
        message: { title: 'Alert', body: 'first' },
        status: 'PENDING',
        attempts: 0,
      });
      expect(dueAtT2[0]?.lastError).toBeUndefined();

      // Limit respected
      expect(outbox.listDue(t2, 1).map((m) => m.id)).toEqual(['m1']);

      // Retry pushes nextAttemptAt forward and records error
      outbox.markRetry('m1', 1, t5, '429 rate limited');
      expect(outbox.listDue(t2).map((m) => m.id)).toEqual(['m2']);
      const retried = outbox.listDue(t5).find((m) => m.id === 'm1');
      expect(retried).toMatchObject({
        status: 'PENDING',
        attempts: 1,
        lastError: '429 rate limited',
      });

      // Mark sent and failed
      outbox.markSent('m2');
      outbox.markFailed('m1', 5, 'blocked by user');
      expect(outbox.countPending()).toBe(1);

      // Purge only completed (SENT / FAILED) rows older than cutoff
      const purgedNone = outbox.purgeCompletedOlderThan(
        new Date('2025-12-31T23:59:59.000Z'),
      );
      expect(purgedNone).toBe(0);

      const purged = outbox.purgeCompletedOlderThan(t0);
      expect(purged).toBe(2);
      expect(outbox.countPending()).toBe(1);
    });
  });

  describe('query optimizations', () => {
    it('filters eligible donors by blood types and exclusions in SQL', () => {
      const { donors } = createStorage();

      donors.save(makeDonor('d1', { bloodType: 'O_NEG' }));
      donors.save(makeDonor('d2', { bloodType: 'O_POS' }));
      donors.save(makeDonor('d3', { bloodType: 'A_POS' }));
      donors.save(makeDonor('d4', { bloodType: 'O_NEG', status: 'cooldown' }));
      donors.save(makeDonor('d5', { bloodType: 'O_NEG', consent: false }));

      expect(donors.listEligibleByBloodTypes([])).toEqual([]);

      const eligible = donors.listEligibleByBloodTypes(['O_NEG', 'O_POS']);
      expect(eligible.map((d) => d.id).sort()).toEqual(['d1', 'd2']);

      const excluded = donors.listEligibleByBloodTypes(
        ['O_NEG', 'O_POS'],
        ['d2' as DonorId],
      );
      expect(excluded.map((d) => d.id)).toEqual(['d1']);
    });

    it('counts alerts since timestamp grouped by donor', () => {
      const { alerts } = createStorage();
      const since = new Date('2026-01-02T00:00:00.000Z');

      expect(alerts.countSinceByDonors([], since)).toEqual(new Map());

      alerts.save({
        id: 'a1' as AlertId,
        requestId: 'r1' as RequestId,
        donorId: 'd1' as DonorId,
        tier: 'EXACT',
        state: 'SENT',
        sentAt: new Date('2026-01-01T23:59:59.000Z'),
      });
      alerts.save({
        id: 'a2' as AlertId,
        requestId: 'r2' as RequestId,
        donorId: 'd1' as DonorId,
        tier: 'EXACT',
        state: 'SENT',
        sentAt: new Date('2026-01-02T00:00:00.000Z'),
      });
      alerts.save({
        id: 'a3' as AlertId,
        requestId: 'r3' as RequestId,
        donorId: 'd1' as DonorId,
        tier: 'EXACT',
        state: 'ACCEPTED',
        sentAt: new Date('2026-01-02T05:00:00.000Z'),
      });
      alerts.save({
        id: 'a4' as AlertId,
        requestId: 'r2' as RequestId,
        donorId: 'd2' as DonorId,
        tier: 'EXACT',
        state: 'SENT',
        sentAt: new Date('2026-01-02T01:00:00.000Z'),
      });

      const counts = alerts.countSinceByDonors(
        ['d1' as DonorId, 'd2' as DonorId, 'd3' as DonorId],
        since,
      );
      expect(counts.get('d1' as DonorId)).toBe(2);
      expect(counts.get('d2' as DonorId)).toBe(1);
      expect(counts.get('d3' as DonorId)).toBeUndefined();
    });
  });

  describe('transactions and deletion', () => {
    it('rolls back changes when runInTransaction throws', () => {
      const storage = createStorage();

      expect(() =>
        storage.runInTransaction(() => {
          storage.donors.save(makeDonor('d-tx'));
          storage.botState.set('k', 'v');
          throw new Error('boom');
        }),
      ).toThrow('boom');

      expect(storage.donors.findById('d-tx' as DonorId)).toBeUndefined();
      expect(storage.botState.get('k')).toBeUndefined();
    });

    it('deleteDonor anonymizes legitimacy_reports and cancels pending outbox rows', () => {
      const { donors, interactions, alerts, reports, outbox } = createStorage();
      const donorId = 'd-del' as DonorId;
      const now = new Date('2026-01-01T00:00:00.000Z');

      donors.save(makeDonor(donorId));
      donors.linkPlatformAccount({
        platform: 'TELEGRAM',
        platformId: 'tg-1',
        donorId,
      });
      interactions.save({
        id: 'i1' as InteractionId,
        donorId,
        requestId: 'r1' as RequestId,
        type: 'ACCEPTED',
        createdAt: now,
      });
      alerts.save({
        id: 'a1' as AlertId,
        requestId: 'r1' as RequestId,
        donorId,
        tier: 'EXACT',
        state: 'SENT',
        sentAt: now,
      });
      reports.save({
        id: 'rep1' as LegitimacyReportId,
        hospitalId: 'h1' as HospitalId,
        donorId,
        requestId: 'r1' as RequestId,
        createdAt: now,
      });
      outbox.enqueue({
        id: 'out-pending',
        platform: 'TELEGRAM',
        recipient: 'tg-1',
        donorId,
        message: { body: 'queued' },
        nextAttemptAt: now,
        createdAt: now,
      });
      outbox.enqueue({
        id: 'out-sent',
        platform: 'TELEGRAM',
        recipient: 'tg-1',
        donorId,
        message: { body: 'already sent' },
        nextAttemptAt: now,
        createdAt: now,
      });
      outbox.markSent('out-sent');

      expect(donors.deleteDonor(donorId)).toBe(true);
      expect(donors.deleteDonor(donorId)).toBe(false);

      expect(donors.findById(donorId)).toBeUndefined();
      expect(donors.listPlatformAccounts(donorId)).toEqual([]);
      expect(interactions.listByDonor(donorId)).toEqual([]);
      expect(alerts.listByDonor(donorId)).toEqual([]);

      const allReports = reports.listAll();
      expect(allReports).toHaveLength(1);
      expect(allReports[0]?.donorId).toBe('deleted');

      expect(outbox.countPending()).toBe(0);
      expect(outbox.purgeCompletedOlderThan(now)).toBe(1);
    });
  });
});
