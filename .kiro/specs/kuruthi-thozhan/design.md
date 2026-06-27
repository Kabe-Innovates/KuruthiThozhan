# Design Document

## Overview

KuruthiThozhan (குருதித்தோழன் — "Blood Companion") is a messaging-based blood donation alert system that connects verified hospitals with nearby, willing donors during emergencies. It operates as a bot across Telegram, WhatsApp, and Discord, optimizing for three competing concerns:

- **Speed** — compatible donors must receive an alert within 30 seconds of a verified request (Req 4.5), with cross-platform fan-out within a 5-second window (Req 7.3).
- **Privacy** — donor location is encrypted at rest, minimally collected, anonymized during matching, and purged on schedule (Req 6).
- **Verification** — only hospitals that pass verification may broadcast, and abuse is actively suppressed (Req 3, Req 9).

### Design Goals and Driving Constraints

| Concern | Constraint | Source |
|---|---|---|
| Alert latency | Alert delivered ≤ 30s from submission | Req 4.5 |
| Cross-platform fan-out skew | All matched donors alerted within 5s of each other | Req 7.3 |
| Status freshness | Accept reflected ≤ 5s; decline/expiry ≤ 30s | Req 8.2, 8.3 |
| Privacy minimization | Store only blood type, platform id, coarse location | Req 6.7 |
| Anonymity before accept | Hospital sees only anonymized match count | Req 6.2, 6.3 |
| Identity unification | One donor across platforms via phone number | Req 7.2, 7.4 |

### Key Design Decisions

1. **Hexagonal (ports-and-adapters) architecture.** Platform-specific messaging logic is isolated behind a `PlatformAdapter` port so the matching, registration, and alerting core never depends on Telegram/WhatsApp/Discord SDKs. This directly satisfies the "identical across platforms" requirement (Req 7.1) and keeps the testable core pure.
2. **Pure functional core for matching and compatibility.** Blood-type compatibility, vicinity filtering, radius expansion, cooldown computation, and rate-limit evaluation are implemented as deterministic pure functions. This is the highest-value surface for property-based testing and isolates correctness-critical logic from I/O.
3. **Event-driven broadcast pipeline.** Request submission emits a `BloodRequestCreated` event consumed by the Matching Engine, which emits `DonorMatched` events consumed by the Alert Service. Decoupling fan-out from matching lets the system hit the 30s SLA under load and retry delivery independently (Req 7.7).
4. **Canonical donor identity keyed by normalized phone number.** Platform identifiers map to a single `DonorProfile`, enabling cross-platform discovery and preferred-platform routing (Req 7.2, 7.4, 7.5).
5. **Encryption boundary at the data layer.** Location coordinates are encrypted at rest; matching decrypts only inside the in-memory matching computation and never exposes coordinates outward (Req 6.1, 6.4).

### Phased Delivery Strategy

Multi-platform support (Req 7) remains the target architecture, but it is delivered iteratively rather than all at once. The hexagonal `PlatformAdapter` port is precisely what makes this incremental rollout low-cost: the entire domain core (registration, matching engine, compatibility, alerting, tracking, rate limiting, privacy) is platform-agnostic and built once, in Phase 1, behind the port. Adding a platform later means writing one adapter, not touching the core.

| Phase | Scope | Rationale |
|---|---|---|
| **Phase 1 (demo)** | Complete end-to-end system on a **single platform — Telegram**. Full domain core built and validated behind the `PlatformAdapter` port; only the `TelegramAdapter` is implemented. | Telegram offers a free, instant bot API with no business verification and native inline buttons for single-tap accept/decline (Req 5.1), giving the fastest path to a working demo for hospitals and clubs. |
| **Phase 2 (rollout)** | Add the **WhatsApp** adapter. | Broadens reach. Must plan for WhatsApp Business API constraints (see below) — these affect alert formatting and onboarding only, not the domain core. |
| **Phase 3 (later)** | Add the **Discord** adapter. | Completes the target multi-platform architecture. |

**Phase 2 WhatsApp Business API constraints (design considerations, not core changes):**

- Requires a Meta Business account and business verification before production messaging.
- Business-initiated outbound alerts must use **pre-approved message templates** and cannot be freely sent outside the 24-hour customer-service window. Emergency blood-request alerts are business-initiated, so the WhatsApp `render` path must map `OutboundMessage` onto approved templates while still preserving every informational field (Req 7.6).

Because these constraints live entirely inside the `WhatsAppAdapter`, the matching, alerting, and privacy logic is unaffected.

## Architecture

### System Context

