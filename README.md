# KuruthiThozhan

[![Release](https://img.shields.io/badge/release-v1.0.0--mvp-b91c1c)](https://github.com/Kabe-Innovates/KuruthiThozhan/releases/tag/v1.0.0)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.4-3178c6)](https://www.typescriptlang.org/)
[![Node](https://img.shields.io/badge/Node-%3E%3D22-339933)](https://nodejs.org/)
[![Tests](https://img.shields.io/badge/tests-295%20passing-16a34a)](#testing)
[![License: MIT](https://img.shields.io/badge/License-MIT-slate)](LICENSE)

**Conversational Emergency Blood Donation Dispatch System.**

KuruthiThozhan coordinates emergency blood requests with nearby, compatible, available donors directly inside messaging apps—eliminating standalone app installs, public group spam, and stale forward chains.

> **Current Status:** `v1.0.0` Telegram MVP is live-tested and complete. Core logic, storage repositories, and state machines sit behind a hexagonal `PlatformAdapter` port so the **Phase 2 WhatsApp rollout** plugs in without rewriting the domain core.

---

## Why KuruthiThozhan

- **Zero App Friction:** Donors and requesters interact entirely inside Telegram (and WhatsApp in Phase 2).
- **Targeted 1-to-1 Dispatch:** Matches ABO/Rh compatibility and spherical Haversine distance around the selected hospital—no broadcasting to public groups.
- **Spam & Duplicate Resistant:** Verified coordinators dispatch directly. Public requests require coordinator approval with optional requisition slip photos, 24-hour patient soft deduplication, non-hospital location clustering, and a 3 alerts / donor / 24h cap.
- **Privacy by Design:** Donor phone numbers are normalized (E.164/India) and HMAC-SHA256 hashed immediately, GPS coordinates are encrypted at rest (`AES-256-GCM`), patient references never reach donors, and donor contact sharing requires explicit per-emergency consent.
- **Sustainable Donor Pools:** Bounded cooldown-only availability (`1–90 days`, auto-reset with notification) prevents donors from disappearing behind forgotten permanent "unavailable" flags.

---

## Architecture

KuruthiThozhan follows a **Hexagonal (Ports and Adapters)** architecture in strict TypeScript. Pure domain logic has zero framework or network dependencies.

```mermaid
flowchart LR
    subgraph Inbound["Messaging Platforms"]
        TG["TelegramAdapter<br/>(Active — v1.0.0)"]
        WA["WhatsAppAdapter<br/>(Phase 2)"]
    end

    subgraph Port["Port"]
        PA["PlatformAdapter"]
    end

    subgraph Core["Application Core"]
        ORCH["ConversationOrchestrator<br/>(FSM + Maintenance Tick)"]
        SVC["Services<br/>(Dedup, Request, Alert,<br/>Privacy, Profile, RateLimit)"]
        DOM["Pure Domain<br/>(ABO/Rh, Haversine,<br/>Matching, Cooldowns)"]
    end

    subgraph Data["Persistence Port"]
        REPO["Repository Interfaces"]
        SQL["SQLite (better-sqlite3)"]
    end

    TG --> PA
    WA -.-> PA
    PA --> ORCH
    ORCH --> SVC
    SVC --> DOM
    ORCH --> REPO
    REPO --> SQL
```

| Layer | Path | Responsibility |
| :--- | :--- | :--- |
| **Domain** | `src/domain/` | ABO/Rh compatibility matrix, Haversine vicinity math, tiered matching, entity types |
| **Services** | `src/services/` | Deduplication, request validation, alert broadcast/lifecycle, encryption, identity hashing, cooldowns, rate limits, tracking, retry/failover |
| **Orchestrator** | `src/orchestrator/` | Donor onboarding FSM, guided request flow, coordinator approval, central router, 15-minute idle timeout, maintenance tick |
| **Storage** | `src/storage/` | Swappable repository interfaces, SQLite adapter (`platform_accounts → donors` schema), `seed.json` loader |
| **Adapters** | `src/adapters/` | `PlatformAdapter` contract, Happy Eyeballs HTTPS client, `TelegramAdapter`, `WhatsAppAdapter` |
| **Runtime** | `src/main.ts` | Composition root, long-polling daemon, graceful shutdown |

---

## Core Workflows

### Donor Onboarding (`/start [chapter]`)
1. **1-tap Contact Share** — Phone number is hashed immediately for cross-platform account unification.
2. **Blood Type** — Validated against the 8 standard ABO/Rh types (max 3 attempts).
3. **GPS Location** — Mandatory shared GPS pin (text input rejected to avoid geocoding mismatches).
4. **Consent** — Explicit Yes/No confirmation before profile activation.

### Emergency Request (`/request`)
1. Select **Hospital** from seeded dropdown (with exact coordinates).
2. Choose **Blood Type**, **Units** (`1–20`), and **Urgency** (`Critical` / `Urgent` / `Routine`).
3. Share **Requester GPS Pin** (mandatory; used for non-hospital spam-cluster checks).
4. Provide internal **Patient / Ward Reference** (dedup only; never shared with donors).
5. Share **Callback Phone Number** (formatted with `+` for 1-tap dialing).
6. Upload optional **Requisition Slip Photo** (public requesters only).

Verified coordinators dispatch immediately (unless flagged as a duplicate). Public and flagged requests route to coordinators with **`📞 Call / WhatsApp`**, **`Approve & Dispatch`**, and **`Reject`**.

### Targeted Dispatch & Fulfillment
- **Tiered Matching:** `EXACT` match within `10 km` first; `COMPATIBLE` tier opens after 15 minutes; radius expands `+5 km` up to `50 km`.
- **Safeguards:** Max **3 alerts / donor / 24h** (skip counts shown in dispatch replies); requesters are excluded from self-alerts.
- **Donor Actions:** `Accept` (ETA + optional phone-share consent), `Decline`, `Report not legitimate`, or `Set cooldown (1–90 days)`.
- **Donation Confirmation & `STANDBY`:** Accepting moves filled requests to `STANDBY` (pauses alerts, does not lock `FULFILLED`). Requesters/coordinators tap `Donor donated` (starts 90-day India NBTC cooldown), `Not donated / Still need` (reopens and re-dispatches), or `Arranged — Close`. Silent `STANDBY` requests ping the requester at `ETA + 30 min` (or `1h` without ETA) and auto-expire after 24h.
- **Maintenance Loop:** Handles 15-minute alert/session expiry, tier/radius expansion, cooldown auto-resets, 1h/2h escalations, and 90-day interaction purge.

---

## Bot Commands

| Command | Access | Description |
| :--- | :--- | :--- |
| `/start [chapter]` | All | Register as a donor (optional chapter deep-link) or update existing account |
| `/request` / `/emergency` | All | Raise a guided emergency blood request |
| `/status` | Donor | Set `available` or start a bounded cooldown (`7`, `30`, `60`, `90 (donated)`, or `1–90` days) |
| `/profile` | Donor | View profile and update blood type, GPS location, or availability |
| `/close` | Requester / Coordinator | Close an active request and notify accepted donors |
| `/stats` | All / Coordinator | Live registry statistics (chapter-scoped for chapter coordinators) |
| `/delete` | Donor | Permanently delete profile, links, and interaction history |
| `/myid` | All | Display numeric platform chat ID for coordinator setup |
| `/cancel` | All | Cancel the current multi-step prompt |
| `/help` | All | Show available commands |

---

## Getting Started

### Prerequisites
- Node.js `>= 22.0.0`
- npm `>= 9.0.0`
- A bot token from `@BotFather`

### Installation & Configuration

```bash
git clone git@github.com:Kabe-Innovates/KuruthiThozhan.git
cd KuruthiThozhan
npm install

cp kuruthi-thozhan-telegram/.env.example kuruthi-thozhan-telegram/.env
```

Generate stable secrets for phone hashing and AES-256-GCM location encryption:

```bash
node -e "const c=require('crypto'); console.log('PHONE_HASH_SALT='+c.randomBytes(16).toString('hex')); console.log('LOCATION_ENC_KEY='+c.randomBytes(32).toString('hex'));"
```

Fill in `kuruthi-thozhan-telegram/.env`:

| Variable | Description |
| :--- | :--- |
| `TELEGRAM_BOT_TOKEN` | BotFather HTTP API token |
| `ADMIN_TELEGRAM_IDS` | Comma-separated **numeric** chat IDs (run `/myid` on the bot) |
| `COORDINATOR_TELEGRAM_IDS` | Optional additional numeric coordinator chat IDs |
| `PHONE_HASH_SALT` | Secret salt for HMAC-SHA256 phone hashing (≥16 chars, required) |
| `LOCATION_ENC_KEY` | 64-hex-char (32-byte) AES-256-GCM encryption key |
| `DB_PATH` | SQLite file path (default `./data/kuruthi-thozhan.db`) |
| `SEED_FILE` | Path to hospital/chapter seed file (default `./seed.json`) |

Update hospital and chapter coordinates in [`kuruthi-thozhan-telegram/seed.json`](./kuruthi-thozhan-telegram/seed.json), then build and run:

```bash
npm run build --workspace=kuruthi-thozhan-telegram
npm run start --workspace=kuruthi-thozhan-telegram
```

---

## Testing

```bash
npm run typecheck --workspace=kuruthi-thozhan-telegram
npm run build --workspace=kuruthi-thozhan-telegram
npm test --workspace=kuruthi-thozhan-telegram
```

All **38 test files (382 tests)** pass, covering unit tests, `fast-check` property-based tests (compatibility, vicinity, cooldowns, encryption, rate limits, alert lifecycle), and end-to-end orchestrator flows.

---

## Repository Structure

```text
KuruthiThozhan/
├── kuruthi-thozhan-telegram/
│   ├── src/
│   │   ├── adapters/           # PlatformAdapter port, HTTP client, Telegram & WhatsApp adapters
│   │   ├── domain/             # Pure domain engine and value/entity types
│   │   ├── orchestrator/       # Registration, request flow, and central orchestrator
│   │   ├── services/           # Application services and anti-abuse rules
│   │   ├── storage/            # Repository interfaces, SQLite adapter, seed loader
│   │   └── main.ts             # Runtime daemon and composition root
│   ├── seed.json               # Initial hospitals, chapters, and coordinators
│   ├── .env.example            # Environment variable template
│   └── package.json
├── docs/                       # Detailed architecture, flows, operations, and roadmap
├── package.json                # Workspace configuration
├── LICENSE                     # MIT License
└── README.md
```

---

## Documentation

- [Documentation Index](./docs/README.md)
- [Architecture and Data Model](./docs/architecture.md)
- [Conversational Flows and Commands](./docs/flows.md)
- [Setup and Operations](./docs/operations.md)
- [Release Notes and Roadmap](./docs/roadmap.md)

---

## Roadmap

- **v1.0.0 (Released):** Telegram MVP with SQLite persistence, GPS-only matching, approval workflow, anti-spam controls, and consent-first contact exchange.
- **v1.1 (Current):** `STANDBY` lifecycle with requester check-ins, 24h auto-expiry, schema v3 (`alerts.donation_confirmed_at`), and 90-day whole-blood cooldown (India NBTC).
- **Phase 2 (WhatsApp):** Webhook integration, native `location_request_message`, approved Meta templates, campus/college hospital rollout first, and optional PostgreSQL adapter behind `src/storage/repositories.ts`.

---

## License

Released under the [MIT License](LICENSE).
