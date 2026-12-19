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

## Open Design Items (v1.1)

1. **`STANDBY` vs immediate `FULFILLED` auto-lock:** Donors who accept can still be deferred during hospital screening (low Hb, recent illness, cross-match). Candidate improvement: transition `accepted >= unitsNeeded` to `STANDBY` (pausing new alerts rather than permanently locking), automatically reopening to `OPEN` if the donor is marked `Not donated` or cancels, and locking permanently only on `/close` or confirmed donations reaching `unitsNeeded`.
2. **Donation confirmation UX:** Finalize the exact confirmation flow (hospital/coordinator vs dual donor+requester confirmation) before v1.1 rollout.
3. **Configurable rate-limit env var:** Expose `MAX_ALERTS_PER_24H` (default `3`) if needed during QA testing.

## Phase 2 — WhatsApp Rollout (Campus & College Hospital First)

1. Extend `WhatsAppAdapter` with `interactive.type = "location_request_message"` for 1-tap GPS pin sharing and interactive list messages for >3 buttons.
2. Map outbound alerts onto Meta pre-approved message templates.
3. Derive hashed phone identity automatically from WhatsApp's `wa_id` so existing Telegram-registered donors unify seamlessly.
4. Expose an HTTP webhook endpoint invoking the existing `ConversationOrchestrator.handle(inbound)`.
5. Optionally swap the SQLite repository adapter for PostgreSQL behind `src/storage/repositories.ts` when scaling beyond campus/college hospital to external hospitals.