```mermaid
graph TB
    subgraph Platforms
        TG[Telegram]
        WA[WhatsApp]
        DC[Discord]
    end

    subgraph KuruthiThozhan
        ADP[Platform Adapter Layer]
        CONV[Conversation Orchestrator]
        REG[Registration Service]
        PROF[Profile Management Service]
        HV[Hospital Verification Service]
        REQ[Request Service]
        ME[Matching Engine]
        ALERT[Alert / Broadcast Service]
        TRACK[Request Tracking Service]
        RL[Rate Limit & Abuse Service]
        DATA[Privacy / Data Layer]
    end

    ADMIN[System Administrator]
    REGISTRY[(Hospital Registry)]
    GEO[Geocoding Provider]

    TG <--> ADP
    WA <--> ADP
    DC <--> ADP
    ADP <--> CONV
    CONV --> REG
    CONV --> PROF
    CONV --> HV
    CONV --> REQ
    REG --> DATA
    PROF --> DATA
    HV --> REGISTRY
    HV --> DATA
    REQ --> RL
    REQ --> ME
    ME --> DATA
    ME --> ALERT
    ALERT --> ADP
    ALERT --> TRACK
    TRACK --> DATA
    RL --> ADMIN
    REG --> GEO
    PROF --> GEO
    REQ --> GEO
```

### Layered Responsibilities

- **Adapter layer (impure):** Translates platform webhooks/SDK events into a normalized `InboundMessage` and renders a normalized `OutboundMessage` per platform's capabilities (Req 7.6). Handles retries and platform failover (Req 7.7).
- **Orchestration layer (mostly impure):** Conversation state machines for multi-step flows (registration, request creation) with a 15-minute idle timeout (Req 1.10).
- **Domain core (pure):** Matching engine, compatibility matrix, vicinity/radius logic, cooldown math, rate-limit evaluation, match-preference ordering. No I/O.
- **Data layer (impure):** Encrypted persistence, retention/purge scheduling, identity resolution.

### Broadcast Pipeline (Request → Alert)

```mermaid
sequenceDiagram
    participant H as Hospital (via Adapter)
    participant REQ as Request Service
    participant RL as Rate Limit Service
    participant ME as Matching Engine
    participant ALERT as Alert Service
    participant ADP as Platform Adapters
    participant TRACK as Tracking Service

    H->>REQ: Submit Blood_Request
    REQ->>REQ: Validate fields & ranges (4.2)
    REQ->>RL: Check open-request limit (9.1)
    RL-->>REQ: OK / Rejected
    REQ->>ME: BloodRequestCreated
    ME->>ME: Compatibility filter (10.1)
    ME->>ME: Vicinity filter @10km (4.4)
    ME->>ME: Availability + commitment filter (4.4)
    ME->>ME: Rank: exact-first, then compatible (10.2)
    ME->>RL: Per-donor 24h alert cap (9.2)
    ME->>ALERT: DonorMatched[] (exact tier)
    ALERT->>ADP: Render + deliver ≤30s (4.5, 7.3)
    ADP-->>ALERT: Delivery result (retry 7.7)
    ALERT->>TRACK: AlertSent events
    Note over ME,ALERT: If unfilled & no donors, expand radius +5km up to 50km (4.7)
```

### Technology Approach

The design is implementation-language-agnostic but assumes:

- An async runtime for concurrent platform I/O and timer-driven state transitions (cooldown expiry, alert expiry, interim notifications).
- A datastore supporting (a) encrypted columns/fields for location, (b) geospatial range queries or an in-memory geo index for vicinity matching, and (c) TTL/scheduled purge for retention.
- A scheduler/timer subsystem for deadline-driven behaviors (15-min registration timeout, 15-min alert expiry, 56-day cooldown, 90-day purge, 1h/2h escalation).

## Components and Interfaces

### 1. Platform Adapter Layer

**Responsibility:** Isolate all platform-specific concerns behind a uniform port. One adapter per platform implements the same interface.

```
port PlatformAdapter:
    platform: Platform                      # TELEGRAM | WHATSAPP | DISCORD
    parseInbound(raw): InboundMessage        # normalize webhook/event
    render(msg: OutboundMessage): PlatformPayload   # adapt to platform capabilities (7.6)
    send(recipient: PlatformId, payload): DeliveryResult
    supportsQuickReplies(): bool             # single-tap accept/decline (5.1)
```

- `render` MUST include every informational field present in `OutboundMessage` regardless of platform (Req 7.6); platforms lacking quick replies fall back to keyword commands while preserving all fields.
- The adapter layer is the only place that imports platform SDKs.
- **Phased implementation:** Phase 1 implements only the `TelegramAdapter`; `WhatsAppAdapter` and `DiscordAdapter` follow in later phases (see Phased Delivery Strategy). The port and all consumers of `OutboundMessage` are built platform-agnostic from the start so later adapters require no core changes. **Phase 2 design consideration:** the `WhatsAppAdapter.render` path must map outbound alerts onto pre-approved WhatsApp Business API message templates (business-initiated messages cannot be sent freely outside the 24-hour service window), and WhatsApp onboarding requires a verified Meta Business account — neither constraint affects the domain core.

### 2. Conversation Orchestrator

**Responsibility:** Drive multi-step conversational flows as explicit state machines with per-session idle timers.

```
ConversationOrchestrator:
    handle(inbound: InboundMessage): OutboundMessage[]
    sessions: Map<PlatformId, ConversationState>
```

