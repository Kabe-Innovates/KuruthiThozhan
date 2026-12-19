# Architecture and Data Model

KuruthiThozhan uses a **Hexagonal (Ports and Adapters)** architecture in strict TypeScript. All business logic, matching math, and conversation state machines are isolated from messaging transport formats and persistence details.

## Layer Overview

```mermaid
flowchart TD
    subgraph Transports["Platform Adapters (src/adapters/)"]
        TG["TelegramAdapter<br/>(Long-polling, inline & reply keyboards)"]
        WA["WhatsAppAdapter<br/>(Phase 2 webhook / templates)"]
    end

    subgraph Port["Transport Port"]
        PA["PlatformAdapter Interface<br/>(port.ts)"]
    end

    subgraph Orchestration["Orchestrator (src/orchestrator/)"]
        CO["ConversationOrchestrator<br/>(15m idle timeout, routing, maintenance tick)"]
        REG["RegistrationService<br/>(contact -> blood -> GPS -> consent)"]
        REQ["RequestFlowService<br/>(hospital -> blood -> units -> urgency -> GPS -> ref -> contact -> slip)"]
    end

    subgraph Services["Application Services (src/services/)"]
        DEDUP["dedup.ts"]
        REQSVC["request.ts"]
        ALERT["alert.ts & alertLifecycle.ts"]
        TRACK["tracking.ts"]
        RATE["rateLimit.ts"]
        PRIV["privacy.ts & identity.ts"]
        PROF["profile.ts"]
        DELIV["delivery.ts"]
        HOSP["hospitalVerification.ts"]
    end

    subgraph Domain["Pure Domain Core (src/domain/)"]
        COMPAT["compatibility.ts"]
        VIC["vicinity.ts"]
        MATCH["matching.ts"]
        BT["bloodType.ts"]
        TYPES["types.ts & entities.ts"]
    end

    subgraph Storage["Storage Ports & Adapter (src/storage/)"]
        REPOS["Repository Interfaces<br/>(repositories.ts)"]
        SQLITE["SQLite Adapter<br/>(better-sqlite3, sqlite.ts)"]
        SEED["Seed Loader<br/>(seed.ts / seed.json)"]
    end

    TG --> PA
    WA -.-> PA
    PA --> CO
    CO --> REG
    CO --> REQ
    CO --> Services
    Services --> Domain
    CO --> REPOS
    REPOS --> SQLITE
    SEED --> SQLITE
```

## Directory Layout

```text
kuruthi-thozhan-telegram/
├── seed.json                   # Initial hospitals (with coords), chapters, coordinators
├── .env.example                # Required environment variables
└── src/
    ├── main.ts                 # Composition root, long-polling daemon, outbox & maintenance timers
    ├── ports/                  # Canonical hexagonal ports (messaging.ts, storage.ts)
    ├── adapters/               # HTTP client, Telegram & WhatsApp adapters (port.ts re-exports)
    ├── domain/                 # Pure ABO/Rh compatibility, Haversine distance, matching, entities
    ├── services/               # Dedup, request validation, alert broadcast/lifecycle, outboxWorker,
    │                           # privacy, identity, profile/cooldowns, rate limits, tracking, delivery
    ├── orchestrator/           # helpers, presenters, registration, requestFlow, central orchestrator
    └── storage/                # SQLite adapter, sqlite/{schema,mappers}.ts (v3 migrations), seed loader
```

## SQLite Persistence Schema

The SQLite adapter (`src/storage/sqlite.ts`) uses WAL mode and foreign keys. Schema is structured for zero-rewrite migration to WhatsApp and PostgreSQL:

| Table | Purpose |
| :--- | :--- |
| `donors` | Unified donor profile: salted `phone_hash` (unique), `blood_type`, AES-256-GCM encrypted location (`location_ciphertext`, `location_key_ref`), `status`, `cooldown_end_date`, `consent`, optional `chapter_id`. |
| `platform_accounts` | Links `(platform, platform_id)` → `donor_id` (`ON DELETE CASCADE`). Multiple platforms (Telegram + WhatsApp) unify under one donor profile. |
| `hospitals` | Verified hospital registry including coordinates (`lat`, `lng`, `location_name`) used for the `/request` dropdown and spam-cluster exemption. |
| `chapters` | Optional institutional units (e.g., college NSS/NCC) for deep-link onboarding and coordinator `/stats` scoping. |
| `coordinators` | Active verified coordinators by `(platform, platform_id)` who can raise requests directly and approve/reject public requests. |
| `blood_requests` | Requests including hospital location, mandatory requester GPS pin, `requester_contact`, internal `patient_ref`, optional `slip_photo_file_id`, `flagged_reason`, `tier_stage`, and `last_dispatched_at`. |
| `alerts` | Per-`(request_id, donor_id)` alert lifecycle (`SENT`, `ACCEPTED`, `DECLINED`, `EXPIRED`, `SUPERSEDED`), `eta_minutes`, and `donation_confirmed_at`. |
| `interactions` | Audit log for the 90-day retention purge (`ALERT_SENT`, `ACCEPTED`, `DECLINED`, `EXPIRED`). |
| `legitimacy_reports` | Distinct-donor reports driving 30-day review flags (3 reports) and 7-day auto-suspension (5 distinct donors), with partial unique dedup index. |
| `bot_state` | Durable runtime state (e.g., `telegram:last_update_id` polling offset). |
| `sessions` | Durable multi-step conversation FSM sessions (survive restarts; evicted by TTL and `MAX_SESSIONS`). |
| `request_escalations` | Sent 1h/2h escalation and `STANDBY` follow-up markers per request (prevents duplicate notices after restart). |
| `outbox` | Persistent delivery queue drained asynchronously by `OutboxWorker` (exponential backoff, HTTP 429 `retry_after`, permanent error termination). |

## Privacy and Security Design

- **No plaintext donor phone numbers at rest:** Phones shared during registration are verified (`contact.user_id === from.id`), normalized, and immediately hashed with HMAC-SHA256 using `PHONE_HASH_SALT`.
- **Location encryption at rest:** Donor GPS coordinates are encrypted with AES-256-GCM (`LOCATION_ENC_KEY`) and decrypted only transiently inside `dispatchWave()` for Haversine matching.
- **No GPS coordinates leaked:** Requesters never see donor coordinates. Before acceptance, requesters see only anonymized match counts.
- **Per-emergency donor contact consent:** After accepting and providing ETA, donors explicitly choose to share their phone number transiently (never saved in DB) or keep it private.
- **Internal patient reference:** `patient_ref` (name/ward) is used solely for duplicate detection and coordinator review — never included in donor alerts.
- **Data deletion and retention:** `/delete` permanently deletes the donor profile, platform links, alerts, and interactions while anonymizing `legitimacy_reports.donor_id` to preserve anti-abuse trails. The maintenance tick purges interaction records older than 90 days and nulls out sensitive requester/patient fields on terminal requests older than 24 hours.
