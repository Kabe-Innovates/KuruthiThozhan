# kuruthi-thozhan-telegram

Core dispatch engine, SQLite storage, conversation orchestrator, and messaging adapters (Telegram active in v1.0.0 MVP; WhatsApp adapter ready for Phase 2).

## Components

- `src/domain/` — Pure ABO/Rh compatibility matrix, Haversine distance, radius expansion, matching, and value/entity types.
- `src/services/` — Deduplication, request validation, alert broadcast/lifecycle, privacy (AES-256-GCM + 90-day purge), identity hashing, profile/cooldowns, rate limits, tracking, delivery retry/failover, and hospital verification.
- `src/orchestrator/` — Platform-agnostic FSMs for donor registration, emergency request creation, and central message routing + maintenance tick.
- `src/storage/` — Swappable repository interfaces, SQLite adapter (`better-sqlite3`), and `seed.json` loader.
- `src/adapters/` — `PlatformAdapter` port, Happy Eyeballs HTTPS client, `TelegramAdapter`, and `WhatsAppAdapter`.
- `src/main.ts` — Composition root and Telegram long-polling daemon.

## Commands

```bash
npm run typecheck --workspace=kuruthi-thozhan-telegram
npm run build --workspace=kuruthi-thozhan-telegram
npm test --workspace=kuruthi-thozhan-telegram
npm run start --workspace=kuruthi-thozhan-telegram
```

See the root [documentation](../docs/README.md) for `.env` setup, flows, and operations.
