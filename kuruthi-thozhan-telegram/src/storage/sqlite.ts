/**
 * SQLite implementation of {@link StorageRepositories} using better-sqlite3.
 *
 * Uses a single local file (or `:memory:` for tests) with foreign keys and WAL
 * mode enabled. Schema maps `platform_accounts` -> `donors` so cross-platform
 * Telegram/WhatsApp unification works natively without future migration pain.
 */

import Database from 'better-sqlite3';
import type { DonorId, PlatformAccount } from '../domain/entities.js';
import type { Platform } from '../domain/types.js';
import type {
  AlertRepository,
  BotStateRepository,
  ChapterRepository,
  CoordinatorRepository,
  DonorRepository,
  EscalationStore,
  HospitalRepository,
  InteractionRepository,
  LegitimacyReportRepository,
  OutboxRepository,
  RequestRepository,
  SessionStore,
  StorageRepositories,
  StoredSessionRecord,
} from '../ports/storage.js';
import {
  type AlertRow,
  type ChapterRow,
  type CoordinatorRow,
  type DonorRow,
  type HospitalRow,
  type InteractionRow,
  type OutboxRow,
  type ReportRow,
  type RequestRow,
  mapAlert,
  mapChapter,
  mapCoordinator,
  mapDonor,
  mapHospital,
  mapInteraction,
  mapOutbox,
  mapReport,
  mapRequest,
  toIso,
} from './sqlite/mappers.js';
import { applyMigrations } from './sqlite/schema.js';

interface SessionRow {
  key: string;
  value_json: string;
  last_activity_ms: number;
}

function mapSession(row: SessionRow): StoredSessionRecord {
  return {
    key: row.key,
    valueJson: row.value_json,
    lastActivityMs: row.last_activity_ms,
  };
}

/**
 * Open a SQLite database at `dbPath` (use `':memory:'` for tests) and return
 * initialized repository implementations.
 */
