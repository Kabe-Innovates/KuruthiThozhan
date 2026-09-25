# Implementation Plan: KuruthiThozhan (குருதித்தோழன்)

## Overview

This plan implements KuruthiThozhan in **TypeScript** using a hexagonal (ports-and-adapters)
architecture. The pure functional domain core (compatibility matrix, vicinity/radius math,
matching, cooldown/date arithmetic, rate-limit counters, status aggregation, m(essage rendering)
is built and property-tested first, then wrapped by impure services, the conversation
orchestrator, and finally the `TelegramAdapter`.

Delivery follows the design's **Phased Delivery Strategy**:

- **Phase 1 (demo) — Tasks 1–21:** Build the complete end-to-end system on **Telegram only**.
  The full platform-agnostic domain core is built once behind the `PlatformAdapter` port; only
  the `TelegramAdapter` is implemented. Telegram needs a bot token from BotFather plus a
  webhook/polling loop (free, no approval).
- **Phase 2 (rollout) — Task 22:** Add the `WhatsAppAdapter` (Meta Business verification +
  pre-approved templates). Core is untouched.
- **Phase 3 (later) — Task 23:** Add the `DiscordAdapter`. Core is untouched.

Testing approach (per design "Testing Strategy"):

- Property-based tests use **fast-check**, minimum 100 generated cases each, one test per
  Property 1–48, tagged `Feature: kuruthi-thozhan, Property {n}: {text}`.
- Unit/example tests cover specific flows and branches; integration tests cover timing SLAs and
  adapter behavior.
- Test sub-tasks are marked `*` (optional for a fast MVP); core implementation sub-tasks are not.

---

## Tasks

### Phase 1 — Complete System on Telegram

- [x] 1. Set up project structure and tooling
  - [x] 1.1 Initialize TypeScript project and test tooling
    - Create `package.json`, `tsconfig.json` (strict mode), and `src/` layout: `src/domain/`, `src/services/`, `src/orchestrator/`, `src/adapters/`
    - Add and configure the test runner (Vitest) and **fast-check** for property-based tests; add a lint/format setup
    - Add an npm `test` script that runs once (e.g. `vitest --run`)
    - _Requirements: 7.1_

- [x] 2. Domain value types, entities, and blood-type parsing
  - [x] 2.1 Define value types and enumerations
    - Implement `BloodType`, `AvailabilityStatus`, `Urgency`, `MatchPreference`, `MatchTier`, `RequestStatus`, `AlertState`, `VerificationStatus`, `Platform` in `src/domain/types.ts`
    - _Requirements: 1.3, 2.2, 4.1, 10.4_

  - [x] 2.2 Define core entity interfaces
    - Implement `DonorProfile`, `PlatformAccount`, `Hospital`, `BloodRequest`, `Alert`, `Location`, `EncryptedLocation`, `InteractionRecord`, `LegitimacyReport` in `src/domain/entities.ts`
    - _Requirements: 6.7, 4.1, 8.1_

  - [x] 2.3 Implement blood-type parsing and canonicalization
    - Case-insensitive, whitespace-tolerant parse of the eight standard types to canonical `BloodType`; reject all other strings; provide canonical render in `src/domain/bloodType.ts`
    - _Requirements: 1.3_

  - [x]* 2.4 Write property test for blood-type parsing
    - **Property 1: Blood type parsing round-trip and case-insensitivity**
    - **Validates: Requirements 1.3**

- [x] 3. Blood compatibility matrix (pure)
  - [x] 3.1 Implement ABO/Rh compatibility functions
    - Implement `isCompatible(donor, recipient)` and `compatibleDonorTypes(requested)` in `src/domain/compatibility.ts` per the donor→recipient RBC matrix in the design
    - _Requirements: 10.1_

  - [x]* 3.2 Write property test for the compatibility matrix
    - **Property 46: ABO/Rh compatibility matrix**
    - **Validates: Requirements 10.1**

- [x] 4. Vicinity and radius logic (pure)
  - [x] 4.1 Implement distance, radius check, and radius expansion
    - Implement `withinRadius(donor, hospital, radiusKm)` (haversine) and `nextRadius(currentKm)` (+5 km up to 50 km ceiling) in `src/domain/vicinity.ts`
    - _Requirements: 4.4, 4.7_

  - [x]* 4.2 Write property test for radius expansion
    - **Property 23: Radius expansion sequence**
    - **Validates: Requirements 4.7**

- [x] 5. Matching engine (pure core)
  - [x] 5.1 Implement eligibility, matching, and tiered ranking
    - Implement `eligible(donor, now)`, `match(request, donors, radiusKm)`, and `rankByTier(matches, requestedType)` in `src/domain/matching.ts`, composing compatibility and vicinity; a match requires compatible type AND within radius AND `available` AND not committed to another active request
    - _Requirements: 4.4, 2.5, 10.2, 10.3_

  - [ ]* 5.2 Write property test for matching soundness and completeness
    - **Property 20: Matching soundness and completeness**
    - **Validates: Requirements 4.4, 2.5**

  - [ ]* 5.3 Write property test for cross-platform discoverability
    - **Property 34: Cross-platform discoverability** (a donor is matched regardless of registration platform)
    - **Validates: Requirements 7.2**

- [ ] 6. Checkpoint - pure matching core
  - Ensure all tests pass, ask the user if questions arise.

- [x] 7. Profile management service
  - [x] 7.1 Implement cooldown date arithmetic and last-donation validation
    - Implement `computeCooldownEnd(lastDonationDate)` (+56 days) and date validation (not future, ≤ 56 days past) in `src/services/profile.ts`
    - _Requirements: 2.3, 2.4_

  - [x]* 7.2 Write property test for cooldown end-date arithmetic
    - **Property 10: Cooldown end-date arithmetic**
    - **Validates: Requirements 2.3**

  - [x]* 7.3 Write property test for last-donation date validation
    - **Property 11: Last-donation date validation**
    - **Validates: Requirements 2.4**

  - [x] 7.4 Implement availability/profile updates and cooldown expiry pass
    - Implement `setAvailability`, `updateProfile`, and `expireCooldowns(now)` in `src/services/profile.ts`; availability ∈ {available, unavailable, cooldown}; expired cooldown flips to `available` with notification
    - _Requirements: 2.1, 2.2, 2.6_

  - [ ]* 7.5 Write property test for profile update fidelity
    - **Property 8: Profile update fidelity**
    - **Validates: Requirements 2.1**

  - [ ]* 7.6 Write property test for availability status domain
    - **Property 9: Availability status domain**
    - **Validates: Requirements 2.2**

  - [ ]* 7.7 Write property test for cooldown expiry transition
    - **Property 12: Cooldown expiry transition**
    - **Validates: Requirements 2.6**

- [ ] 8. Privacy / data layer
  - [x] 8.1 Implement encrypted location storage
    - Implement encrypt-at-rest persistence and decrypt-for-matching in `src/services/privacy.ts`; plaintext coordinates exist only transiently and are never emitted outward
    - _Requirements: 6.1_

  - [x]* 8.2 Write property test for location encryption round-trip and non-leakage
    - **Property 29: Location encryption round-trip and non-leakage**
    - **Validates: Requirements 6.1**

  - [x] 8.3 Implement anonymized match exposure and on-accept reveal
    - Implement `anonymizedMatchCount(matches)` and `revealOnAccept(donor)` (platform id only, never coordinates) in `src/services/privacy.ts`
    - _Requirements: 6.2, 6.3, 6.4_

  - [ ]* 8.4 Write property test for pre-accept anonymity
    - **Property 30: Pre-accept anonymity**
    - **Validates: Requirements 6.2, 6.3**

  - [ ]* 8.5 Write property test for on-accept reveal minimization
    - **Property 31: On-accept reveal minimization**
    - **Validates: Requirements 6.4**

  - [ ] 8.6 Implement retention purge and deletion/deactivation
    - Implement `purgeInteractionHistory(now)` (≥ 90 days) and `purgeOnDeletion(donor)` / deactivation (≤ 24h, confirmation, idempotent) in `src/services/privacy.ts`; enforce stored-field minimization
    - _Requirements: 2.7, 6.5, 6.6, 6.7, 6.8_

  - [ ]* 8.7 Write property test for complete data deletion and purge
    - **Property 13: Complete data deletion and purge**
    - **Validates: Requirements 2.7, 6.6, 6.8**

  - [ ]* 8.8 Write property test for interaction-history purge at 90 days
    - **Property 32: Interaction-history purge at 90 days**
    - **Validates: Requirements 6.5**

  - [ ]* 8.9 Write property test for data minimization
    - **Property 33: Data minimization**
    - **Validates: Requirements 6.7**

- [x] 9. Cross-platform identity resolution
  - [x] 9.1 Implement identity unification and preferred-platform routing
    - Implement `resolveIdentity(phone)` (salted phone hash → single `DonorProfile`) and preferred/last-interacted platform selection in `src/services/identity.ts`
    - _Requirements: 7.2, 7.4, 7.5_

  - [x]* 9.2 Write property test for identity unification and preferred routing
    - **Property 35: Identity unification and preferred routing**
    - **Validates: Requirements 7.4, 7.5**

- [ ] 10. Hospital verification service
  - [x] 10.1 Implement hospital registration with field and format validation
    - Implement `register(details)` collecting name, registration number, address, phone, email, with required-field completeness and registration-number format validation at input time in `src/services/hospitalVerification.ts`
    - _Requirements: 3.1, 3.7_

  - [x]* 10.2 Write property test for hospital required-fields completeness
    - **Property 14: Hospital required-fields completeness**
    - **Validates: Requirements 3.1**

  - [ ]* 10.3 Write property test for registration-number format validation
    - **Property 18: Registration-number format validation**
    - **Validates: Requirements 3.7**

  - [x] 10.4 Implement verification decision, token issuance, and broadcast authorization
    - Implement `verify(pending)`, `issueToken(hospital)` (expiry = issuance + 365 days), and `canBroadcast(hospital)` (false if not VERIFIED or suspended) in `src/services/hospitalVerification.ts`
    - _Requirements: 3.2, 3.3, 3.5, 9.7_

  - [ ]* 10.5 Write property test for token expiry arithmetic
    - **Property 16: Token expiry arithmetic**
    - **Validates: Requirements 3.5**

  - [ ]* 10.6 Write property test for broadcast authorization
    - **Property 15: Broadcast authorization**
    - **Validates: Requirements 3.2, 9.7**

  - [ ] 10.7 Implement staff authorization with cap
    - Implement `addStaff(hospital, staff)` enforcing a maximum of 10 authorized staff in `src/services/hospitalVerification.ts`
    - _Requirements: 3.6_

  - [ ]* 10.8 Write property test for staff authorization cap
    - **Property 17: Staff authorization cap**
    - **Validates: Requirements 3.6**

- [ ] 11. Rate limit & abuse prevention service
  - [x] 11.1 Implement open-request limit
    - Implement `openRequestCount(hospital)` and `canCreateRequest(hospital)` (≤ 10 open/unfulfilled) in `src/services/rateLimit.ts`
    - _Requirements: 9.1, 9.3_

  - [x]* 11.2 Write property test for open-request limit
    - **Property 42: Open-request limit**
    - **Validates: Requirements 9.1, 9.3**

  - [x] 11.3 Implement per-donor rolling 24h alert cap
    - Implement `donorAlertCount24h(donor, now)` and cap evaluation (≤ 3 per rolling 24h) in `src/services/rateLimit.ts`
    - _Requirements: 9.2_

  - [ ]* 11.4 Write property test for per-donor alert cap over rolling window
    - **Property 43: Per-donor alert cap over rolling window**
    - **Validates: Requirements 9.2**

  - [ ] 11.5 Implement legitimacy reporting, suspension, and review-flag thresholds
    - Implement `recordLegitimacyReport` and `evaluateSuspension` in `src/services/rateLimit.ts`: suspend on 5+ distinct-donor reports in rolling 7 days (cancel open requests, notify admin); flag for review on 3+ reports in rolling 30 days
    - _Requirements: 9.4, 9.6_

  - [ ]* 11.6 Write property test for suspension threshold
    - **Property 44: Suspension threshold**
    - **Validates: Requirements 9.4**

  - [ ]* 11.7 Write property test for review-flag threshold
    - **Property 45: Review-flag threshold**
    - **Validates: Requirements 9.6**

- [ ] 12. Checkpoint - domain services
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 13. Request service
  - [ ] 13.1 Implement request creation, validation, and match-preference default
    - Implement `create(hospital, draft)` validating blood type ∈ standard types, units ∈ [1, 20], urgency ∈ {critical, urgent, routine}, location present; reject invalid with field-level reasons and no broadcast; default match preference to EXACT_AND_COMPATIBLE; wire `canBroadcast` and `canCreateRequest` checks in `src/services/request.ts`
    - _Requirements: 4.1, 4.2, 4.3, 10.4, 10.5_

  - [ ]* 13.2 Write property test for request validation and no-broadcast-on-invalid
    - **Property 19: Request validation and no-broadcast-on-invalid**
    - **Validates: Requirements 4.1, 4.2, 4.3**

  - [ ] 13.3 Implement request close and active-request listing
    - Implement `close(request, reason)` and `activeRequests(hospital)` in `src/services/request.ts`
    - _Requirements: 5.6, 8.4_

- [ ] 14. Alert content and dispatch service
  - [x] 14.1 Implement alert construction with content and tier labeling
    - Implement `buildAlert(request, donor, tier)` producing an `OutboundMessage` with hospital name, blood type, urgency, distance, single-tap accept/decline, "report not legitimate" action, and exact/compatible tier label in `src/services/alert.ts`
    - _Requirements: 4.6, 5.1, 9.5, 10.3_

  - [-]* 14.2 Write property test for alert content completeness
    - **Property 22: Alert content completeness**
    - **Validates: Requirements 4.6, 5.1, 9.5**

  - [-]* 14.3 Write property test for match-tier labeling
    - **Property 48: Match-tier labeling**
    - **Validates: Requirements 10.3**

  - [ ] 14.4 Implement broadcast with per-donor cap and single-alert guarantee
    - Implement `broadcast(request, tieredMatches)` in `src/services/alert.ts`: create exactly one alert per matched donor not over the 24h cap, skipping capped donors
    - _Requirements: 4.5, 9.2_

  - [ ]* 14.5 Write property test for single alert per matched donor
    - **Property 21: Every matched donor receives exactly one alert**
    - **Validates: Requirements 4.5**

  - [ ] 14.6 Implement tiered dispatch ordering
    - Extend dispatch in `src/services/alert.ts` so exact-tier alerts go first and the compatible tier is withheld until exact matches fail to fill units within 15 minutes
    - _Requirements: 10.2, 10.5_

  - [ ]* 14.7 Write property test for tiered dispatch ordering
    - **Property 47: Tiered dispatch ordering with default preference**
    - **Validates: Requirements 10.2, 10.5**

- [x] 15. Alert response, lifecycle, and delivery
  - [x] 15.1 Implement accept/decline handling and alert expiry
    - Implement `recordResponse(alert, response)` (accept prompts ETA, notifies hospital with donor id + ETA, returns hospital name + directions; decline records and preserves eligibility) and `expireAlert(alert, now)` (→ EXPIRED, notify donor, continue matching) in `src/services/alertLifecycle.ts`
    - _Requirements: 5.2, 5.3, 5.4_

  - [-]* 15.2 Write property test for accept flow notification
    - **Property 24: Accept flow notification**
    - **Validates: Requirements 5.2**

  - [-]* 15.3 Write property test for decline preserving eligibility
    - **Property 25: Decline preserves eligibility**
    - **Validates: Requirements 5.3**

  - [-]* 15.4 Write property test for alert expiry transition
    - **Property 26: Alert expiry transition**
    - **Validates: Requirements 5.4**

  - [x] 15.5 Implement fulfillment stop and manual-close notifications
    - Implement `onFulfilled(request)` (stop further alerts, notify remaining donors) and manual-close behavior (→ CLOSED, notify accepted-but-not-arrived donors, halt unresponded alerts) in `src/services/alertLifecycle.ts`
    - _Requirements: 5.5, 5.7_

  - [ ]* 15.6 Write property test for fulfillment stopping further alerting
    - **Property 27: Fulfillment stops further alerting**
    - **Validates: Requirements 5.5**

  - [ ]* 15.7 Write property test for manual close behavior
    - **Property 28: Manual close behavior**
    - **Validates: Requirements 5.6, 5.7**

  - [x] 15.8 Implement delivery retry and preferred-platform failover
    - Implement `deliverWithRetry(payload, donor)` in `src/services/delivery.ts`: retry up to 3 times over 60s, then fail over to the donor's next preferred platform (uses identity routing)
    - _Requirements: 7.7, 7.4, 7.5_

  - [ ]* 15.9 Write property test for delivery retry and failover policy
    - **Property 37: Delivery retry and failover policy**
    - **Validates: Requirements 7.7**

- [ ] 16. Request tracking service
  - [x] 16.1 Implement status aggregation
    - Implement `status(request)` counts (sent/accepted/declined/expired/pending) with the invariant `pending = sent − (accepted + declined + expired)` in `src/services/tracking.ts`
    - _Requirements: 8.1_

  - [ ]* 16.2 Write property test for status aggregation invariant
    - **Property 38: Status aggregation invariant**
    - **Validates: Requirements 8.1**

  - [x] 16.3 Implement response updates and fulfillment transition
    - Implement `onAccept` (update ≤ 5s, fulfillment check), `onDecline`/`onExpire` (update ≤ 30s), marking FULFILLED when accepted count equals required units in `src/services/tracking.ts`
    - _Requirements: 8.2, 8.3, 8.5_

  - [ ]* 16.4 Write property test for fulfillment transition
    - **Property 40: Fulfillment transition**
    - **Validates: Requirements 8.5**

  - [ ] 16.5 Implement request history window
    - Implement `history(hospital, window)` returning active requests plus those completed within the past 7 days, each with final outcome, in `src/services/tracking.ts`
    - _Requirements: 8.4_

  - [ ]* 16.6 Write property test for request history window
    - **Property 39: Request history window**
    - **Validates: Requirements 8.4**

  - [ ] 16.7 Implement escalation schedule
    - Implement `escalationTick(now)` emitting one interim progress notification at ≥ 1h and one escalation recommendation at ≥ 2h for unfulfilled requests in `src/services/tracking.ts`
    - _Requirements: 8.6, 8.7_

  - [ ]* 16.8 Write property test for escalation schedule
    - **Property 41: Escalation schedule**
    - **Validates: Requirements 8.6, 8.7**

- [ ] 17. Checkpoint - tracking and alerting
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 18. Conversation orchestrator and registration flow
  - [x] 18.1 Implement donor registration flow
    - Implement `RegistrationService` in `src/orchestrator/registration.ts`: sequential prompts (blood type → location → consent), bounded re-prompts (≤ 3 for blood type and location), GPS or ≤100-char name location acceptance, consent gating, existing-account detection/routing, and completion confirmation summarizing stored profile + update instructions
    - _Requirements: 1.1, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9_

  - [ ]* 18.2 Write property test for bounded re-prompt on invalid input
    - **Property 2: Bounded re-prompt on invalid input**
    - **Validates: Requirements 1.4, 1.6**

  - [ ]* 18.3 Write property test for location input validation
    - **Property 3: Location input validation**
    - **Validates: Requirements 1.5**

  - [ ]* 18.4 Write property test for consent gating
    - **Property 4: Consent gating**
    - **Validates: Requirements 1.7**

  - [ ]* 18.5 Write property test for registration confirmation completeness
    - **Property 5: Registration confirmation completeness**
    - **Validates: Requirements 1.8**

  - [ ]* 18.6 Write property test for existing-account routing
    - **Property 6: Existing-account routing**
    - **Validates: Requirements 1.9**

  - [ ]* 18.7 Write unit test for registration prompt ordering
    - Verify prompts occur in order blood type → location → consent
    - _Requirements: 1.1_

  - [ ] 18.8 Implement conversation orchestrator with idle timeout
    - Implement the FSM-driven `ConversationOrchestrator.handle` in `src/orchestrator/orchestrator.ts` dispatching to registration/request flows with a 15-minute idle timeout that discards partial data and persists nothing
    - _Requirements: 1.10, 7.1_

  - [ ]* 18.9 Write property test for idle registration discard
    - **Property 7: Idle registration is discarded**
    - **Validates: Requirements 1.10**

- [ ] 19. Platform adapter port and Telegram adapter
  - [x] 19.1 Define the PlatformAdapter port and message models
    - Define `PlatformAdapter`, `InboundMessage`, `OutboundMessage`, `PlatformPayload`, `DeliveryResult` in `src/adapters/port.ts`; `render` contract must preserve every informational field
    - _Requirements: 7.1, 7.6_

  - [x] 19.2 Implement the Telegram adapter
    - Implement `TelegramAdapter` (`parseInbound`, `render`, `send`, `supportsQuickReplies`) in `src/adapters/telegram.ts` using inline buttons for single-tap accept/decline/report; preserve all outbound fields
    - _Requirements: 5.1, 7.6_

  - [ ]* 19.3 Write property test for platform rendering completeness (Telegram)
    - **Property 36: Platform rendering completeness** (Telegram render)
    - **Validates: Requirements 7.6**

  - [ ] 19.4 Implement Telegram bot bootstrap
    - Implement `src/adapters/telegramBot.ts`: read BotFather token from config/env and run the polling/webhook loop, forwarding inbound updates to the orchestrator and sending rendered outbound messages
    - _Requirements: 7.1_

- [ ] 20. Wiring and end-to-end integration (Telegram)
  - [ ] 20.1 Wire the composition root
    - Implement `src/main.ts` assembling data layer, identity, all domain services, matching engine, alert pipeline, tracking, orchestrator, and the registered `TelegramAdapter` into a runnable bot; no orphaned modules
    - _Requirements: 7.1, 4.5_

  - [ ]* 20.2 Write integration test for end-to-end registration on Telegram
    - Drive a simulated Telegram registration conversation through the wired system to a confirmed profile
    - _Requirements: 1.1, 1.8_

  - [ ]* 20.3 Write integration test for request broadcast and alert latency
    - Submit a request and assert matched donors receive alerts within 30 seconds of submission
    - _Requirements: 4.5, 7.3_

  - [ ]* 20.4 Write integration test for status update latency
    - Assert accept reflected ≤ 5s and decline/expiry reflected ≤ 30s in the tracking status view
    - _Requirements: 8.2, 8.3_

- [ ] 21. Phase 1 final checkpoint
  - Ensure all tests pass, ask the user if questions arise.

---

### Phase 2 (Later) — WhatsApp Adapter

> Later-phase work. The domain core is already complete; this phase only adds one adapter and
> its configuration. WhatsApp Business API requires a verified Meta Business account, and
> business-initiated alerts must map onto pre-approved message templates.

- [ ] 22. WhatsApp adapter
  - [ ] 22.1 Implement the WhatsApp adapter
    - Implement `WhatsAppAdapter` in `src/adapters/whatsapp.ts` implementing the `PlatformAdapter` port; `render` maps `OutboundMessage` onto pre-approved Business API templates while preserving every informational field; keyword fallback where quick replies are unavailable
    - _Requirements: 7.1, 7.6_

  - [ ]* 22.2 Write property test for platform rendering completeness (WhatsApp)
    - **Property 36: Platform rendering completeness** (WhatsApp template render)
    - **Validates: Requirements 7.6**

  - [ ] 22.3 Configure WhatsApp onboarding and register the adapter
    - Add Meta Business / template configuration and register `WhatsAppAdapter` in the composition root (`src/main.ts`)
    - _Requirements: 7.1_

  - [ ]* 22.4 Write integration test for cross-platform fan-out skew
    - Assert matched donors across Telegram and WhatsApp are alerted within 5 seconds of each other
    - _Requirements: 7.3_

  - [ ]* 22.5 Write integration test for retry and cross-platform failover
    - Simulate platform unreachability and assert ≤ 3 retries over 60s then failover to the next preferred platform
    - _Requirements: 7.7_

---

### Phase 3 (Later) — Discord Adapter

> Later-phase work completing the target multi-platform architecture. Core unchanged.

- [ ] 23. Discord adapter
  - [ ] 23.1 Implement the Discord adapter
    - Implement `DiscordAdapter` in `src/adapters/discord.ts` implementing the `PlatformAdapter` port with buttons for accept/decline/report; preserve every informational field
    - _Requirements: 7.1, 7.6_

  - [ ]* 23.2 Write property test for platform rendering completeness (Discord)
    - **Property 36: Platform rendering completeness** (Discord render)
    - **Validates: Requirements 7.6**

  - [ ] 23.3 Register the Discord adapter and bot bootstrap
    - Add Discord bot token configuration and register `DiscordAdapter` in the composition root (`src/main.ts`)
    - _Requirements: 7.1_

  - [ ]* 23.4 Write integration test for multi-platform preferred-platform routing
    - Assert a multi-platform donor receives the alert only on the preferred (or most-recently-interacted) platform across all three adapters
    - _Requirements: 7.4, 7.5, 7.3_

## Notes

- Tasks marked with `*` are optional test sub-tasks and can be skipped for a faster MVP; core implementation sub-tasks are required.
- Each task references specific requirements for traceability; property test sub-tasks reference the design's correctness property by number.
- All 48 correctness properties (Properties 1–48) are covered by property-based test sub-tasks; `Property 36` is exercised once per platform adapter (Telegram in Phase 1, WhatsApp in Phase 2, Discord in Phase 3).
- Checkpoints ensure incremental validation. Run the full property + unit suite on every change to the domain core.
- Phase 1 delivers the complete system on Telegram; Phases 2 and 3 add adapters only, with no domain-core changes.
- Property tests use **fast-check** (≥ 100 cases each); a property failure must be reproduced from the reported counterexample before any fix is accepted.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["2.1"] },
    { "id": 2, "tasks": ["2.2"] },
    { "id": 3, "tasks": ["2.3", "3.1", "4.1", "7.1", "8.1", "9.1", "10.1", "11.1", "14.1", "15.1", "16.1", "19.1"] },
    { "id": 4, "tasks": ["2.4", "3.2", "4.2", "5.1", "7.2", "7.3", "7.4", "8.2", "8.3", "9.2", "10.2", "10.3", "10.4", "11.2", "11.3", "14.2", "14.3", "15.2", "15.3", "15.4", "15.5", "15.8", "16.2", "16.3", "18.1", "19.2"] },
    { "id": 5, "tasks": ["5.2", "5.3", "7.5", "7.6", "7.7", "8.4", "8.5", "8.6", "10.5", "10.6", "10.7", "11.4", "11.5", "13.1", "14.4", "15.6", "15.7", "15.9", "16.4", "16.5", "18.2", "18.3", "18.4", "18.5", "18.6", "18.7", "18.8", "19.3"] },
    { "id": 6, "tasks": ["8.7", "8.8", "8.9", "10.8", "11.6", "11.7", "13.2", "13.3", "14.5", "14.6", "16.6", "16.7", "18.9", "19.4"] },
    { "id": 7, "tasks": ["14.7", "16.8", "20.1"] },
    { "id": 8, "tasks": ["20.2", "20.3", "20.4", "22.1", "23.1"] },
    { "id": 9, "tasks": ["22.2", "22.3", "23.2"] },
    { "id": 10, "tasks": ["22.4", "22.5", "23.3"] },
    { "id": 11, "tasks": ["23.4"] }
  ]
}
```
