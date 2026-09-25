# 02. System Architecture

## Architectural Pattern: Hexagonal (Ports and Adapters)

KuruthiThozhan is engineered using Hexagonal Architecture (Ports and Adapters) combined with Domain-Driven Design (DDD).

### Architecture Rationale
In conventional architectures, database logic or transport frameworks (such as Telegram or Express) leak into core application rules. In KuruthiThozhan, **the core domain logic is written in pure TypeScript with zero external framework dependencies**.

This ensures:
1. Matching rules, blood compatibility matrices, and cooldown schedules are completely independent of whether a message arrives via Telegram, WhatsApp, or an automated test suite.
2. Transport adapters can be added or swapped (e.g., transitioning from Telegram to WhatsApp Cloud API) without modifying business logic.
3. Invariant business logic can be tested deterministically with complete isolation from network I/O.

```mermaid
flowchart TD
    subgraph Inbound["Inbound Transports"]
        Telegram["Telegram Platform Adapter"]
        WhatsApp["WhatsApp Cloud API Adapter"]
        TestRunner["Automated Test Runner"]
    end

    subgraph Ports["Ports (Contracts)"]
        PlatformPort["PlatformAdapter Interface"]
    end

    subgraph Orchestration["Application and Orchestration Layer"]
        Orchestrator["Conversation State Machines"]
        AlertLifecycle["Alert Lifecycle Service"]
        RateLimiter["Rate Limiting Service"]
        PrivacyService["Privacy and Encryption Service"]
    end

    subgraph Domain["Pure Domain Core"]
        Matrix["ABO/Rh Compatibility Matrix"]
        Vicinity["Haversine Geolocation Math"]
        Matching["Proximity and Chapter Matcher"]
        Cooldown["Cooldown Arithmetic Engine"]
        Entities["Domain Value Types and Entities"]
    end

    Telegram --> PlatformPort
    WhatsApp -.-> PlatformPort
    TestRunner --> Domain
    PlatformPort --> Orchestrator
    Orchestrator --> Orchestration
    Orchestration --> Domain
```

---

## Domain Modeling: Chapter and Cohort Model

To support institutional distribution (Colleges, Rotary/Lions Clubs, and Independent Volunteers), the domain core models donors with cohort affiliations and presence tracking:

### 1. Affiliation Types (`AffiliationType`)
- `INSTITUTIONAL_COLLEGE`: Student bodies affiliated with college units (NSS, NCC, Youth Red Cross, Rotaract).
- `SERVICE_CLUB`: Members of civic service organizations (Rotary, Lions Club).
- `INDEPENDENT_VOLUNTEER`: General public donors registered independently.

### 2. Presence Status (`PresenceStatus`)
- `ON_CAMPUS`: Donor is actively residing in or near the registered campus/chapter area and eligible for proximity dispatch.
- `AWAY_OR_LEAVE`: Donor is temporarily relocated (e.g., semester vacations, travel). Prevents dispatching alerts to students who are currently away from campus.

### 3. Chapter Profile (`ChapterProfile`)
Tracks institutional chapter attributes:
- `chapterId`: Unique identifier used in deep-links (e.g., `nss_loyola`, `rotary_central`).
- `name`: Display name of the institutional body.
- `baseCoordinates`: Center coordinates of the campus or club headquarters.
- `verifiedUnitsFacilitated`: Aggregate count of emergency units fulfilled by chapter members.

---

## Directory and Component Breakdown

```text
kuruthi-thozhan-telegram/src/
├── domain/                  # Pure Functional Domain Logic
│   ├── types.ts             # Value types (BloodType, Urgency, AvailabilityStatus, AffiliationType)
│   ├── entities.ts          # Entity models (DonorProfile, ChapterProfile, BloodRequest, Alert)
│   ├── bloodType.ts         # Case-insensitive blood type parsing and canonicalization
│   ├── compatibility.ts     # ABO/Rh compatibility lookup matrix
│   ├── vicinity.ts          # Spherical distance calculation (Haversine formula)
│   └── matching.ts          # Proximity tier ranking filtered by PresenceStatus
│
├── services/                # Application Services
│   ├── identity.ts          # Platform ID hashing and donor anonymization
│   ├── privacy.ts           # AES-256-GCM location encryption at rest
│   ├── rateLimit.ts         # Anti-abuse and flood protection
│   ├── alertLifecycle.ts    # Alert transition states (PENDING, ACCEPTED, DECLINED, EXPIRED)
│   ├── delivery.ts          # Queue delivery and retry mechanisms
│   └── tracking.ts          # ETA and fulfillment tracking
│
├── orchestrator/            # Conversational State Machines
│   └── registration.ts      # Multi-step state machine (Standard and Deep-Link Chapter Onboarding)
│
└── adapters/                # Infrastructure Adapters
    ├── port.ts              # PlatformAdapter interface definitions
    └── telegram.ts          # Telegram Bot API implementation (keyboards, location handling)
```

---

## Domain Mathematics

### 1. ABO-Rh Compatibility Matrix
The domain implements biological red blood cell compatibility:
- $O^-$ can donate to all blood types (Universal Donor).
- $AB^+$ can receive from all blood types (Universal Recipient).
- $Rh^-$ can donate to both $Rh^+$ and $Rh^-$, while $Rh^+$ can only donate to $Rh^+$.

### 2. Haversine Distance Calculation
Distance between a donor's stored location $(\phi_1, \lambda_1)$ and the hospital $(\phi_2, \lambda_2)$ is determined using the spherical Haversine formula:

$$d = 2R \cdot \arcsin\left(\sqrt{\sin^2\left(\frac{\Delta \phi}{2}\right) + \cos(\phi_1)\cos(\phi_2)\sin^2\left(\frac{\Delta \lambda}{2}\right)}\right)$$

Where $R = 6,371\text{ km}$ (Earth's mean radius).

### 3. Cooldown Scheduling
- Mandatory minimum whole-blood donation interval is enforced (56 to 90 days).
- Ineligible donors are automatically excluded from the active matching pool until the cooldown window expires.
