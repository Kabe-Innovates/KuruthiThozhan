# 02. System Architecture

## 🏛 Architectural Pattern: Hexagonal (Ports and Adapters)

KuruthiThozhan is built using **Hexagonal Architecture** (also known as Ports and Adapters) coupled with **Domain-Driven Design (DDD)**. 

### Why Hexagonal Architecture?
In traditional architectures, database logic or API frameworks (like Telegram or Express) leak into business logic. In KuruthiThozhan, **the core domain logic is 100% pure TypeScript with zero external framework dependencies**.

This means:
1. The matching algorithms, blood compatibility, and cooldown math do not know or care whether a message came from Telegram, WhatsApp, Discord, or an automated test runner.
2. The entire platform adapter can be swapped (e.g. from Telegram to WhatsApp Cloud API) without altering a single line of domain business logic.
3. Every business invariant can be tested deterministically with mathematical rigor.

```mermaid
flowchart TD
    subgraph Inbound["Inbound Drivers"]
        TG["Telegram Platform Adapter<br/>(Proto & College Demo)"]
        WA["WhatsApp Cloud API Adapter<br/>(Planned Production)"]
        TestRunner["Fast-Check / Vitest Runner"]
    end

    subgraph Ports["Ports (Contracts)"]
        PA["PlatformAdapter Port"]
    end

    subgraph Application["Application & Orchestration Layer"]
        Orch["Conversation State Machine<br/>(Registration & Request Flows)"]
        AlertLife["Alert Lifecycle Manager"]
        RateLimiter["Rate Limiting & Anti-Spam Service"]
        PrivacySvc["Privacy & Tokenization Service"]
    end

    subgraph Domain["Pure Domain Core (No Side Effects)"]
        BloodMatrix["ABO/Rh Compatibility Matrix"]
        Vicinity["Haversine Geolocation Math"]
        Matching["Proximity & Tier Matching Engine"]
        Cooldown["Cooldown & Date Arithmetic"]
        Entities["Domain Value Types & Entities"]
    end

    TG --> PA
    WA -.-> PA
    TestRunner --> Domain
    PA --> Orch
    Orch --> Application
    Application --> Domain
```

---

## 📦 Directory & Component Breakdown

```text
kuruthi-thozhan-telegram/src/
├── domain/                  # 100% Pure Functional Domain Logic
│   ├── types.ts             # Value types (BloodType, Urgency, AvailabilityStatus, MatchTier)
│   ├── entities.ts          # Core entity interfaces (DonorProfile, BloodRequest, Alert)
│   ├── bloodType.ts         # Case-insensitive blood type parsing and canonicalization
│   ├── compatibility.ts     # ABO/Rh compatibility lookup matrix
│   ├── vicinity.ts          # Great-circle distance calculations (Haversine formula)
│   └── matching.ts          # Proximity tier ranking (Immediate 5km, Expanded 15km, Extended 30km)
│
├── services/                # Impure Application Services
│   ├── identity.ts          # Platform ID hashing & donor anonymization
│   ├── privacy.ts           # AES-256-GCM location encryption at rest
│   ├── rateLimit.ts         # Request rate-limiting to prevent flood attacks
│   ├── alertLifecycle.ts    # Alert transition states (PENDING, ACCEPTED, DECLINED, EXPIRED)
│   ├── delivery.ts          # Delivery queue & retry logic
│   └── tracking.ts          # ETA and fulfillment tracker
│
├── orchestrator/            # Conversational State Machines
│   └── registration.ts      # Multi-step state machine for conversational onboarding
│
└── adapters/                # Infrastructure / Wire Adapters
    ├── port.ts              # PlatformAdapter interface definitions
    └── telegram.ts          # Telegram Bot API wire format, inline keyboards, location updates
```

---

## 🧮 Pure Domain Mathematics

### 1. ABO-Rh Compatibility Matrix
The domain implements the biological rules of blood transfusion compatibility:
- **Red Blood Cell Compatibility:**
  - $O^-$ can donate to all types (Universal Donor).
  - $AB^+$ can receive from all types (Universal Recipient).
  - $Rh^-$ can donate to $Rh^+$ and $Rh^-$, but $Rh^+$ can only donate to $Rh^+$.

### 2. Haversine Distance (Vicinity Math)
To calculate physical distance between a donor's shared coordinates $(\phi_1, \lambda_1)$ and the hospital $(\phi_2, \lambda_2)$ without expensive external API calls, the domain uses the spherical **Haversine formula**:

$$d = 2R \cdot \arcsin\left(\sqrt{\sin^2\left(\frac{\Delta \phi}{2}\right) + \cos(\phi_1)\cos(\phi_2)\sin^2\left(\frac{\Delta \lambda}{2}\right)}\right)$$

Where $R = 6,371\text{ km}$ (Earth's mean radius).

### 3. Cooldown & Eligibility Date Arithmetic
- Standard whole-blood cooldown is **56 to 90 days**.
- The domain calculates exact eligibility timestamps and automatically locks ineligible donors out of matching pools until their cooldown period has elapsed.

---

## 🧪 Testing Methodology: Property-Based Testing (PBT)

Standard unit tests only test a few hand-picked examples that the developer remembered. For a life-critical emergency system, this is insufficient.

KuruthiThozhan uses **Property-Based Testing (PBT)** powered by [`fast-check`](https://github.com/dubzzz/fast-check) and [`vitest`](https://vitest.dev/):
- Instead of checking: `"Does A+ match A+?"`
- PBT generates **hundreds of random inputs** to verify mathematical properties:
  - *Symmetry & Invariants:* Universal donors ($O^-$) must match 100% of generated recipients.
  - *Vicinity Invariant:* Distance $d(A, B)$ must strictly equal $d(B, A)$ and $d(A, A) = 0$.
  - *Privacy Invariant:* Encrypted location ciphertext must never leak coordinate strings or JSON keys.
- **Current test status:** 282 tests passing across 30 test suites.
