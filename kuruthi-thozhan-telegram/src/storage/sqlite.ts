/**
 * SQLite implementation of {@link StorageRepositories} using better-sqlite3.
 *
 * Uses a single local file (or `:memory:` for tests) with foreign keys and WAL
 * mode enabled. Schema maps `platform_accounts` -> `donors` so cross-platform
 * Telegram/WhatsApp unification works natively without future migration pain.
 */

import Database from 'better-sqlite3';
import type {
  Alert,
  AlertId,
  AuthToken,
  BloodRequest,
  Chapter,
  Coordinator,
  DonorId,
  DonorProfile,
  Hospital,
  HospitalId,
  InteractionId,
  InteractionRecord,
  InteractionType,
  LegitimacyReport,
  LegitimacyReportId,
  Location,
  PlatformAccount,
  RequestId,
} from '../domain/entities.js';
import type {
  AlertState,
  AvailabilityStatus,
  BloodType,
  MatchPreference,
  MatchTier,
  Platform,
  RequestStatus,
  Urgency,
  VerificationStatus,
} from '../domain/types.js';
import type {
  AlertRepository,
  BotStateRepository,
  ChapterRepository,
  CoordinatorRepository,
  DonorRepository,
  HospitalRepository,
  InteractionRepository,
  LegitimacyReportRepository,
  RequestRepository,
  StorageRepositories,
} from './repositories.js';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS chapters (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  lat REAL,
  lng REAL,
  location_name TEXT
);

CREATE TABLE IF NOT EXISTS hospitals (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  registration_number TEXT NOT NULL,
  address TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT NOT NULL,
  verification_status TEXT NOT NULL,
  token TEXT,
  token_expiry TEXT,
  suspended INTEGER NOT NULL DEFAULT 0,
  lat REAL,
  lng REAL,
  location_name TEXT
);

CREATE TABLE IF NOT EXISTS coordinators (
  platform TEXT NOT NULL,
  platform_id TEXT NOT NULL,
  name TEXT NOT NULL,
  chapter_id TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (platform, platform_id)
);

CREATE TABLE IF NOT EXISTS donors (
  id TEXT PRIMARY KEY,
  phone_hash TEXT NOT NULL UNIQUE,
  blood_type TEXT NOT NULL,
  location_ciphertext TEXT NOT NULL,
  location_key_ref TEXT NOT NULL,
  status TEXT NOT NULL,
  cooldown_end_date TEXT,
  preferred_platform TEXT,
  last_interacted_platform TEXT,
  consent INTEGER NOT NULL,
  chapter_id TEXT
);

