# KuruthiThozhan

Conversational Emergency Blood Donation Dispatch System (**v1.0.0 MVP**).

## Overview

KuruthiThozhan coordinates emergency blood requirements with nearby compatible donors directly inside messaging apps—no separate app download required. The domain core, services, and conversation state machines sit behind a hexagonal `PlatformAdapter` port so the **v1.0.0 Telegram MVP** transitions cleanly to **WhatsApp** (campus and college hospital rollout first, external hospitals later).

## v1.0.0 Capabilities

- **Cross-Platform Unified Identity:** 1-tap contact share hashed with salt (`PHONE_HASH_SALT`) links multiple messaging accounts under one donor profile.
- **GPS-Only Matching:** Shared GPS pins required for donors and requesters; hospital coordinates come from `seed.json`. Locations are encrypted at rest with AES-256-GCM.
- **Trust & Anti-Spam:** Verified coordinators dispatch directly; public requests route to coordinators with optional slip photo, `📞 Call / WhatsApp` action, 24h patient soft-dedup, and 200 m non-hospital location spam clustering.
- **Tiered Dispatch:** `EXACT` blood type first (`10 km`), `COMPATIBLE` tier after 15 minutes, expanding `+5 km` up to `50 km`. Enforces a 3 alerts/donor/24h cap (with skip counts shown) and excludes requesters from self-alerts.
- **Consent-First Contact Exchange:** Accepting donors provide ETA and choose whether to share their phone number transiently (never stored). Requesters receive a dialable callback confirmation and confirm actual donation before the 56-day cooldown starts.
- **Bounded Cooldowns:** Cooldown-only availability (`1–90 days`, max 3 months) with automatic reset and notification—no permanent `unavailable` state.
- **SQLite Persistence:** `better-sqlite3` behind swappable repository interfaces, plus automated maintenance ticks (expiry, tier/radius expansion, cooldowns, 90-day interaction purge).

## Quick Start

```bash
npm install
cp kuruthi-thozhan-telegram/.env.example kuruthi-thozhan-telegram/.env
# Set TELEGRAM_BOT_TOKEN, numeric ADMIN_TELEGRAM_IDS, PHONE_HASH_SALT, LOCATION_ENC_KEY

npm run build --workspace=kuruthi-thozhan-telegram
npm test --workspace=kuruthi-thozhan-telegram
npm run start --workspace=kuruthi-thozhan-telegram
```

## Documentation

- [Documentation Index](./docs/README.md)
- [Architecture and Data Model](./docs/architecture.md)
- [Conversational Flows and Commands](./docs/flows.md)
- [Setup and Operations](./docs/operations.md)
- [Release Notes and Roadmap](./docs/roadmap.md)

## Repository Structure

```text
KuruthiThozhan/
├── kuruthi-thozhan-telegram/   # Core engine, SQLite storage, orchestrator, Telegram & WhatsApp adapters
├── docs/                       # v1.0.0 MVP documentation
├── package.json                # Workspace configuration
├── LICENSE                     # MIT License
└── README.md
```

## License

Distributed under the [MIT License](LICENSE).
