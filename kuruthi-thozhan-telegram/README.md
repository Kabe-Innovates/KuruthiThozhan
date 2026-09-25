# kuruthi-thozhan-telegram

Telegram platform adapter and dispatch engine for KuruthiThozhan.

## Overview

This package contains the Telegram Bot platform adapter, conversation orchestrator, and pure domain matching engine for KuruthiThozhan.

## Components

- `src/domain/`: Blood compatibility rules, Haversine spherical distance calculations, matching algorithms, and cooldown date logic.
- `src/services/`: Application services for privacy tokenization, rate limiting, and alert lifecycle management.
- `src/orchestrator/`: Multi-step conversation state machine for donor onboarding and alert response handling.
- `src/adapters/`: Telegram Bot API integration handling native inline keyboards and GPS location updates.

## Directory Structure

```text
kuruthi-thozhan-telegram/
├── src/
│   ├── adapters/       # Platform adapter implementation
│   ├── domain/         # Pure domain models and algorithms
│   ├── orchestrator/   # Conversation state machines
│   └── services/       # Application services
├── package.json
├── tsconfig.json
└── vitest.config.ts
```