- Registration and request-creation flows are modeled as finite state machines. Each transition validates input and either advances, re-prompts (bounded retries, Req 1.4/1.6), or aborts.
- Idle timeout: if no response within 15 minutes, discard partial data and reset (Req 1.10).

### 3. Registration Service

**Responsibility:** Donor and (delegated) hospital registration logic.

```
RegistrationService:
    startDonorRegistration(platformId): RegistrationSession
    submitBloodType(session, raw): Result<BloodType, ValidationError>   # 1.3, 1.4
    submitLocation(session, raw): Result<Location, ValidationError>     # 1.5, 1.6
    submitConsent(session, raw): Result<ConsentDecision>               # 1.7
    completeRegistration(session): DonorProfile                        # 1.8
    detectExisting(platformId, phone): Optional<DonorProfile>          # 1.9, 7.4
```

- Blood type validation is case-insensitive against the eight standard types (Req 1.3).
- Location accepts shared GPS or a city/area name ≤ 100 chars (Req 1.5).
- Bounded re-prompting: max 3 attempts for blood type and location (Req 1.4, 1.6).
- Registration completes only on affirmative consent (Req 1.7).

### 4. Profile Management Service

**Responsibility:** Updates to location, availability, preferences; cooldown lifecycle; deletion.

```
ProfileManagementService:
    updateProfile(profile, changes): DonorProfile                      # 2.1
    setAvailability(profile, status, lastDonationDate?): Result<...>   # 2.2, 2.3, 2.4
    computeCooldownEnd(lastDonationDate): Date                         # 2.3 (+56 days)
    expireCooldowns(now): DonorProfile[]                               # 2.6
    deleteProfile(profile): DeletionReceipt                            # 2.7, 6.6, 6.8
```

- Availability is exactly one of `available | unavailable | cooldown` (Req 2.2).
- Cooldown requires a last-donation date that is not future and not > 56 days past; end date = last donation + 56 days (Req 2.3, 2.4).
- Expired cooldowns flip to `available` and notify the donor within 24h (Req 2.6).

### 5. Hospital Verification Service

**Responsibility:** Hospital onboarding, registry verification, token issuance, staff authorization.

```
HospitalVerificationService:
    register(details): Result<PendingVerification, ValidationError>    # 3.1, 3.7
    verify(pending): VerificationOutcome                               # 3.3 (≤48h)
    issueToken(hospital): AuthToken                                    # 3.5 (365d expiry)
    canBroadcast(hospital): bool                                       # 3.2
    addStaff(hospital, staff): Result<...>                             # 3.6 (≤10)
```

- Registration collects name, registration number, address, phone, email (Req 3.1).
- Registration-number format is validated at input time (Req 3.7); registry lookup or manual approval decides verification within 48h (Req 3.3).
- Unverified or suspended hospitals cannot broadcast (Req 3.2, 9.7).
- Tokens expire after 365 days (Req 3.5); max 10 authorized staff (Req 3.6).

### 6. Request Service

**Responsibility:** Blood request intake, validation, lifecycle, manual close.

```
RequestService:
    create(hospital, draft): Result<BloodRequest, ValidationError>     # 4.1, 4.2, 4.3
    promptMatchPreference(): MatchPreference                           # 10.4, 10.5
    close(request, reason): BloodRequest                               # 5.6, 5.7
    activeRequests(hospital): BloodRequest[]                           # 8.4
```

- Validates blood type ∈ standard types, units ∈ [1, 20], urgency ∈ {critical, urgent, routine}, location present (Req 4.1, 4.2).
- Invalid/missing fields are rejected with field-level reasons and no broadcast (Req 4.3).
- Match preference defaults to `exact and compatible` (Req 10.5).

### 7. Matching Engine (pure core)

**Responsibility:** Deterministic donor selection. This is the correctness-critical heart of the system.

```
MatchingEngine:
    compatibleDonorTypes(requested: BloodType): Set<BloodType>         # 10.1
    isCompatible(donorType, requestedType): bool                       # 10.1
    eligible(donor, now): bool                                         # 2.5, 4.4
    withinRadius(donor, hospital, radiusKm): bool                      # 4.4
    match(request, donors, radiusKm): MatchResult                      # 4.4
    rankByTier(matches, requestedType): TieredMatches                  # 10.2, 10.3
    nextRadius(currentKm): Optional<int>                               # 4.7 (+5km ≤50km)
```

- Compatibility uses the standard ABO/Rh RBC donor→recipient matrix (Req 10.1).
- A `Match` requires: compatible type AND within radius AND availability `available` AND not committed to another active request (Req 4.4, 2.5).
- Ranking yields exact matches first, then compatible-but-non-identical (Req 10.2), tagging each with its tier for alert labeling (Req 10.3).
- Radius expansion advances in 5 km steps to a 50 km ceiling (Req 4.7).

### 8. Alert / Broadcast Service

**Responsibility:** Fan-out alerts, enforce per-donor caps, manage alert lifecycle and delivery retries.

