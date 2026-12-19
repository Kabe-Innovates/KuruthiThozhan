# Release Notes and Roadmap

## v1.0.0 — Telegram MVP (Released 2026-12-19)

Complete end-to-end conversational blood dispatch system tested live across multiple Telegram accounts.

### Included in v1.0.0
- Pure domain engine: ABO/Rh compatibility matrix, Haversine distance, radius expansion (`10 km` → `50 km`), matching, and 56-day cooldown math.
- Hexagonal `PlatformAdapter` port with `TelegramAdapter` (long-polling, inline keyboards, `request_contact` / `request_location` reply keyboards, `sendPhoto` forwarding, URL buttons) and baseline `WhatsAppAdapter`.
- SQLite persistence (`better-sqlite3`) behind swappable repository interfaces with cross-platform `platform_accounts → donors` schema and `seed.json` loader.
- GPS-only location policy across `/start`, `/profile`, and `/request` to eliminate geocoding mismatches.
- Trust and anti-spam layer: verified coordinators dispatch directly; public requests require coordinator approval with optional slip photo and dialable callback contact; 24h patient soft-dedup; 200 m non-hospital location spam clustering; 3 alerts/donor/24h cap with transparent skip reporting; self-alert exclusion; legitimacy reports.
- Bounded cooldown-only availability (`1–90 days`, max 3 months; no permanent `unavailable` toggle) with automatic expiry notifications.
- Per-emergency donor contact-share consent after ETA (never stored at rest) and explicit `Confirm Donation` / `Not donated` flow before starting the 56-day cooldown.
- Automated maintenance tick: 15-minute idle session cleanup, 15-minute alert expiry, compatible-tier and radius expansion, cooldown expiry, 1h/2h escalation, and 90-day interaction purge.
- Verification: **32 test files (295 tests)** passing including unit, fast-check property-based, and end-to-end orchestrator tests.

## Completed Hardening Phases

### Phase A — Security, Privacy, Crash & Reliability Hardening
- **Auth & abuse protection:** Derived donor identity strictly from platform account lookup (blocking IDOR payload spoofing), guarded sensitive commands and inline actions against group chats, blocked forwarded contacts (`contactSelfVerified === false`), deduplicated legitimacy reports, enforced per-requester pending caps (`MAX_PENDING_PER_REQUESTER = 3`), and gated `/stats` to coordinators.
- **Privacy & crypto hygiene:** Fail-closed startup validation for `LOCATION_ENC_KEY` and `PHONE_HASH_SALT`, IV/auth-tag length validation with optional AAD in AES-256-GCM location encryption, Indian phone normalization, bot-token redaction across HTTP/adapter errors, anonymization of `legitimacy_reports` on donor deletion, and 24h sensitive-field purge for terminal requests.
- **Crash & flow reliability:** Persisted `telegram:last_update_id` in `bot_state`, per-update error isolation with `answerCallbackQuery` in `finally`, non-overlapping maintenance ticks with clean shutdown, double-tap/stale-callback guards (`SENT` / terminal checks), transactional multi-write transitions, immediate Maps directions on accept, working `donate_skip` reopen & re-dispatch, idempotent `donate_confirm`, and safe `/delete` reopening of active commitments.
- **Network & validation hardening:** Request timeouts, response size limits, permanent vs 429 `Retry-After` handling, Telegram caption truncation with text fallback, geographic bounds checks, strict int/ISO-date parsing, and `engines.node >= 22`.

### Phase B — Hexagonal Ports, Modular SQLite v2 & Durable Outbox
- **Ports & boundaries:** Canonical messaging and storage ports under `src/ports/`.
- **Modular SQLite schema v2:** Split schema migrations (`src/storage/sqlite/schema.ts`, `PRAGMA user_version = 2`) and row mappers (`src/storage/sqlite/mappers.ts`) with indexes, `busy_timeout`, `runInTransaction`, and safe additive upgrades from v0/v1.
- **Durable state & async delivery:** Added SQLite-backed `sessions`, `request_escalations`, and `outbox` tables plus background `OutboxWorker` with non-overlapping timeout polling, exponential backoff, `Retry-After` support, token redaction, and graceful drain on shutdown.
- **Query optimization:** Added SQL pre-filtering (`donors.listEligibleByBloodTypes`) and batched rate-limit counts (`alerts.countSinceByDonors`).

### Phase C — WhatsApp Readiness, Test Coverage & CI
- **WhatsApp Cloud API readiness:** HMAC-SHA256 webhook signature verification, batched webhook/status/contacts parsing, `location_request_message`, interactive list payloads (4–10 actions), image captions with length truncation, and 429/permanent HTTP error classification.
- **Test coverage:** Added focused unit tests for `dedup`, `request`, `requestFlow`, `seed`, `sqlite`, `outboxWorker`, and expanded `whatsapp` adapter coverage.
- **Production build & CI:** Added `kuruthi-thozhan-telegram/tsconfig.build.json` to exclude `*.test.ts` and `vitest.config.ts` from `dist/`, added root `format` / `format:check` workspace scripts, and added GitHub Actions CI (`.github/workflows/ci.yml`) running `typecheck`, `build`, and `test` on Node 22.

## Open Design Items (v1.1)

1. **`STANDBY` vs immediate `FULFILLED` auto-lock on screening deferral:** Donors who accept can still be deferred during hospital screening (low Hb, recent illness, cross-match). Decide whether `accepted >= unitsNeeded` transitions to `STANDBY` (pausing new alerts while automatically reopening on deferral/cancellation) and locks permanently only on `/close` or confirmed donations reaching `unitsNeeded`.
2. **Finalized `Confirm Donation` UX:** Decide between hospital/coordinator confirmation vs dual donor+requester confirmation before v1.1 rollout.
3. **`hospitalVerification.ts` wiring decision:** Decide whether to wire the standalone `hospitalVerification.ts` service into the live hospital onboarding/verification flow or archive it.
4. **Configurable rate-limit env var:** Expose `MAX_ALERTS_PER_24H` (default `3`) if needed during QA testing.

## Phase 2 — WhatsApp Rollout (Campus & College Hospital First)

1. Extend `WhatsAppAdapter` with `interactive.type = "location_request_message"` for 1-tap GPS pin sharing and interactive list messages for >3 buttons.
2. Map outbound alerts onto Meta pre-approved message templates.
3. Derive hashed phone identity automatically from WhatsApp's `wa_id` so existing Telegram-registered donors unify seamlessly.
4. Expose an HTTP webhook endpoint invoking the existing `ConversationOrchestrator.handle(inbound)`.
5. Optionally swap the SQLite repository adapter for PostgreSQL behind `src/storage/repositories.ts` when scaling beyond campus/college hospital to external hospitals.
