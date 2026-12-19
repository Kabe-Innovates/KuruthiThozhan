# KuruthiThozhan Documentation (v1.0.0 MVP)

This directory contains the current, code-accurate documentation for **KuruthiThozhan v1.0.0 MVP** (Telegram test build, WhatsApp-ready core).

## Index

- [Architecture and Data Model](./architecture.md) — Hexagonal architecture, module layout, SQLite schema, and privacy/security design.
- [Conversational Flows and Commands](./flows.md) — Donor onboarding, emergency dispatch, coordinator approval, cooldowns, and full command reference.
- [Setup and Operations](./operations.md) — Environment variables, `seed.json`, running/testing locally, and Telegram troubleshooting notes.
- [Release Notes and Roadmap](./roadmap.md) — v1.0.0 MVP scope, open design items for v1.1, and the Phase 2 WhatsApp migration plan.

## Rollout Strategy

- **v1.0.0 (Current):** Telegram Bot MVP validated in live multi-phone testing with friends.
- **v2.0 (Next):** Plug in `WhatsAppAdapter` (webhook, `location_request_message`, approved templates) and roll out within campus and college hospital before expanding to external hospitals.
