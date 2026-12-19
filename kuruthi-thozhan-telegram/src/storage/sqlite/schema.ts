/**
 * Versioned SQLite schema migrations for KuruthiThozhan.
 *
 * Uses `PRAGMA user_version` so migrations are strictly ordered, transactional,
 * and idempotent across fresh `:memory:` databases, pre-existing Phase 0 (v0)
 * files, and already-upgraded databases.
 */

import type Database from 'better-sqlite3';

export const CURRENT_SCHEMA_VERSION = 3;

const V1_SCHEMA_SQL = `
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

const V1_DEDUPE_AND_UNIQUE_INDEX_SQL = `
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
`;

const V2_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sessions (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  last_activity_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_activity
  ON sessions(last_activity_ms);

CREATE TABLE IF NOT EXISTS request_escalations (
  request_id TEXT NOT NULL,
  level TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  PRIMARY KEY (request_id, level)
);

CREATE TABLE IF NOT EXISTS outbox (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  recipient TEXT NOT NULL,
  donor_id TEXT,
  message_json TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  last_error TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_outbox_due
  ON outbox(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_outbox_created
  ON outbox(created_at);
`;

function applyV1(db: Database.Database): void {
  db.exec(V1_SCHEMA_SQL);

  // Additive migration for pre-existing Phase 0 databases created before requester_contact.
  const reqCols = db
    .prepare('PRAGMA table_info(blood_requests)')
    .all() as { name: string }[];
  if (!reqCols.some((c) => c.name === 'requester_contact')) {
    db.exec('ALTER TABLE blood_requests ADD COLUMN requester_contact TEXT');
  }

  // Deduplicate any legacy legitimacy_reports rows before enforcing the unique index.
  db.exec(V1_DEDUPE_AND_UNIQUE_INDEX_SQL);
  db.pragma('user_version = 1');
}

function applyV2(db: Database.Database): void {
  db.exec(V2_SCHEMA_SQL);
  db.pragma('user_version = 2');
}

function applyV3(db: Database.Database): void {
  const alertCols = db
    .prepare('PRAGMA table_info(alerts)')
    .all() as { name: string }[];
  if (!alertCols.some((c) => c.name === 'donation_confirmed_at')) {
    db.exec('ALTER TABLE alerts ADD COLUMN donation_confirmed_at TEXT');
  }
  db.pragma(`user_version = ${CURRENT_SCHEMA_VERSION}`);
}

/**
 * Apply all pending SQLite schema migrations up to {@link CURRENT_SCHEMA_VERSION}.
 */
export function applyMigrations(db: Database.Database): void {
  const currentVersion = db.pragma('user_version', { simple: true }) as number;
  if (currentVersion >= CURRENT_SCHEMA_VERSION) {
    return;
  }

  const migrate = db.transaction(() => {
    const version = db.pragma('user_version', { simple: true }) as number;
    if (version < 1) {
      applyV1(db);
    }
    if (version < 2) {
      applyV2(db);
    }
    if (version < 3) {
      applyV3(db);
    }
  });

  migrate();
}
