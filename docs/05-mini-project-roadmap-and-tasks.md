# 05. Mini-Project Roadmap & Team Tasks

This guide defines the practical implementation roadmap, workload distribution across team members, and the demonstration plan for our college mini-project review.

---

## 👥 Team Workload & Task Allocation

```text
┌─────────────────────────┬─────────────────────────┬─────────────────────────┐
│       MEMBER 1          │        MEMBER 2         │        MEMBER 3         │
│   (Bot & Deployment)    │   (Flows & Verification)│   (Docs & Evaluation)   │
├─────────────────────────┼─────────────────────────┼─────────────────────────┤
│ • Wire Telegram token   │ • Emergency request flow│ • Final Project Report  │
│ • Long-polling runner   │ • Requisition Slip OCR  │ • PPT Presentation     │
│ • Cloud VPS deployment  │ • Auto-lock state logic │ • Live Demo Script Prep │
└─────────────────────────┴─────────────────────────┴─────────────────────────┘
```

---

### Detailed Role Descriptions

#### 🛠️ Member 1: Bot Runtime & Telegram Integration
- **Goal:** Get the Telegram bot live and running on real devices.
- **Tasks:**
  1. Create a bot using Telegram `@BotFather` and retrieve the API token.
  2. Implement `src/main.ts` in `kuruthi-thozhan-telegram/` to start long-polling and connect inbound messages to the `TelegramAdapter`.
  3. Deploy the bot to a free-tier hosting platform (Render / Railway / AWS EC2 Micro) or configure local polling for the demo.

#### 🧠 Member 2: Request Flow & Verification
- **Goal:** Enable anyone to raise requests and test slip verification.
- **Tasks:**
  1. Build the multi-step conversational state machine for request creation (`Blood Group` ➔ `Hospital` ➔ `Units`).
  2. Prototype lightweight OCR (using `tesseract.js` or Google Vision API) to verify hospital stamps and dates on blood requisition slips.
  3. Wire the auto-lock state machine so requests lock automatically when donor commitments equal required units.

#### 📊 Member 3: Documentation, Project Report & Live Demo
- **Goal:** Ensure top academic grades and flawless presentation.
- **Tasks:**
  1. Prepare the formal Mini-Project Report conforming to college department guidelines (Abstract, Literature Survey, Architecture, Methodology, Results).
  2. Design the project presentation slide deck (highlighting Hexagonal Architecture and Property-Based Testing).
  3. Coordinate the live 2-phone demonstration script during the project viva.

---

## 📅 4-Week Milestone Roadmap

```mermaid
flowchart LR
    M1["Week 1:<br/>Bot Bootstrap<br/>& Token Wiring"] --> M2["Week 2:<br/>Live 2-Phone<br/>Alerts Demo"]
    M2 --> M3["Week 3:<br/>Slip OCR &<br/>Auto-Lock"]
    M3 --> M4["Week 4:<br/>Report, PPT<br/>& Viva Prep"]
```

- **Week 1 (Bot Bootstrap):** Connect `kuruthi-thozhan-telegram` to a live BotFather bot token. Verify that `/start` on a real phone registers a donor profile.
- **Week 2 (Targeted Dispatch):** Simulate a blood request and receive a live 1-on-1 alert with `[✅ Accept]` / `[❌ Decline]` buttons on a second phone.
- **Week 3 (Slip Verification & Auto-Lock):** Accept image uploads of blood requisition slips and confirm auto-locking once units are met.
- **Week 4 (Submission Ready):** Finalize project documentation, compile test coverage metrics, and practice the live presentation.

---

## 📱 The Live 2-Phone Viva Demo Script

During the project review, examiners will appreciate a live demonstration between two phones in the room:

1. **Setup (Before entering viva):**
   - **Phone A (Donor Phone):** Has already opened the Telegram bot and registered as an **O+** donor in Guindy, Chennai.
   - **Phone B (Requester Phone):** Ready to text the bot.

2. **Step 1: The Panic Scenario (Phone B):**
   - Presenter tells examiners: *"Imagine an ICU emergency at Apollo Hospital, Greams Road. The patient needs 1 unit of O+ blood immediately."*
   - On Phone B, the presenter sends: *"Need 1 unit of O+ blood at Apollo Hospital."*

3. **Step 2: Proximity Matching & The 1-on-1 Alert (Phone A):**
   - Within 2 seconds, Phone A buzzes with a direct message:
     ```text
     🚨 URGENT BLOOD NEED 🚨
     Hospital: Apollo Hospital (3.4 km away)
     Blood Group: O-Positive (1 Unit)
     Patient: Emergency ICU

     Can you donate within 1 hour?
     [ ✅ Yes, I can go ]   [ ❌ Cannot today ]
     ```
   - Presenter explains: *"Notice this was not a group blast. It was a targeted 1-on-1 ping to an eligible donor within 5 km."*

4. **Step 3: Single-Tap Acceptance & Auto-Lock:**
   - Presenter taps `[ ✅ Yes, I can go ]` on Phone A.
   - Phone A enters ETA: *"25 minutes"*.
   - Phone B immediately receives confirmation: *"Donor matched and on the way (ETA: 25 mins)!"*
   - The bot announces the request is **FULFILLED and LOCKED**, proving that zombie messages cannot propagate.