```
AlertBroadcastService:
    broadcast(request, tieredMatches): BroadcastHandle                 # 4.5, 7.3
    buildAlert(request, donor, tier): OutboundMessage                  # 4.6, 10.3
    recordResponse(alert, response): ResponseOutcome                   # 5.2, 5.3
    expireAlert(alert, now): void                                      # 5.4
    onFulfilled(request): void                                         # 5.5, 10.2
    deliverWithRetry(payload, donor): DeliveryResult                   # 7.7
```

- Alerts dispatched within 30s of submission (Req 4.5); cross-platform skew ≤ 5s (Req 7.3).
- Per-donor cap: ≤ 3 alerts per rolling 24h (Req 9.2); donors over cap are skipped.
- Alert content includes hospital name, blood type, urgency, distance, accept/decline actions (Req 4.6) and a "compatible match" label where applicable (Req 10.3) and a "report not legitimate" action (Req 9.5).
- Tiered dispatch: compatible tier is only released if exact-match acceptances have not filled the units within 15 minutes (Req 10.2).
- Delivery retries up to 3 times over 60s, then fails over to next preferred platform (Req 7.7).

### 9. Request Tracking Service

**Responsibility:** Real-time status aggregation and escalation timers.

```
RequestTrackingService:
    status(request): RequestStatus     # counts: sent/accepted/declined/expired/pending (8.1)
    onAccept(request, donor): void     # update ≤5s (8.2); fulfill check (5.5, 8.5)
    onDecline/onExpire(...): void      # update ≤30s (8.3)
    history(hospital, window): BloodRequest[]   # active + last 7 days (8.4)
    escalationTick(now): Notification[]         # 1h interim (8.6), 2h escalate (8.7)
```

- Status view reflects counts updated within the SLA windows (Req 8.1–8.3).
- Fulfillment marks the request fulfilled and notifies within 60s (Req 8.5); remaining donors are told it is fulfilled (Req 5.5).

### 10. Rate Limit & Abuse Prevention Service

**Responsibility:** Enforce request/alert caps and legitimacy-driven suspension.

```
RateLimitAbuseService:
    openRequestCount(hospital): int                                    # 9.1
    canCreateRequest(hospital): bool                                   # 9.1, 9.3
    donorAlertCount24h(donor, now): int                                # 9.2
    recordLegitimacyReport(hospital, donor, now): AbuseState           # 9.4, 9.6
    evaluateSuspension(hospital, now): SuspensionDecision              # 9.4
```

- ≤ 10 open/unfulfilled requests per hospital (Req 9.1, 9.3).
- ≤ 3 alerts per donor per rolling 24h (Req 9.2).
- 5+ distinct-donor negative reports in a rolling 7 days ⇒ suspend, cancel open requests, notify admin (Req 9.4).
- 3+ illegitimacy reports across requests in a rolling 30 days ⇒ flag for admin review (Req 9.6).

### 11. Privacy / Data Layer

**Responsibility:** Encryption at rest, identity resolution, minimal collection, retention/purge.

```
PrivacyDataLayer:
    saveDonor(profile): void                # encrypt location at rest (6.1)
    resolveIdentity(phone): DonorId         # unify cross-platform (7.2, 7.4)
    anonymizedMatchCount(matches): int      # expose only count pre-accept (6.3)
    revealOnAccept(donor): PlatformId       # share platform id only (6.4)
    purgeInteractionHistory(now): void      # ≥90 days (6.5)
    purgeOnDeletion(donor): void            # ≤24h (6.6, 6.8)
```

- Location stored encrypted, used only for vicinity matching (Req 6.1).
- Before acceptance, hospital sees only an anonymized count (Req 6.2, 6.3); on acceptance, only platform id is shared, never coordinates (Req 6.4).
- Interaction history older than 90 days is purged (Req 6.5); deletion/deactivation purges within 24h (Req 6.6, 6.8).
- Only blood type, platform id, and city/district-level location are collected (Req 6.7).

## Data Models

### Core Entities

```mermaid
erDiagram
    DONOR_PROFILE ||--o{ PLATFORM_ACCOUNT : has
    DONOR_PROFILE ||--o{ ALERT : receives
    HOSPITAL ||--o{ STAFF_MEMBER : authorizes
    HOSPITAL ||--o{ BLOOD_REQUEST : broadcasts
    BLOOD_REQUEST ||--o{ ALERT : generates
    DONOR_PROFILE ||--o{ INTERACTION_RECORD : accrues
    HOSPITAL ||--o{ LEGITIMACY_REPORT : receives

    DONOR_PROFILE {
        DonorId id
        string phoneHash
        BloodType bloodType
        EncryptedLocation location
        AvailabilityStatus status
        date cooldownEndDate
        Platform preferredPlatform
        Platform lastInteractedPlatform
        bool consent
    }
    PLATFORM_ACCOUNT {
        Platform platform
        string platformId
        DonorId donorId
    }
    HOSPITAL {
        HospitalId id
        string name
        string registrationNumber
        string address
        string phone
        string email
        VerificationStatus verificationStatus
        AuthToken token
        date tokenExpiry
        bool suspended
    }
    BLOOD_REQUEST {
        RequestId id
        HospitalId hospitalId
        BloodType bloodType
        int unitsNeeded
        Urgency urgency
        Location hospitalLocation
        MatchPreference matchPreference
        RequestStatus status
        int currentRadiusKm
        datetime createdAt
    }
    ALERT {
        AlertId id
        RequestId requestId
        DonorId donorId
        MatchTier tier
        AlertState state
        datetime sentAt
        int etaMinutes
    }
```

