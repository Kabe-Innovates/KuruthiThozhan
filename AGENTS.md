# KuruthiThozhan — Agent Guide

Conversational Emergency Blood Donation Dispatch System. TypeScript hexagonal architecture with SQLite persistence (`better-sqlite3`). Live-tested on Telegram; core is built for seamless Phase 2 rollout on WhatsApp (campus and college hospital first, external hospitals later).

## Current Status (as of 2026-12-19)

- **Branch / Release:** `main` (tag `v1.0.0` at `ef61811`; Audit Phases A–C pushed to `origin/main` at `bcb60a2`; `STANDBY` + 90-day cooldown ready to push).
- **Runtime:** Node.js `>= 22.0.0` (required by `better-sqlite3@13.2.0` and `process.loadEnvFile`).
- **Verification:** `typecheck`, `build` (`tsc -p tsconfig.build.json`, `0` `*.test.js` in `dist/`), and **38/38 test files (382 tests)** pass.
- **CI:** `.github/workflows/ci.yml` runs `typecheck`, `build`, and `test` on Node 22.
- **Archived legacy files:** Old pre-v1 docs and `.kiro/` live outside the repo at `/home/kabe/KuruthiThozhan-archive/`.

## Architecture & Directory Layout

```text
kuruthi-thozhan-telegram/
├── seed.json                   # Hospitals (with coords), chapters, coordinators
├── .env.example                # Env template (never commit .env or data/*.db)
├── tsconfig.build.json         # Production build excluding *.test.ts
└── src/
    ├── main.ts                 # Composition root, long-polling loop, OutboxWorker, maintenance tick
    ├── ports/                  # Canonical hexagonal ports (messaging.ts, storage.ts)
    ├── adapters/               # http.ts, telegram.ts, whatsapp.ts (port.ts re-exports ../ports/)
    ├── domain/                 # Pure ABO/Rh compatibility, Haversine vicinity, matching, types/entities
    ├── services/               # dedup, request, alert, alertLifecycle, outboxWorker, delivery,
    │                           # privacy, identity, profile, rateLimit, tracking, hospitalVerification
    ├── orchestrator/           # helpers, presenters, registration, requestFlow, orchestrator
    └── storage/                # sqlite.ts + sqlite/{schema,mappers}.ts (v2 migrations), seed.ts
```

## SQLite Schema (v3, `PRAGMA user_version = 3`)

WAL mode, `foreign_keys = ON`, `busy_timeout = 5000`.
- Baseline (v1): `chapters`, `hospitals`, `coordinators`, `donors`, `platform_accounts`, `blood_requests`, `alerts`, `interactions`, `legitimacy_reports`, `bot_state` (persists `telegram:last_update_id`).
- Phase B (v2): `sessions` (durable FSM state, TTL + `MAX_SESSIONS = 5000`), `request_escalations` (prevents duplicate 1h/2h notices and `STANDBY` follow-ups after restart), `outbox` (persistent delivery queue drained by `OutboxWorker`).
- v1.1 (v3): `alerts.donation_confirmed_at` (durable idempotency + confirmed-unit count for `STANDBY` → `FULFILLED`).

## Locked Product Decisions & Invariants

Do NOT regress these without explicit user approval:
- **GPS-only locations:** `/start`, `/profile`, and `/request` require a shared GPS pin (`lat ∈ [-90, 90]`, `lng ∈ [-180, 180]`). Plain text / geocoding is intentionally rejected.
- **Cooldown-only availability:** Donor UX offers `available` or bounded cooldown (`1–90` days, max 3 months, no reason stored, auto-resets). No permanent `unavailable` toggle in UI.
- **Trust & approval:** Verified coordinators dispatch directly (unless flagged as duplicate). Public requests require coordinator approval with optional slip photo, `📞 Call / WhatsApp` link (`https://wa.me/...`), dialable `+91...` text (Telegram forbids `tel:` inline URLs), 24h patient soft-dedup, and 200 m active non-hospital spam clustering.
- **Donation confirmation & `STANDBY`:** KuruthiThozhan is a real-time information dispatcher/connector (not a medical record system; e-RaktKosh has no open public API). When `accepted >= unitsNeeded`, the request enters `STANDBY` (pauses alerts, does **not** lock `FULFILLED`). Accepting does **not** start the **90-day** (India NBTC) whole-blood cooldown. The requester receives **`Donor donated`** (starts 90-day cooldown; marks `FULFILLED` once confirmed = `unitsNeeded`), **`Not donated / Still need`** (`donate_skip` moves alert to `DECLINED`, reopens `STANDBY → OPEN`, re-dispatches), and **`Arranged — Close`**. Silent `STANDBY` requests ping the requester at `ETA + 30 min` (or 1h if no ETA) and auto-expire after 24h.
- **Dispatch safeguards:** `EXACT` match within `10 km` first; `COMPATIBLE` after 15 min; radius expands `+5 km` up to `50 km`. Max `3` alerts/donor/24h (skip count reported). Requesters are excluded from self-alerts.
- **Contact consent:** Donor phone is never stored in plaintext (only E.164-normalized `HMAC-SHA256` with `PHONE_HASH_SALT`). After ETA, donors explicitly consent to share their phone transiently or keep it private.
- **Security invariants:**
  - Actor identity strictly from `from.id`; sensitive commands/actions require `chatType === 'private'`; `edited_message` ignored.
  - Alert callback authorization derived from `(platform, senderId)` (no trusting `donorId` from `callback_data`).
  - `contact.user_id === from.id` enforced (`contactSelfVerified`) on Telegram and digit match on WhatsApp.
  - Fail closed on missing/invalid `LOCATION_ENC_KEY` (64 hex chars) or `PHONE_HASH_SALT` (≥16 chars, not placeholder).
  - `/delete` requires `delete:confirm` + active session, reopens active commitments, and anonymizes `legitimacy_reports.donor_id = 'deleted'`.
  - Redact `/bot[^/]+/` tokens in all logs and `outbox.last_error`.
  - Use `storage.runInTransaction()` for multi-write transitions and targeted updates (`expireCooldown`, `updateLastDispatchedAt`) after async awaits.

## Commands

```bash
npm run typecheck --workspace=kuruthi-thozhan-telegram
npm run build --workspace=kuruthi-thozhan-telegram
npm test --workspace=kuruthi-thozhan-telegram
npm run format:check
npm run start --workspace=kuruthi-thozhan-telegram
```

## Open Items (Do Next)

- **Push:** Local `STANDBY` + 90-day cooldown commit is ready to push to `origin/main`.
- **Parked:** `src/services/hospitalVerification.ts` (424L) is intentionally kept as-is for Phase 2 external hospital onboarding.
- **Optional:** `MAX_ALERTS_PER_24H` env var for QA testing.
- **Phase 2 (WhatsApp):** Expose HTTP webhook calling `verifyWebhookSignature` + `parseInboundBatch` + `ConversationOrchestrator.handle`; add Meta pre-approved templates; optionally add PostgreSQL adapter behind `src/ports/storage.ts`.
- **Tooling cleanup:** Run Prettier formatting pass and upgrade `vitest` / `eslint` v9+ to clear dev-dependency advisories (0 runtime advisories).

## Repo Hygiene

- Never commit `.env`, `data/`, or `*.db*` (already in `.gitignore`).
- Never read or print real secret values from `.env`.
- Keep changes minimal, strictly typed (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`), and backed by tests.
- Check `docs/` for full references: `docs/architecture.md`, `docs/flows.md`, `docs/operations.md`, `docs/roadmap.md`.
