# KuruthiThozhan (குருதித்தோழன்)

> **Zero-Friction, Emergency-First Conversational Blood Dispatch System**  
> *Connecting verified emergency blood needs to willing nearby donors in real-time — without apps, websites, or spam.*

[![Test Suite](https://img.shields.io/badge/tests-282%20passed-brightgreen.svg)](kuruthi-thozhan-telegram)
[![Architecture](https://img.shields.io/badge/architecture-hexagonal%20%2F%20DDD-blue.svg)](kuruthi-thozhan-telegram)
[![Testing](https://img.shields.io/badge/verification-property--based%20(fast--check)-orange.svg)](kuruthi-thozhan-telegram)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

---

## 📌 The Problem

Every day in hospitals and ICUs, doctors tell panicked families: *"Arrange 2 units of blood immediately."*

Traditional solutions universally fail:
1. **The App Graveyard:** Nobody keeps a dedicated blood app on their phone for an event that happens once a year.
2. **Static Directories:** Web registries rot into phone graveyards where 90% of listed numbers are unreachable, moved, or medically ineligible.
3. **The WhatsApp Forwarding Storm:**
   - **No State Management:** Requests get forwarded hundreds of times and continue circulating as "zombie messages" weeks after the patient is discharged.
   - **Privacy Leaks:** Attendants' and patients' phone numbers are exposed permanently on public groups.
   - **The Bystander Effect:** Blasting 500 people in a group causes everyone to assume someone else will help.

---

## 💡 The KuruthiThozhan Solution

**The Golden Rule:** *If a distressed family member or a willing donor has to download an app, create an account, or navigate a website, the solution has failed.*

KuruthiThozhan lives **100% inside messaging channels** (Telegram for rapid zero-cost prototyping, and WhatsApp for public scale):

- **Zero-Friction Onboarding:** Donors register in 30 seconds via chat with their blood group and general location.
- **1-on-1 Targeted Dispatch:** When an emergency occurs, the engine pings 5–10 eligible donors personally within a specific radius (eliminating the bystander effect).
- **Single-Tap Actionable Alerts:** Donors receive alerts with native interactive buttons (`[✅ Accept]` / `[❌ Decline]`).
- **Instant Auto-Lock:** The moment required units are committed, the request is closed and unfulfilled alerts are cancelled, completely terminating zombie messages.
- **Medical Cooldowns & Eligibility:** Enforces strict 56–90 day donation intervals automatically.
- **Privacy by Design:** Donor coordinates and phone numbers are tokenized and shielded.

---

## 🏛 Architecture

KuruthiThozhan is engineered using **Hexagonal Architecture (Ports and Adapters)** with a strictly pure, side-effect-free domain core:

```mermaid
flowchart TD
    subgraph Inbound["Inbound Platforms"]
        TG["Telegram Bot<br/>(Proto & Demo)"]
        WA["WhatsApp Cloud API<br/>(Future Scale)"]
    end

    subgraph Ports["Ports Layer"]
        PA["PlatformAdapter Port"]
    end

    subgraph Core["Pure Domain Core"]
        Matrix["ABO/Rh Compatibility Matrix"]
        Vicinity["Haversine Vicinity Math"]
        Matching["Proximity & Tier Matching"]
        Cooldown["Cooldown & Date Arithmetic"]
        Privacy["Location & Identity Tokenizer"]
    end

    subgraph Orchestrator["Application & Orchestrator"]
        Reg["Registration State Machine"]
        Alert["Alert Lifecycle & Rate Limiter"]
    end

    TG --> PA
    WA -.-> PA
    PA --> Orchestrator
    Orchestrator --> Core
```

---

## 📂 Repository Structure

This repository is organized as a modular project / monorepo:

```text
KuruthiThozhan/
├── kuruthi-thozhan-telegram/   # Telegram bot implementation & domain engine
│   ├── src/
│   │   ├── domain/             # Pure domain logic (compatibility, vicinity, types)
│   │   ├── services/           # Privacy, rate limiting, verification, tracking
│   │   ├── orchestrator/       # Conversation state machines
│   │   └── adapters/           # Telegram wire-format & inline keyboard adapter
│   ├── package.json            # Package dependencies & test runner
│   ├── tsconfig.json           # Strict TypeScript configuration
│   └── README.md               # Package documentation
├── .kiro/                      # System specifications, requirements & design specs
│   └── specs/kuruthi-thozhan/  # Detailed design.md, requirements.md, tasks.md
├── package.json                # Root monorepo workspace configuration
├── .gitignore
├── LICENSE
└── README.md                   # Project overview & roadmap
```

---

## 🧪 Testing & Verification

The core engine is validated with **Property-Based Testing (PBT)** using `fast-check` and `vitest`. Instead of a few hand-picked examples, thousands of randomized inputs verify invariant mathematical and business properties:

- **282 tests passing** across 30 test suites.
- 100% verification of ABO/Rh compatibility, Haversine spherical math, and privacy encryption round-trips.

```bash
# Run all tests across the monorepo
npm test

# Run tests in watch mode
npm run test:watch

# Run TypeScript typechecking
npm run typecheck

# Run linter
npm run lint
```

---

## 🚀 Getting Started

### Prerequisites
- Node.js >= 18.0.0
- npm >= 9.0.0

### Setup
```bash
# 1. Clone the repository
git clone git@github.com:Kabe-Innovates/KuruthiThozhan.git
cd KuruthiThozhan

# 2. Install dependencies (workspace root)
npm install

# 3. Run test suite
npm test
```

---

## 🗺 Roadmap

- [x] **Phase 1: Pure Domain Engine & Property Tests** (Compatibility, vicinity, cooldowns, privacy)
- [x] **Phase 2: Telegram Bot Adapter & Orchestrator** (Interactive inline keyboards, GPS location support)
- [ ] **Phase 3: Live Bot Integration** (Telegram BotFather token configuration & polling daemon)
- [ ] **Phase 4: Slip Photo Verification** (OCR / Lightweight vision validation for hospital requisition slips)
- [ ] **Phase 5: WhatsApp Cloud API Adapter** (Pre-approved Meta Business templates)

---

## 📄 License

This project is licensed under the [MIT License](LICENSE).