### Value Types and Enumerations

```
BloodType        = A_POS | A_NEG | B_POS | B_NEG | AB_POS | AB_NEG | O_POS | O_NEG
AvailabilityStatus = available | unavailable | cooldown
Urgency          = critical | urgent | routine
MatchPreference  = EXACT_ONLY | EXACT_AND_COMPATIBLE
MatchTier        = EXACT | COMPATIBLE
RequestStatus    = OPEN | PARTIALLY_FULFILLED | FULFILLED | EXPIRED | CLOSED
AlertState       = SENT | ACCEPTED | DECLINED | EXPIRED | SUPERSEDED
VerificationStatus = PENDING | VERIFIED | REJECTED
Platform         = TELEGRAM | WHATSAPP | DISCORD
```

### Blood Compatibility Matrix (donor → recipient, RBC)

This matrix is the canonical source for `isCompatible`. A donor of the row type can donate red cells to recipients of the checked column types.

| Donor ↓ \ Recipient → | O- | O+ | A- | A+ | B- | B+ | AB- | AB+ |
|---|---|---|---|---|---|---|---|---|
| **O-**  | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| **O+**  |   | ✓ |   | ✓ |   | ✓ |   | ✓ |
| **A-**  |   |   | ✓ | ✓ |   |   | ✓ | ✓ |
| **A+**  |   |   |   | ✓ |   |   |   | ✓ |
| **B-**  |   |   |   |   | ✓ | ✓ | ✓ | ✓ |
| **B+**  |   |   |   |   |   | ✓ |   | ✓ |
| **AB-** |   |   |   |   |   |   | ✓ | ✓ |
| **AB+** |   |   |   |   |   |   |   | ✓ |

Equivalent decomposition used by the implementation: a donor is compatible with a recipient iff `(donor.ABO ⊆ recipient.ABO antigens)` and `(donor.Rh = negative OR recipient.Rh = positive)`. Specifically O is the universal ABO donor, AB is the universal ABO recipient, and Rh- donates to both Rh polarities while Rh+ donates only to Rh+.

### Persistence and Encryption Notes

- `location` is stored as `EncryptedLocation` (ciphertext + key reference); plaintext coordinates exist only transiently inside matching computation.
- `phoneHash` is a salted hash used for cross-platform identity resolution without storing the raw phone number beyond what is needed.
- `INTERACTION_RECORD` rows carry a `createdAt` used by the 90-day purge job.
- Donor `location` granularity is constrained to city/district level per Req 6.7.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

The following properties were derived from the acceptance criteria via the prework analysis and consolidated to remove redundancy. Property-based testing is appropriate here because the matching engine, compatibility matrix, vicinity/radius math, date arithmetic, rate-limit counters, and rendering functions are pure, input-varying logic with large input spaces.

### Property 1: Blood type parsing round-trip and case-insensitivity

*For any* of the eight standard blood-type strings rendered in arbitrary letter casing and surrounding whitespace, parsing yields the corresponding canonical `BloodType`, and canonicalizing then re-parsing is the identity; any string not denoting one of the eight types is rejected.

**Validates: Requirements 1.3**

### Property 2: Bounded re-prompt on invalid input

*For any* sequence of invalid blood-type or location inputs, the registration flow re-prompts at most 3 times and then aborts; if a valid input arrives before the cap, the flow advances.

**Validates: Requirements 1.4, 1.6**

### Property 3: Location input validation

*For any* candidate location, it is accepted iff it is a shared GPS coordinate or a resolvable name of at most 100 characters; longer or unresolvable names are rejected.

**Validates: Requirements 1.5**

### Property 4: Consent gating

*For any* consent response, registration completes iff the response parses as affirmative; otherwise registration does not complete.

**Validates: Requirements 1.7**

### Property 5: Registration confirmation completeness

*For any* completed donor profile, the confirmation message contains the stored blood type, location, and consent status, plus update instructions.

**Validates: Requirements 1.8**

### Property 6: Existing-account routing

*For any* platform account already linked to a donor profile, initiating registration routes to the existing-registration/update branch rather than creating a duplicate.

**Validates: Requirements 1.9**

### Property 7: Idle registration is discarded

*For any* partially completed registration session, advancing the clock past 15 minutes of inactivity discards the session and persists no collected data.

**Validates: Requirements 1.10**

### Property 8: Profile update fidelity

*For any* valid set of changes to location, availability, or notification preferences, the updated profile equals the original profile with exactly those changes applied, and the confirmation echoes the new values.