CREATE TABLE IF NOT EXISTS platform_accounts (
  platform TEXT NOT NULL,
  platform_id TEXT NOT NULL,
  donor_id TEXT NOT NULL,
  PRIMARY KEY (platform, platform_id),
  FOREIGN KEY (donor_id) REFERENCES donors(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_platform_accounts_donor
  ON platform_accounts(donor_id);

CREATE TABLE IF NOT EXISTS blood_requests (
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
  requester_contact TEXT,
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

CREATE INDEX IF NOT EXISTS idx_blood_requests_status
  ON blood_requests(status);
CREATE INDEX IF NOT EXISTS idx_blood_requests_hosp_status
  ON blood_requests(hospital_id, status);
CREATE INDEX IF NOT EXISTS idx_blood_requests_requester
  ON blood_requests(requester_platform, requester_platform_id);
CREATE INDEX IF NOT EXISTS idx_blood_requests_created
  ON blood_requests(created_at);

CREATE INDEX IF NOT EXISTS idx_donors_chapter
  ON donors(chapter_id);
CREATE INDEX IF NOT EXISTS idx_donors_status_cooldown
  ON donors(status, cooldown_end_date);

CREATE TABLE IF NOT EXISTS alerts (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  donor_id TEXT NOT NULL,
  tier TEXT NOT NULL,
  state TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  eta_minutes INTEGER,
  UNIQUE (request_id, donor_id)
);

CREATE INDEX IF NOT EXISTS idx_alerts_request ON alerts(request_id);
CREATE INDEX IF NOT EXISTS idx_alerts_donor ON alerts(donor_id);
CREATE INDEX IF NOT EXISTS idx_alerts_state ON alerts(state);
CREATE INDEX IF NOT EXISTS idx_alerts_donor_sent ON alerts(donor_id, sent_at);
CREATE INDEX IF NOT EXISTS idx_alerts_request_state ON alerts(request_id, state);

CREATE TABLE IF NOT EXISTS interactions (
  id TEXT PRIMARY KEY,
  donor_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  type TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_interactions_donor ON interactions(donor_id);
CREATE INDEX IF NOT EXISTS idx_interactions_request ON interactions(request_id);
CREATE INDEX IF NOT EXISTS idx_interactions_created ON interactions(created_at);

CREATE TABLE IF NOT EXISTS legitimacy_reports (
  id TEXT PRIMARY KEY,
  hospital_id TEXT NOT NULL,
  donor_id TEXT NOT NULL,
  request_id TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reports_hospital
  ON legitimacy_reports(hospital_id);
CREATE INDEX IF NOT EXISTS idx_reports_hospital_created
  ON legitimacy_reports(hospital_id, created_at);

CREATE TABLE IF NOT EXISTS bot_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

function toLocation(
  lat: number | null,
  lng: number | null,
  name: string | null,
): Location | undefined {
  if (lat === null || lng === null) return undefined;
  return name !== null ? { lat, lng, name } : { lat, lng };
}

function toIso(date: Date | undefined): string | null {
  return date !== undefined ? date.toISOString() : null;
}

function fromIso(raw: string | null): Date | undefined {
  return raw !== null ? new Date(raw) : undefined;
}

interface DonorRow {
  id: string;
  phone_hash: string;
  blood_type: string;
  location_ciphertext: string;
  location_key_ref: string;
  status: string;
  cooldown_end_date: string | null;
  preferred_platform: string | null;
  last_interacted_platform: string | null;
  consent: number;
  chapter_id: string | null;
}

function mapDonor(row: DonorRow): DonorProfile {
  const cooldownEndDate = fromIso(row.cooldown_end_date);
  return {
    id: row.id as DonorId,
    phoneHash: row.phone_hash,
    bloodType: row.blood_type as BloodType,
    location: {
      ciphertext: row.location_ciphertext,
      keyRef: row.location_key_ref,
    },
    status: row.status as AvailabilityStatus,
    ...(cooldownEndDate !== undefined ? { cooldownEndDate } : {}),
    ...(row.preferred_platform !== null
      ? { preferredPlatform: row.preferred_platform as Platform }
      : {}),
    ...(row.last_interacted_platform !== null
      ? { lastInteractedPlatform: row.last_interacted_platform as Platform }
      : {}),
    consent: row.consent === 1,
    ...(row.chapter_id !== null ? { chapterId: row.chapter_id } : {}),
  };
}

interface HospitalRow {
  id: string;
  name: string;
  registration_number: string;
  address: string;
  phone: string;
  email: string;
  verification_status: string;
  token: string | null;
  token_expiry: string | null;
  suspended: number;
  lat: number | null;
  lng: number | null;
  location_name: string | null;
}

function mapHospital(row: HospitalRow): Hospital {
  const tokenExpiry = fromIso(row.token_expiry);
  const location = toLocation(row.lat, row.lng, row.location_name);
  return {
    id: row.id as HospitalId,
    name: row.name,
    registrationNumber: row.registration_number,
    address: row.address,
    phone: row.phone,
    email: row.email,
    verificationStatus: row.verification_status as VerificationStatus,
    ...(row.token !== null ? { token: row.token as AuthToken } : {}),
    ...(tokenExpiry !== undefined ? { tokenExpiry } : {}),
    suspended: row.suspended === 1,
    ...(location !== undefined ? { location } : {}),
  };
}

interface ChapterRow {
  id: string;
  name: string;
  lat: number | null;
  lng: number | null;
  location_name: string | null;
}

function mapChapter(row: ChapterRow): Chapter {
  const location = toLocation(row.lat, row.lng, row.location_name);
  return {
    id: row.id,
    name: row.name,
    ...(location !== undefined ? { location } : {}),
  };
}

interface CoordinatorRow {
  platform: string;
  platform_id: string;
  name: string;
  chapter_id: string | null;
  active: number;
}

function mapCoordinator(row: CoordinatorRow): Coordinator {
  return {
    platform: row.platform as Platform,
    platformId: row.platform_id,
    name: row.name,
    ...(row.chapter_id !== null ? { chapterId: row.chapter_id } : {}),
    active: row.active === 1,
  };
}

interface RequestRow {
  id: string;
  hospital_id: string;
  blood_type: string;
  units_needed: number;
  urgency: string;
  hospital_lat: number;
  hospital_lng: number;
  hospital_location_name: string | null;
  match_preference: string;
  status: string;
  current_radius_km: number;
  created_at: string;
  requester_platform: string | null;
  requester_platform_id: string | null;
  requester_contact: string | null;
  requester_lat: number | null;
  requester_lng: number | null;
  requester_location_name: string | null;
  patient_ref: string | null;
  slip_photo_file_id: string | null;
  flagged_reason: string | null;
  approved_by: string | null;
  tier_stage: string | null;
  last_dispatched_at: string | null;
}

function mapRequest(row: RequestRow): BloodRequest {
  const hospitalLocation: Location =
    row.hospital_location_name !== null
      ? {
          lat: row.hospital_lat,
          lng: row.hospital_lng,
          name: row.hospital_location_name,
        }
      : { lat: row.hospital_lat, lng: row.hospital_lng };
  const requesterLocation = toLocation(
    row.requester_lat,
    row.requester_lng,
    row.requester_location_name,
  );
  const lastDispatchedAt = fromIso(row.last_dispatched_at);

  return {
    id: row.id as RequestId,
    hospitalId: row.hospital_id as HospitalId,
    bloodType: row.blood_type as BloodType,
    unitsNeeded: row.units_needed,
    urgency: row.urgency as Urgency,
    hospitalLocation,
    matchPreference: row.match_preference as MatchPreference,
    status: row.status as RequestStatus,
    currentRadiusKm: row.current_radius_km,
    createdAt: new Date(row.created_at),
    ...(row.requester_platform !== null
      ? { requesterPlatform: row.requester_platform as Platform }
      : {}),
    ...(row.requester_platform_id !== null
      ? { requesterPlatformId: row.requester_platform_id }
      : {}),
    ...(row.requester_contact !== null
      ? { requesterContact: row.requester_contact }
      : {}),
    ...(requesterLocation !== undefined ? { requesterLocation } : {}),
    ...(row.patient_ref !== null ? { patientRef: row.patient_ref } : {}),
    ...(row.slip_photo_file_id !== null
      ? { slipPhotoFileId: row.slip_photo_file_id }
      : {}),
    ...(row.flagged_reason !== null
      ? { flaggedReason: row.flagged_reason }
      : {}),
    ...(row.approved_by !== null ? { approvedBy: row.approved_by } : {}),
    ...(row.tier_stage !== null ? { tierStage: row.tier_stage as MatchTier } : {}),
    ...(lastDispatchedAt !== undefined ? { lastDispatchedAt } : {}),
  };
}

interface AlertRow {
  id: string;
  request_id: string;
  donor_id: string;
  tier: string;
  state: string;
  sent_at: string;
  eta_minutes: number | null;
}

function mapAlert(row: AlertRow): Alert {
  return {
    id: row.id as AlertId,
    requestId: row.request_id as RequestId,
    donorId: row.donor_id as DonorId,
    tier: row.tier as MatchTier,
    state: row.state as AlertState,
    sentAt: new Date(row.sent_at),
    ...(row.eta_minutes !== null ? { etaMinutes: row.eta_minutes } : {}),
  };
}

interface InteractionRow {
  id: string;
  donor_id: string;
  request_id: string;
  type: string;
  created_at: string;
}

function mapInteraction(row: InteractionRow): InteractionRecord {
  return {
    id: row.id as InteractionId,
    donorId: row.donor_id as DonorId,
    requestId: row.request_id as RequestId,
    type: row.type as InteractionType,
    createdAt: new Date(row.created_at),
  };
}

interface ReportRow {
  id: string;
  hospital_id: string;
  donor_id: string;
  request_id: string | null;
  created_at: string;
}

function mapReport(row: ReportRow): LegitimacyReport {
  return {
    id: row.id as LegitimacyReportId,
    hospitalId: row.hospital_id as HospitalId,
    donorId: row.donor_id as DonorId,
    ...(row.request_id !== null
      ? { requestId: row.request_id as RequestId }
      : {}),
    createdAt: new Date(row.created_at),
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
  db.exec(SCHEMA_SQL);

  // Deduplicate any legacy legitimacy_reports rows before enforcing the unique index.
  db.exec(`
    DELETE FROM legitimacy_reports
    WHERE request_id IS NOT NULL
      AND donor_id != 'deleted'
      AND rowid NOT IN (
        SELECT MIN(rowid)
        FROM legitimacy_reports
        WHERE request_id IS NOT NULL
          AND donor_id != 'deleted'
        GROUP BY hospital_id, donor_id, request_id
      );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_reports_unique
      ON legitimacy_reports(hospital_id, donor_id, request_id)
      WHERE request_id IS NOT NULL AND donor_id != 'deleted';
  `);

  // Additive migration for existing databases created before requester_contact.
  const reqCols = db
    .prepare('PRAGMA table_info(blood_requests)')
    .all() as { name: string }[];
  if (!reqCols.some((c) => c.name === 'requester_contact')) {
    db.exec('ALTER TABLE blood_requests ADD COLUMN requester_contact TEXT');
  }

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
          id, request_id, donor_id, tier, state, sent_at, eta_minutes
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          request_id = excluded.request_id,
          donor_id = excluded.donor_id,
          tier = excluded.tier,
          state = excluded.state,
          sent_at = excluded.sent_at,
          eta_minutes = excluded.eta_minutes`,
      ).run(
        alert.id,
        alert.requestId,
        alert.donorId,
        alert.tier,
        alert.state,
        alert.sentAt.toISOString(),
        alert.etaMinutes ?? null,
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
    runInTransaction<T>(fn: () => T): T {
      return db.transaction(fn)();
    },
    close() {
      db.close();
    },
  };
}