export function openSqliteStorage(dbPath: string): StorageRepositories {
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  applyMigrations(db);

  const donors: DonorRepository = {
    save(donor) {
      db.prepare(
        `INSERT INTO donors (
          id, phone_hash, blood_type, location_ciphertext, location_key_ref,
          status, cooldown_end_date, preferred_platform, last_interacted_platform,
          consent, chapter_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          phone_hash = excluded.phone_hash,
          blood_type = excluded.blood_type,
          location_ciphertext = excluded.location_ciphertext,
          location_key_ref = excluded.location_key_ref,
          status = excluded.status,
          cooldown_end_date = excluded.cooldown_end_date,
          preferred_platform = excluded.preferred_platform,
          last_interacted_platform = excluded.last_interacted_platform,
          consent = excluded.consent,
          chapter_id = excluded.chapter_id`,
      ).run(
        donor.id,
        donor.phoneHash,
        donor.bloodType,
        donor.location.ciphertext,
        donor.location.keyRef,
        donor.status,
        toIso(donor.cooldownEndDate),
        donor.preferredPlatform ?? null,
        donor.lastInteractedPlatform ?? null,
        donor.consent ? 1 : 0,
        donor.chapterId ?? null,
      );
    },
    findById(id) {
      const row = db
        .prepare('SELECT * FROM donors WHERE id = ?')
        .get(id) as DonorRow | undefined;
      return row !== undefined ? mapDonor(row) : undefined;
    },
    findByPhoneHash(phoneHash) {
      const row = db
        .prepare('SELECT * FROM donors WHERE phone_hash = ?')
        .get(phoneHash) as DonorRow | undefined;
      return row !== undefined ? mapDonor(row) : undefined;
    },
    findByPlatformAccount(platform, platformId) {
      const row = db
        .prepare(
          `SELECT d.* FROM donors d
           JOIN platform_accounts pa ON pa.donor_id = d.id
           WHERE pa.platform = ? AND pa.platform_id = ?`,
        )
        .get(platform, platformId) as DonorRow | undefined;
      return row !== undefined ? mapDonor(row) : undefined;
    },
    listAll() {
      const rows = db.prepare('SELECT * FROM donors').all() as DonorRow[];
      return rows.map(mapDonor);
    },
    listByChapter(chapterId) {
      const rows = db
        .prepare('SELECT * FROM donors WHERE chapter_id = ?')
        .all(chapterId) as DonorRow[];
      return rows.map(mapDonor);
    },
    listEligibleByBloodTypes(bloodTypes, excludeDonorIds) {
      if (bloodTypes.length === 0) return [];
      const btPlaceholders = bloodTypes.map(() => '?').join(', ');
      const params: unknown[] = [...bloodTypes];
      let sql = `SELECT * FROM donors
                 WHERE status = 'available'
                   AND consent = 1
                   AND blood_type IN (${btPlaceholders})`;
      if (excludeDonorIds !== undefined && excludeDonorIds.length > 0) {
        const exPlaceholders = excludeDonorIds.map(() => '?').join(', ');
        sql += ` AND id NOT IN (${exPlaceholders})`;
        params.push(...excludeDonorIds);
      }
      const rows = db.prepare(sql).all(...params) as DonorRow[];
      return rows.map(mapDonor);
    },
    linkPlatformAccount(account: PlatformAccount) {
      db.prepare(
        `INSERT INTO platform_accounts (platform, platform_id, donor_id)
         VALUES (?, ?, ?)
         ON CONFLICT(platform, platform_id) DO UPDATE SET
           donor_id = excluded.donor_id`,
      ).run(account.platform, account.platformId, account.donorId);
    },
    listPlatformAccounts(donorId) {
      const rows = db
        .prepare(
          'SELECT platform, platform_id, donor_id FROM platform_accounts WHERE donor_id = ?',
        )
        .all(donorId) as {
        platform: string;
        platform_id: string;
        donor_id: string;
      }[];
      return rows.map((r) => ({
        platform: r.platform as Platform,
        platformId: r.platform_id,
        donorId: r.donor_id as DonorId,
      }));
    },
    listAllPlatformAccounts() {
      const rows = db
        .prepare('SELECT platform, platform_id, donor_id FROM platform_accounts')
        .all() as {
        platform: string;
        platform_id: string;
        donor_id: string;
      }[];
      return rows.map((r) => ({
        platform: r.platform as Platform,
        platformId: r.platform_id,
        donorId: r.donor_id as DonorId,
      }));
    },
    deleteDonor(donorId) {
      const tx = db.transaction((id: string) => {
        db.prepare('DELETE FROM interactions WHERE donor_id = ?').run(id);
        db.prepare('DELETE FROM alerts WHERE donor_id = ?').run(id);
        db.prepare(
          "DELETE FROM outbox WHERE donor_id = ? AND status = 'PENDING'",
        ).run(id);
        db.prepare(
          "UPDATE legitimacy_reports SET donor_id = 'deleted' WHERE donor_id = ?",
        ).run(id);
        db.prepare('DELETE FROM platform_accounts WHERE donor_id = ?').run(id);
        const result = db.prepare('DELETE FROM donors WHERE id = ?').run(id);
        return result.changes > 0;
      });
      return tx(donorId);
    },
    expireCooldown(donorId) {
      const result = db
        .prepare(
          "UPDATE donors SET status = 'available', cooldown_end_date = NULL WHERE id = ? AND status = 'cooldown'",
        )
        .run(donorId);
      return result.changes > 0;
    },
  };

  const hospitals: HospitalRepository = {
    save(hospital) {
      db.prepare(
        `INSERT INTO hospitals (
          id, name, registration_number, address, phone, email,
          verification_status, token, token_expiry, suspended,
          lat, lng, location_name
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          registration_number = excluded.registration_number,
          address = excluded.address,
          phone = excluded.phone,
          email = excluded.email,
          verification_status = excluded.verification_status,
          token = excluded.token,
          token_expiry = excluded.token_expiry,
          suspended = excluded.suspended,
          lat = excluded.lat,
          lng = excluded.lng,
          location_name = excluded.location_name`,
      ).run(
        hospital.id,
        hospital.name,
        hospital.registrationNumber,
        hospital.address,
        hospital.phone,
        hospital.email,
        hospital.verificationStatus,
        hospital.token ?? null,
        toIso(hospital.tokenExpiry),
        hospital.suspended ? 1 : 0,
        hospital.location?.lat ?? null,
        hospital.location?.lng ?? null,
        hospital.location?.name ?? null,
      );
    },
    findById(id) {
      const row = db
        .prepare('SELECT * FROM hospitals WHERE id = ?')
        .get(id) as HospitalRow | undefined;
      return row !== undefined ? mapHospital(row) : undefined;
    },
    listAll() {
      const rows = db
        .prepare('SELECT * FROM hospitals ORDER BY name ASC')
        .all() as HospitalRow[];
      return rows.map(mapHospital);
    },
  };

  const chapters: ChapterRepository = {
    save(chapter) {
      db.prepare(
        `INSERT INTO chapters (id, name, lat, lng, location_name)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           lat = excluded.lat,
           lng = excluded.lng,
           location_name = excluded.location_name`,
      ).run(
        chapter.id,
        chapter.name,
        chapter.location?.lat ?? null,
        chapter.location?.lng ?? null,
        chapter.location?.name ?? null,
      );
    },
    findById(id) {
      const row = db
        .prepare('SELECT * FROM chapters WHERE id = ?')
        .get(id) as ChapterRow | undefined;
      return row !== undefined ? mapChapter(row) : undefined;
    },
    listAll() {
      const rows = db
        .prepare('SELECT * FROM chapters ORDER BY name ASC')
        .all() as ChapterRow[];
      return rows.map(mapChapter);
    },
  };

  const coordinators: CoordinatorRepository = {
    save(coordinator) {
      db.prepare(
        `INSERT INTO coordinators (platform, platform_id, name, chapter_id, active)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(platform, platform_id) DO UPDATE SET
           name = excluded.name,
           chapter_id = excluded.chapter_id,
           active = excluded.active`,
      ).run(
        coordinator.platform,
        coordinator.platformId,
        coordinator.name,
        coordinator.chapterId ?? null,
        coordinator.active ? 1 : 0,
      );
    },
    find(platform, platformId) {
      const row = db
        .prepare(
          'SELECT * FROM coordinators WHERE platform = ? AND platform_id = ?',
        )
        .get(platform, platformId) as CoordinatorRow | undefined;
      return row !== undefined ? mapCoordinator(row) : undefined;
    },
    listActive(platform) {
      const rows =
        platform !== undefined
          ? (db
              .prepare(
                'SELECT * FROM coordinators WHERE active = 1 AND platform = ?',
              )
              .all(platform) as CoordinatorRow[])
          : (db
              .prepare('SELECT * FROM coordinators WHERE active = 1')
              .all() as CoordinatorRow[]);
      return rows.map(mapCoordinator);
    },
  };

  const requests: RequestRepository = {
    save(req) {
      db.prepare(
        `INSERT INTO blood_requests (
          id, hospital_id, blood_type, units_needed, urgency,
          hospital_lat, hospital_lng, hospital_location_name,
          match_preference, status, current_radius_km, created_at,
          requester_platform, requester_platform_id, requester_contact,
          requester_lat, requester_lng, requester_location_name,
          patient_ref, slip_photo_file_id, flagged_reason,
          approved_by, tier_stage, last_dispatched_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          hospital_id = excluded.hospital_id,
          blood_type = excluded.blood_type,
          units_needed = excluded.units_needed,
          urgency = excluded.urgency,
          hospital_lat = excluded.hospital_lat,
          hospital_lng = excluded.hospital_lng,
          hospital_location_name = excluded.hospital_location_name,
          match_preference = excluded.match_preference,
          status = excluded.status,
          current_radius_km = excluded.current_radius_km,
          requester_platform = excluded.requester_platform,
          requester_platform_id = excluded.requester_platform_id,
          requester_contact = excluded.requester_contact,
          requester_lat = excluded.requester_lat,
          requester_lng = excluded.requester_lng,
          requester_location_name = excluded.requester_location_name,
          patient_ref = excluded.patient_ref,
          slip_photo_file_id = excluded.slip_photo_file_id,
          flagged_reason = excluded.flagged_reason,
          approved_by = excluded.approved_by,
          tier_stage = excluded.tier_stage,
          last_dispatched_at = excluded.last_dispatched_at`,
      ).run(
        req.id,
        req.hospitalId,
        req.bloodType,
        req.unitsNeeded,
        req.urgency,
        req.hospitalLocation.lat,
        req.hospitalLocation.lng,
        req.hospitalLocation.name ?? null,
        req.matchPreference,
        req.status,
        req.currentRadiusKm,
        req.createdAt.toISOString(),
        req.requesterPlatform ?? null,
        req.requesterPlatformId ?? null,
        req.requesterContact ?? null,
        req.requesterLocation?.lat ?? null,
        req.requesterLocation?.lng ?? null,
        req.requesterLocation?.name ?? null,
        req.patientRef ?? null,
        req.slipPhotoFileId ?? null,
        req.flaggedReason ?? null,
        req.approvedBy ?? null,
        req.tierStage ?? null,
        toIso(req.lastDispatchedAt),
      );
    },
    findById(id) {
      const row = db
        .prepare('SELECT * FROM blood_requests WHERE id = ?')
        .get(id) as RequestRow | undefined;
      return row !== undefined ? mapRequest(row) : undefined;
    },
    listAll() {
      const rows = db
        .prepare('SELECT * FROM blood_requests ORDER BY created_at DESC')
        .all() as RequestRow[];
      return rows.map(mapRequest);
    },
    listByStatuses(statuses) {
      if (statuses.length === 0) return [];
      const placeholders = statuses.map(() => '?').join(', ');
      const rows = db
        .prepare(
          `SELECT * FROM blood_requests WHERE status IN (${placeholders}) ORDER BY created_at DESC`,
        )
        .all(...statuses) as RequestRow[];
      return rows.map(mapRequest);
    },
    listByRequester(platform, platformId) {
      const rows = db
        .prepare(
          `SELECT * FROM blood_requests
           WHERE requester_platform = ? AND requester_platform_id = ?
           ORDER BY created_at DESC`,
        )
        .all(platform, platformId) as RequestRow[];
      return rows.map(mapRequest);
    },
    listSince(since) {
      const rows = db
        .prepare(
          'SELECT * FROM blood_requests WHERE created_at >= ? ORDER BY created_at DESC',
        )
        .all(since.toISOString()) as RequestRow[];
      return rows.map(mapRequest);
    },
    updateLastDispatchedAt(requestId, at) {
      db.prepare(
        'UPDATE blood_requests SET last_dispatched_at = ? WHERE id = ?',
      ).run(at.toISOString(), requestId);
    },
    purgeSensitiveFields(requestId) {
      db.prepare(
        `UPDATE blood_requests
         SET requester_contact = NULL,
             requester_lat = NULL,
             requester_lng = NULL,
             requester_location_name = NULL,
             patient_ref = NULL,
             slip_photo_file_id = NULL
         WHERE id = ?`,
      ).run(requestId);
    },
  };

  const alerts: AlertRepository = {
    save(alert) {
      db.prepare(
        `INSERT INTO alerts (
          id, request_id, donor_id, tier, state, sent_at, eta_minutes,
          donation_confirmed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          request_id = excluded.request_id,
          donor_id = excluded.donor_id,
          tier = excluded.tier,
          state = excluded.state,
          sent_at = excluded.sent_at,
          eta_minutes = excluded.eta_minutes,
          donation_confirmed_at = excluded.donation_confirmed_at`,
      ).run(
        alert.id,
        alert.requestId,
        alert.donorId,
        alert.tier,
        alert.state,
        alert.sentAt.toISOString(),
        alert.etaMinutes ?? null,
        toIso(alert.donationConfirmedAt),
      );
    },
    findById(id) {
      const row = db
        .prepare('SELECT * FROM alerts WHERE id = ?')
        .get(id) as AlertRow | undefined;
      return row !== undefined ? mapAlert(row) : undefined;
    },
    findByRequestAndDonor(requestId, donorId) {
      const row = db
        .prepare('SELECT * FROM alerts WHERE request_id = ? AND donor_id = ?')
        .get(requestId, donorId) as AlertRow | undefined;
      return row !== undefined ? mapAlert(row) : undefined;
    },
    listByRequest(requestId) {
      const rows = db
        .prepare('SELECT * FROM alerts WHERE request_id = ?')
        .all(requestId) as AlertRow[];
      return rows.map(mapAlert);
    },
    listByDonor(donorId) {
      const rows = db
        .prepare('SELECT * FROM alerts WHERE donor_id = ?')
        .all(donorId) as AlertRow[];
      return rows.map(mapAlert);
    },
    listByState(state) {
      const rows = db
        .prepare('SELECT * FROM alerts WHERE state = ?')
        .all(state) as AlertRow[];
      return rows.map(mapAlert);
    },
    countSinceByDonors(donorIds, since) {
      const counts = new Map<DonorId, number>();
      if (donorIds.length === 0) return counts;
      const placeholders = donorIds.map(() => '?').join(', ');
      const rows = db
        .prepare(
          `SELECT donor_id, COUNT(*) AS cnt
           FROM alerts
           WHERE sent_at >= ? AND donor_id IN (${placeholders})
           GROUP BY donor_id`,
        )
        .all(since.toISOString(), ...donorIds) as {
        donor_id: string;
        cnt: number;
      }[];
      for (const row of rows) {
        counts.set(row.donor_id as DonorId, row.cnt);
      }
      return counts;
    },
  };

  const interactions: InteractionRepository = {
    save(record) {
      db.prepare(
        `INSERT INTO interactions (id, donor_id, request_id, type, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING`,
      ).run(
        record.id,
        record.donorId,
        record.requestId,
        record.type,
        record.createdAt.toISOString(),
      );
    },
    listByDonor(donorId) {
      const rows = db
        .prepare('SELECT * FROM interactions WHERE donor_id = ?')
        .all(donorId) as InteractionRow[];
      return rows.map(mapInteraction);
    },
    listByRequest(requestId) {
      const rows = db
        .prepare('SELECT * FROM interactions WHERE request_id = ?')
        .all(requestId) as InteractionRow[];
      return rows.map(mapInteraction);
    },
    listAll() {
      const rows = db
        .prepare('SELECT * FROM interactions')
        .all() as InteractionRow[];
      return rows.map(mapInteraction);
    },
    deleteOlderThan(cutoff) {
      const result = db
        .prepare('DELETE FROM interactions WHERE created_at <= ?')
        .run(cutoff.toISOString());
      return result.changes;
    },
    deleteByDonor(donorId) {
      const result = db
        .prepare('DELETE FROM interactions WHERE donor_id = ?')
        .run(donorId);
      return result.changes;
    },
  };

  const reports: LegitimacyReportRepository = {
    save(report) {
      db.prepare(
        `INSERT INTO legitimacy_reports (
          id, hospital_id, donor_id, request_id, created_at
        ) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(hospital_id, donor_id, request_id)
          WHERE request_id IS NOT NULL AND donor_id != 'deleted'
          DO NOTHING`,
      ).run(
        report.id,
        report.hospitalId,
        report.donorId,
        report.requestId ?? null,
        report.createdAt.toISOString(),
      );
    },
    hasReport(hospitalId, donorId, requestId) {
      const row =
        requestId !== undefined
          ? db
              .prepare(
                `SELECT 1 FROM legitimacy_reports
                 WHERE hospital_id = ? AND donor_id = ? AND request_id = ?
                 LIMIT 1`,
              )
              .get(hospitalId, donorId, requestId)
          : db
              .prepare(
                `SELECT 1 FROM legitimacy_reports
                 WHERE hospital_id = ? AND donor_id = ?
                 LIMIT 1`,
              )
              .get(hospitalId, donorId);
      return row !== undefined;
    },
    listByHospital(hospitalId) {
      const rows = db
        .prepare('SELECT * FROM legitimacy_reports WHERE hospital_id = ?')
        .all(hospitalId) as ReportRow[];
      return rows.map(mapReport);
    },
    listAll() {
      const rows = db
        .prepare('SELECT * FROM legitimacy_reports')
        .all() as ReportRow[];
      return rows.map(mapReport);
    },
  };

  const botState: BotStateRepository = {
    get(key) {
      const row = db
        .prepare('SELECT value FROM bot_state WHERE key = ?')
        .get(key) as { value: string } | undefined;
      return row?.value;
    },
    set(key, value) {
      db.prepare(
        `INSERT INTO bot_state (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).run(key, value);
    },
  };

  const sessions: SessionStore = {
    get(key) {
      const row = db
        .prepare(
          'SELECT key, value_json, last_activity_ms FROM sessions WHERE key = ?',
        )
        .get(key) as SessionRow | undefined;
      return row !== undefined ? mapSession(row) : undefined;
    },
    set(record) {
      db.prepare(
        `INSERT INTO sessions (key, value_json, last_activity_ms)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           last_activity_ms = excluded.last_activity_ms`,
      ).run(record.key, record.valueJson, record.lastActivityMs);
    },
    delete(key) {
      db.prepare('DELETE FROM sessions WHERE key = ?').run(key);
    },
    listExpired(cutoffMs) {
      const rows = db
        .prepare(
          `SELECT key, value_json, last_activity_ms
           FROM sessions
           WHERE last_activity_ms <= ?
           ORDER BY last_activity_ms ASC`,
        )
        .all(cutoffMs) as SessionRow[];
      return rows.map(mapSession);
    },
    count() {
      const row = db
        .prepare('SELECT COUNT(*) AS cnt FROM sessions')
        .get() as { cnt: number };
      return row.cnt;
    },
    evictOldest(maxEntries) {
      const tx = db.transaction((limit: number) => {
        const cap = Math.max(0, limit);
        const row = db
          .prepare('SELECT COUNT(*) AS cnt FROM sessions')
          .get() as { cnt: number };
        const excess = row.cnt - cap;
        if (excess <= 0) return 0;
        const result = db
          .prepare(
            `DELETE FROM sessions
             WHERE key IN (
               SELECT key FROM sessions
               ORDER BY last_activity_ms ASC, key ASC
               LIMIT ?
             )`,
          )
          .run(excess);
        return result.changes;
      });
      return tx(maxEntries);
    },
  };

  const escalations: EscalationStore = {
    listLevels(requestId) {
      const rows = db
        .prepare(
          'SELECT level FROM request_escalations WHERE request_id = ?',
        )
        .all(requestId) as { level: string }[];
      return new Set(rows.map((r) => r.level));
    },
    markSent(requestId, level, sentAt) {
      db.prepare(
        `INSERT INTO request_escalations (request_id, level, sent_at)
         VALUES (?, ?, ?)
         ON CONFLICT(request_id, level) DO NOTHING`,
      ).run(requestId, level, sentAt.toISOString());
    },
    deleteForRequest(requestId) {
      db.prepare('DELETE FROM request_escalations WHERE request_id = ?').run(
        requestId,
      );
    },
  };

  const outbox: OutboxRepository = {
    enqueue(msg) {
      db.prepare(
        `INSERT INTO outbox (
          id, platform, recipient, donor_id, message_json,
          status, attempts, next_attempt_at, last_error, created_at
        ) VALUES (?, ?, ?, ?, ?, 'PENDING', 0, ?, NULL, ?)
        ON CONFLICT(id) DO NOTHING`,
      ).run(
        msg.id,
        msg.platform,
        msg.recipient,
        msg.donorId ?? null,
        JSON.stringify(msg.message),
        msg.nextAttemptAt.toISOString(),
        msg.createdAt.toISOString(),
      );
    },
    listDue(now, limit = 25) {
      const rows = db
        .prepare(
          `SELECT * FROM outbox
           WHERE status = 'PENDING' AND next_attempt_at <= ?
           ORDER BY next_attempt_at ASC, created_at ASC
           LIMIT ?`,
        )
        .all(now.toISOString(), limit) as OutboxRow[];
      return rows.map(mapOutbox);
    },
    markSent(id) {
      db.prepare(
        "UPDATE outbox SET status = 'SENT', last_error = NULL WHERE id = ?",
      ).run(id);
    },
    markRetry(id, attempts, nextAttemptAt, error) {
      db.prepare(
        `UPDATE outbox
         SET status = 'PENDING',
             attempts = ?,
             next_attempt_at = ?,
             last_error = ?
         WHERE id = ?`,
      ).run(attempts, nextAttemptAt.toISOString(), error, id);
    },
    markFailed(id, attempts, error) {
      db.prepare(
        `UPDATE outbox
         SET status = 'FAILED',
             attempts = ?,
             last_error = ?
         WHERE id = ?`,
      ).run(attempts, error, id);
    },
    countPending() {
      const row = db
        .prepare("SELECT COUNT(*) AS cnt FROM outbox WHERE status = 'PENDING'")
        .get() as { cnt: number };
      return row.cnt;
    },
    purgeCompletedOlderThan(cutoff) {
      const result = db
        .prepare(
          "DELETE FROM outbox WHERE status IN ('SENT', 'FAILED') AND created_at <= ?",
        )
        .run(cutoff.toISOString());
      return result.changes;
    },
  };

  return {
    donors,
    hospitals,
    chapters,
    coordinators,
    requests,
    alerts,
    interactions,
    reports,
    botState,
    sessions,
    escalations,
    outbox,
    runInTransaction<T>(fn: () => T): T {
      return db.transaction(fn)();
    },
    close() {
      db.close();
    },
  };
}