**Validates: Requirements 2.1**

### Property 9: Availability status domain

*For any* status input, `setAvailability` succeeds iff the value is one of exactly `available`, `unavailable`, or `cooldown`.

**Validates: Requirements 2.2**

### Property 10: Cooldown end-date arithmetic

*For any* valid last-donation date, the computed cooldown end date equals that date plus exactly 56 days.

**Validates: Requirements 2.3**

### Property 11: Last-donation date validation

*For any* date relative to "now", it is accepted iff it is not in the future and not more than 56 days in the past (boundaries: 0 days and 56 days inclusive are valid; future and 57+ days are invalid).

**Validates: Requirements 2.4**

### Property 12: Cooldown expiry transition

*For any* donor whose cooldown end date is at or before "now", running the cooldown-expiry pass sets the donor's availability to `available` and emits a notification.

**Validates: Requirements 2.6**

### Property 13: Complete data deletion and purge

*For any* donor profile, after a confirmed deletion or deactivation no associated data remains — blood type, location, platform identifier, and interaction history are all removed — and a confirmation is produced; without confirmation, nothing is removed.

**Validates: Requirements 2.7, 6.6, 6.8**

### Property 14: Hospital required-fields completeness

*For any* hospital registration draft, registration is accepted only if name, registration number, address, phone, and email are all present.

**Validates: Requirements 3.1**

### Property 15: Broadcast authorization

*For any* hospital that is not currently in the VERIFIED state or that is suspended, any attempt to broadcast or create a blood request is rejected.

**Validates: Requirements 3.2, 9.7**

### Property 16: Token expiry arithmetic

*For any* verification issuance timestamp, the issued authorization token's expiry equals the issuance time plus exactly 365 days.

**Validates: Requirements 3.5**

### Property 17: Staff authorization cap

*For any* sequence of staff additions to a hospital, the authorized-staff count never exceeds 10 and the 11th addition is rejected.

**Validates: Requirements 3.6**

### Property 18: Registration-number format validation

*For any* candidate registration number, it is accepted at input time iff it matches the expected registry pattern.

**Validates: Requirements 3.7**

### Property 19: Request validation and no-broadcast-on-invalid

*For any* blood-request draft, creation succeeds iff blood type is a standard type, units are within [1, 20], urgency is one of {critical, urgent, routine}, and location is present; when validation fails, no alerts are broadcast and every offending field is reported.

**Validates: Requirements 4.1, 4.2, 4.3**

### Property 20: Matching soundness and completeness

*For any* set of donors and any blood request at a given radius, the matched set equals exactly those donors that are simultaneously blood-type compatible, within the radius, have availability `available`, and are not committed to another active request — so unavailable, cooldown, out-of-radius, incompatible, or already-committed donors are never matched, and every donor meeting all conditions is matched.

**Validates: Requirements 4.4, 2.5**

### Property 21: Every matched donor receives exactly one alert

*For any* match result, each matched donor not over their alert cap has exactly one alert created for the request (delivery timing is validated separately).

**Validates: Requirements 4.5**

### Property 22: Alert content completeness

*For any* generated alert, the rendered message contains the hospital name, requested blood type, urgency level, the donor's distance, single-tap accept and decline actions, and a "report not legitimate" action.

**Validates: Requirements 4.6, 5.1, 9.5**

### Property 23: Radius expansion sequence

*For any* current search radius, the next radius increases by exactly 5 km until it reaches the 50 km ceiling and then stops; starting from the 10 km default the sequence is 15, 20, …, 50.

**Validates: Requirements 4.7**

### Property 24: Accept flow notification

*For any* acceptance with a valid estimated arrival time, the hospital notification contains the accepting donor's identifier and ETA, and the donor receives the hospital name and directions.

**Validates: Requirements 5.2**

### Property 25: Decline preserves eligibility

*For any* decline of an alert, the decline is recorded, the donor's eligibility for future alerts is unchanged, and the request remains open for matching other donors.

**Validates: Requirements 5.3**

### Property 26: Alert expiry transition

*For any* alert left unanswered for 15 minutes, its state transitions to EXPIRED, the donor is notified of expiry, and matching of other donors continues.

**Validates: Requirements 5.4**

### Property 27: Fulfillment stops further alerting

*For any* blood request, once the number of accepted donors reaches the required unit count, no additional alerts are sent for that request and remaining unresponded donors are notified that it is fulfilled.

**Validates: Requirements 5.5**

### Property 28: Manual close behavior

*For any* active blood request, a manual close transitions it to CLOSED, notifies all accepted-but-not-arrived donors of the closure, and halts alert sending to unresponded donors.

**Validates: Requirements 5.6, 5.7**

### Property 29: Location encryption round-trip and non-leakage

*For any* donor location, the value persisted at rest is ciphertext distinct from the plaintext, decrypting the stored value returns the original location, and the location is never emitted outside the matching computation.

**Validates: Requirements 6.1**

### Property 30: Pre-accept anonymity

