# kuruthi-thozhan-telegram

> **KuruthiThozhan (குருதித்தோழன் — "Blood Companion")**
> Telegram Bot & Core Dispatch Engine for Emergency Blood Donation

This package implements the **Telegram Platform Adapter**, conversation orchestrator, and pure domain matching engine for KuruthiThozhan.

---

## 🚀 Overview

The Telegram bot acts as the primary prototyping and demonstration interface for KuruthiThozhan. It allows:
- **Donors** to register their blood group, share GPS location, and set availability.
- **Hospitals / Requesters** to broadcast emergency blood requests.
- **1-on-1 Targeted Alerts** with native interactive inline buttons (`[✅ Accept]` / `[❌ Decline]`).
- **Cooldown & Eligibility Enforcement** (automatic 56–90 day cooldowns).
- **Privacy Preservation** (donor identity and coordinates remain tokenized and protected).

---

## 🧱 Architecture

This module follows a **Hexagonal (Ports-and-Adapters)** architecture:
- `src/domain/`: Pure functional domain logic (blood compatibility matrix, Haversine vicinity distance calculation, matching algorithm, cooldown date math).
- `src/services/`: Application services (identity, rate limiting, hospital verification, privacy tokenization, alert lifecycle).
- `src/orchestrator/`: Conversation state machine for donor onboarding and alert handling.
- `src/adapters/`: `TelegramAdapter` implementing the `PlatformAdapter` port with native inline keyboards and location handling.

---

## 🧪 Testing

The codebase is heavily verified using **Property-Based Testing (PBT)** with [`fast-check`](https://github.com/dubzzz/fast-check) and [`vitest`](https://vitest.dev/).

```bash
# Run all 282 unit and property-based tests
npm test

# Run tests in watch mode
npm run test:watch

# Typecheck
npm run typecheck

# Lint
npm run lint
```

---

## 📂 Directory Structure

```text
kuruthi-thozhan-telegram/
├── src/
│   ├── adapters/       # Telegram Bot API wire format & keyboard mappings
│   ├── domain/         # Compatibility matrix, vicinity math, entities & types
│   ├── orchestrator/   # Multi-step conversation flows (registration, requests)
│   └── services/       # Verification, alert lifecycle, privacy tokenization
├── package.json
├── tsconfig.json
└── vitest.config.ts
```
