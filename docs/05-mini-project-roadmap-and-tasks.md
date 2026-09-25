# 05. Mini-Project Roadmap and Team Tasks

This document defines the implementation roadmap, team workload allocation, academic defense strategy, and live demonstration plan for the college mini-project evaluation.

---

## Team Workload and Task Allocation

```text
┌─────────────────────────┬─────────────────────────┬─────────────────────────┐
│        MEMBER 1         │        MEMBER 2         │        MEMBER 3         │
│   (Bot and Runtime)     │  (Flows and Verification)│  (Documentation & Viva) │
├─────────────────────────┼─────────────────────────┼─────────────────────────┤
│ • Telegram Bot setup    │ • Chapter deep-link flow│ • Formal Project Report │
│ • Long-polling runner   │ • Presence status toggle│ • Presentation slides   │
│ • Hosting deployment    │ • Requisition OCR check │ • Live demo coordination│
│ • State store wiring    │ • Auto-lock transition  │ • Metric tracking       │
└─────────────────────────┴─────────────────────────┴─────────────────────────┘
```

---

## Detailed Task Responsibilities

### Member 1: Bot Runtime and Telegram Integration
- **Objective:** Establish the live operational bot daemon.
- **Tasks:**
  1. Register bot via `@BotFather` and secure the Telegram API authentication token.
  2. Implement `src/main.ts` in `kuruthi-thozhan-telegram/` to manage inbound polling and dispatch to the `TelegramAdapter`.
  3. Deploy the runtime daemon to a cloud platform (Render, Railway, or AWS EC2 free tier).

### Member 2: Conversational Flows and Verification
- **Objective:** Implement state machines for institutional onboarding and requests.
- **Tasks:**
  1. Build the deep-link chapter parser (`/start <chapter_id>`) for 15-second club onboarding.
  2. Implement the presence toggle (`/status`) for students on vacation or leave.
  3. Integrate basic OCR or template matching for blood requisition slip verification.
  4. Ensure auto-lock state transitions when required units equal committed units.

### Member 3: Academic Report, Viva Presentation, and Demo
- **Objective:** Secure maximum academic evaluation scores and oversee live demonstration.
- **Tasks:**
  1. Author the formal Mini-Project Report according to department guidelines.
  2. Construct the technical presentation deck emphasizing Hexagonal Architecture and Property-Based Testing.
  3. Lead the live 2-phone demonstration during the project viva.

---

## 4-Week Milestone Roadmap

```mermaid
flowchart LR
    M1["Week 1:<br/>Runtime Bootstrap<br/>& Token Wiring"] --> M2["Week 2:<br/>Chapter Onboarding<br/>& 2-Phone Demo"]
    M2 --> M3["Week 3:<br/>Presence Toggle<br/>& Requisition Check"]
    M3 --> M4["Week 4:<br/>Final Report<br/>& Viva Rehearsal"]
```

- **Week 1 (Bootstrap):** Run the Telegram adapter with real bot credentials; verify basic registration and blood group validation.
- **Week 2 (Targeted Dispatch):** Test deep-linked chapter onboarding and trigger a live 1-to-1 alert between two smartphones.
- **Week 3 (Presence and Verification):** Implement `/status` toggle for student presence and test photo upload of hospital slips.
- **Week 4 (Submission):** Compile final project documentation, test execution reports, and finalize viva slide deck.

---

## Strategic Viva Defense: Institutional Rollout

Examiners frequently challenge student health-tech projects with:
> *"How will you convince people to download and use this? Without users, your system is useless."*

### Defending the Institutional Model
1. **Zero Public Acquisition Cost:** We do not market to individual strangers. We integrate directly with established student volunteer bodies (NSS, NCC, Youth Red Cross) and service organizations (Rotary, Lions Club).
2. **Mutual Institutional Value:** Educational institutions are mandated to conduct blood donation drives and report social impact metrics for NAAC and NIRF accreditation. KuruthiThozhan gives club coordinators digital verification and aggregate impact reports (`/stats`), replacing unorganized paper registries.
3. **High Spatial Concentration:** Onboarding a single campus unit immediately establishes 200 to 500 donors within a 5 km radius of surrounding hospitals, solving the critical cold-start liquidity problem.

---

## Live 2-Phone Viva Demonstration Script

1. **Pre-Demo Preparation:**
   - **Phone A (Donor):** Pre-registered as a **B+** donor affiliated with a college NSS chapter (Presence: `ON_CAMPUS`).
   - **Phone B (Requester):** Ready to initiate an emergency appeal.

2. **Step 1: Emergency Initiation (Phone B):**
   - Presenter: *"A casualty emergency has occurred at Apollo Hospital requiring 1 unit of B-Positive blood."*
   - Phone B sends request details to the bot.

3. **Step 2: Targeted 1-to-1 Alert (Phone A):**
   - Phone A receives a direct notification within 2 seconds:
     ```text
     URGENT REQUIREMENT
     Hospital: Apollo Hospital (2.8 km away)
     Blood Group: B-Positive (1 Unit)
     Urgency: Critical

     Can you donate within 1 hour?
     [Accept]   [Decline]
     ```
   - Presenter highlights: *"The alert is dispatched directly to an eligible, active campus donor without exposing anyone's personal mobile number."*

4. **Step 3: Commitment and Auto-Lock:**
   - Phone A taps `[Accept]` and provides an estimated arrival time of 30 minutes.
   - Phone B instantly receives donor confirmation and ETA.
   - The bot marks the request as **FULFILLED (LOCKED)**, demonstrating prevention of redundant donor transit and zombie forward propagation.