*For any* set of matched donors who have not accepted, the hospital-facing view exposes only an anonymized count and contains no donor contact information, platform identifier, or location.

**Validates: Requirements 6.2, 6.3**

### Property 31: On-accept reveal minimization

*For any* acceptance, the data revealed to the hospital includes only the donor's platform identifier and never the donor's location coordinates.

**Validates: Requirements 6.4**

### Property 32: Interaction-history purge at 90 days

*For any* set of interaction records, after running the purge at time "now" a record remains iff its age is less than 90 days.

**Validates: Requirements 6.5**

### Property 33: Data minimization

*For any* stored donor profile, the stored personal fields are a subset of {blood type, platform identifier, city/district-level location} (plus derived availability state); no finer-grained location and no additional personal data are stored.

**Validates: Requirements 6.7**

### Property 34: Cross-platform discoverability

*For any* donor and any platform from which a request originates, the donor is considered for matching regardless of which platform the donor registered on.

**Validates: Requirements 7.2**

### Property 35: Identity unification and preferred routing

*For any* collection of platform accounts sharing one normalized phone number, identity resolution yields a single donor profile, and an alert is routed only to the donor's designated preferred platform; if no preferred platform is set, the alert is routed to the most recently interacted platform.

**Validates: Requirements 7.4, 7.5**

### Property 36: Platform rendering completeness

*For any* alert and any supported platform, the platform-rendered message includes every informational field present in the normalized outbound message.

**Validates: Requirements 7.6**

### Property 37: Delivery retry and failover policy

*For any* sequence of delivery failures to a platform, the system retries at most 3 times and then fails over to the donor's next preferred platform.

**Validates: Requirements 7.7**

### Property 38: Status aggregation invariant

*For any* sequence of alert lifecycle events for a request, the status view's sent/accepted/declined/expired/pending counts equal the corresponding event tallies, and `pending = sent − (accepted + declined + expired)` holds.

**Validates: Requirements 8.1**

### Property 39: Request history window

*For any* hospital's request history, the history view returns exactly the active requests together with those completed within the past 7 days, each annotated with its final outcome (fulfilled, partially fulfilled, or expired).

**Validates: Requirements 8.4**

### Property 40: Fulfillment transition

*For any* blood request, when the accepted count equals the required unit count, the request status becomes FULFILLED.

**Validates: Requirements 8.5**

### Property 41: Escalation schedule

*For any* request that remains unfulfilled, the escalation pass emits exactly one interim progress notification once it has been open at least 1 hour and an escalation recommendation once it has been open at least 2 hours.

**Validates: Requirements 8.6, 8.7**

### Property 42: Open-request limit

*For any* sequence of request creations by a hospital, the count of open or unfulfilled requests never exceeds 10, and a creation that would exceed the limit is rejected with a limit message.

**Validates: Requirements 9.1, 9.3**

### Property 43: Per-donor alert cap over rolling window

*For any* timeline of alerts to a single donor, no rolling 24-hour window contains more than 3 alerts.

**Validates: Requirements 9.2**

### Property 44: Suspension threshold

*For any* timeline of legitimacy reports against a hospital, the hospital is suspended iff at least 5 distinct donors reported it within a rolling 7-day window; upon suspension its open requests are cancelled and the administrator is notified.

**Validates: Requirements 9.4**

### Property 45: Review-flag threshold

*For any* timeline of illegitimacy reports against a hospital, the hospital is flagged for administrator review iff at least 3 reports occur within a rolling 30-day window.

**Validates: Requirements 9.6**

### Property 46: ABO/Rh compatibility matrix

*For any* donor blood type and recipient blood type, `isCompatible(donor, recipient)` equals the standard ABO/Rh red-cell donor→recipient matrix; in particular O- is compatible with every recipient, AB+ accepts every donor, and an Rh-positive donor is compatible only with Rh-positive recipients.

**Validates: Requirements 10.1**

### Property 47: Tiered dispatch ordering with default preference

*For any* match set under the `exact and compatible` preference (which is also the effective preference whenever none is specified), all exact-match alerts are dispatched before any compatible-but-non-identical alert, and the compatible tier is withheld until the exact tier has failed to fulfill the requested units within 15 minutes.

**Validates: Requirements 10.2, 10.5**

### Property 48: Match-tier labeling

*For any* alert, an exact-tier alert is labeled an "exact match" and a compatible-but-non-identical alert states the donor's blood type and is labeled a "compatible match".

**Validates: Requirements 10.3**

## Error Handling

### Input and Conversation Errors

- **Invalid blood type / location (Req 1.4, 1.6):** Re-prompt with the valid options or a not-recognized message, bounded to 3 attempts, then abort the step gracefully.
- **Idle timeout (Req 1.10):** A per-session timer fires at 15 minutes of inactivity; partial data is discarded and the user is told they may restart. No partial profile is persisted.
- **Invalid request fields (Req 4.3):** Validation returns a structured list of field-level errors; the request is never broadcast while invalid.
- **Invalid dates (Req 2.4):** Future or out-of-range last-donation dates are rejected with a re-prompt.

### Authorization and Verification Errors

- **Unverified/suspended hospital broadcasting (Req 3.2, 9.7):** Rejected before any matching occurs, with an explanatory message.
- **Verification failure (Req 3.4):** Returns a reason and permits corrected re-submission.
- **Registration-number format mismatch (Req 3.7):** Rejected at input time with the expected format.

### Matching and Broadcast Errors

- **No donors in vicinity (Req 4.7, 4.8):** Radius expands in 5 km steps to 50 km with per-step hospital notification; exhausting the ceiling yields a no-donors-found notice.
- **Exact-only with no exact matches (Req 10.6):** Hospital is notified and offered compatible expansion rather than silently failing.
- **Donor over alert cap (Req 9.2):** The donor is skipped for that broadcast; this is a normal suppression, not an error surfaced to the hospital.

### Delivery and Platform Errors

- **Platform unreachable (Req 7.7):** Retry up to 3 times over 60 seconds, then fail over to the next preferred platform. Persistent failure is logged and reflected as `pending` in tracking.
- **Rendering degradation (Req 7.6):** Platforms lacking quick replies fall back to keyword commands while preserving all informational fields.

### Data and Privacy Errors

- **Encryption/decryption failure (Req 6.1):** A donor whose location cannot be decrypted is excluded from matching and flagged for operator attention rather than exposing or guessing a location.
- **Deletion request (Req 6.6, 6.8):** Deletion is idempotent; repeated deletion requests after purge return a confirmation without error.

### Rate-Limit and Abuse Errors

- **Open-request limit reached (Req 9.1, 9.3):** Creation rejected with a clear limit message.
- **Suspension triggered (Req 9.4):** Open requests are cancelled atomically and the administrator is notified; donors with accepted alerts on cancelled requests are informed.

## Testing Strategy

This feature is well suited to property-based testing because its correctness-critical core (compatibility matrix, vicinity/radius computation, eligibility and matching, date arithmetic, rate-limit and abuse counters, status aggregation, and message rendering) is implemented as pure, deterministic functions over large input spaces. The strategy combines property tests for universal guarantees, example/unit tests for specific flows and branches, and integration tests for timing SLAs and external dependencies.

### Property-Based Testing

- **Library:** Use the idiomatic property-based testing library for the implementation language (for example, fast-check for TypeScript/JavaScript, Hypothesis for Python, jqwik for Java, proptest for Rust). Do not implement a property framework from scratch.
- **Iterations:** Each property test runs a minimum of 100 generated cases.
- **Traceability tag:** Each property test carries a comment of the form
  `Feature: kuruthi-thozhan, Property {number}: {property_text}` referencing the matching property above.
- **Coverage:** Implement each of Properties 1–48 with a single property-based test.
- **Generators:** Custom generators for `BloodType` (all 8, plus arbitrary-casing valid strings and invalid strings), geographic coordinates and city/area names (including >100-char and unresolvable cases), donor populations with mixed availability/commitment, alert event timelines (for rolling-window and aggregation properties), date offsets relative to a fixed "now" (including boundary offsets 0/56/57 days and 365 days), and report timelines for suspension/flag thresholds.
- **Edge cases folded into generators:** empty donor sets, donors exactly on the radius boundary, units at 0/1/20/21, cooldown dates at exact boundaries, alert counts at exactly 3 in/around 24h windows, and report counts at exactly the 3/5 thresholds.

### Unit / Example Tests

Used for specific flows and branch behaviors that are not universally quantified:

- Registration prompt ordering: blood type → location → consent (Req 1.1).
- Verification failure produces a reason and allows re-submission (Req 3.4).
- No-donors-found notice at the 50 km ceiling (Req 4.8).
- Match-preference prompt offers both options (Req 10.4).
- Exact-only with zero exact matches offers compatible expansion (Req 10.6).

### Integration Tests (1–3 representative cases each)

Used for timing SLAs and external/infrastructure behavior where input variation does not add value:

- Hospital verification decision recording and the 48-hour decision window (Req 3.3).
- Alert delivery within 30 seconds of submission (Req 4.5 timing dimension).
- Cross-platform fan-out skew ≤ 5 seconds (Req 7.3).
- Status update latency: accept reflected ≤ 5 seconds (Req 8.2); decline/expiry reflected ≤ 30 seconds (Req 8.3).
- End-to-end delivery against per-platform adapters (Telegram, WhatsApp, Discord) for the retry/failover path (Req 7.7 timing dimension).

### Test Data and Privacy

- Tests use synthetic donors and hospitals only; no real PII or phone numbers.
- Encryption properties verify ciphertext-at-rest and decrypt round-trip using test keys, never logging plaintext location.

### Verification Workflow

- Run the full property and unit suite on every change to the domain core.
- Run integration/timing tests in a staged environment with platform adapters mocked or sandboxed.
- A property failure must be reproduced from the library's reported counterexample before any fix is accepted.
