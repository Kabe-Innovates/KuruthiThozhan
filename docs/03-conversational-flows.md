# 03. Conversational Flows & State Machines

Since KuruthiThozhan does not use traditional web pages or app forms for citizens, **the user interface is entirely conversational**.

This document outlines the state machines for the 4 core user flows:
1. **Donor Onboarding Flow**
2. **Emergency Request Creation Flow**
3. **Smart Targeted Dispatch & Donor Response**
4. **Fulfillment & Auto-Lock (The Zombie Killer)**

---

## 1. Donor Onboarding Flow (Registration)

Donors register once by starting a chat with the bot (`/start`). The registration takes less than 30 seconds:

```mermaid
sequenceDiagram
    autonumber
    actor Donor as Willing Donor
    participant Bot as KuruthiThozhan Bot
    participant DB as Profile Service

    Donor->>Bot: /start or "Register as Donor"
    Bot-->>Donor: "Welcome to KuruthiThozhan! What is your blood group? (e.g., A+, O-, B+)"
    Donor->>Bot: "O+"
    Bot-->>Donor: "Valid blood group: O+. Please share your current location/city (Tap the button below or type your area)."
    Donor->>Bot: Shares Location Pin (or "Guindy, Chennai")
    Bot-->>Donor: "Do you agree to receive emergency alerts when your blood type is needed nearby? (Your phone number will stay private)"
    Donor->>Bot: [✅ I Agree]
    Bot->>DB: Save DonorProfile (Encrypted Location, Cooldown=Available)
    Bot-->>Donor: "🎉 You are now registered as an active life-saver. You'll only be contacted for genuine local emergencies."
```

---

## 2. Emergency Request Creation Flow

Anyone aware of an emergency (attendant, family member, nurse, or volunteer) can raise a request:

```mermaid
sequenceDiagram
    autonumber
    actor Requester as Patient Attendant / Nurse
    participant Bot as KuruthiThozhan Bot
    participant Verify as Verification Layer

    Requester->>Bot: "Need blood urgently"
    Bot-->>Requester: "🚨 Emergency Dispatch: Which hospital is the patient admitted in?"
    Requester->>Bot: "Govt Rajaji Hospital, Madurai"
    Bot-->>Requester: "What blood group is required and how many units?"
    Requester->>Bot: "O-Negative, 2 units"
    Bot-->>Requester: "Please upload a photo of the Hospital Blood Requisition Slip / Doctor's note for verification."
    Requester->>Bot: [Uploads Photo of Hospital Slip]
    Bot->>Verify: Quick Verification Gate (OCR / Coordinator check)
    Verify-->>Bot: Verified (Valid slip, today's date)
    Bot-->>Requester: "✅ Request verified! Searching for nearby compatible O- donors now..."
```

---

## 3. Targeted Dispatch & Single-Tap Donor Response

Instead of blasting public groups, the matching engine identifies eligible donors within a 5–10 km radius and sends **1-on-1 direct messages**:

```mermaid
sequenceDiagram
    autonumber
    participant Engine as Dispatch Engine
    actor Donor1 as Matched Donor 1 (3 km)
    actor Donor2 as Matched Donor 2 (5 km)
    actor Requester as Patient Attendant

    Engine->>Donor1: 🚨 URGENT: O- blood needed at Govt Rajaji Hospital (3.2 km away). Can you donate? [✅ Accept] [❌ Decline]
    Engine->>Donor2: 🚨 URGENT: O- blood needed at Govt Rajaji Hospital (5.1 km away). Can you donate? [✅ Accept] [❌ Decline]
    
    Donor1->>Engine: Taps [✅ Accept]
    Engine-->>Donor1: "Thank you! What is your estimated arrival time (in minutes)?"
    Donor1->>Engine: "35 mins"
    Engine->>Requester: "Good news! 1 donor has accepted and is on the way (ETA: 35 mins)."
```

---

## 4. Fulfillment & Auto-Lock (The Zombie Killer)

This flow solves the biggest problem in emergency blood logistics: **zombie messages circulating for weeks**.

```mermaid
sequenceDiagram
    autonumber
    participant Engine as Dispatch Engine
    actor Donor2 as Matched Donor 2
    actor Requester as Patient Attendant

    Note over Engine: Total required units: 2<br/>Total committed units: 2
    Engine->>Engine: State Transition: ACTIVE ➔ FULFILLED (LOCKED)
    
    Engine->>Requester: "🎉 All 2 requested units are committed by nearby donors! Request is now closed."
    
    alt If Donor 2 responds late
        Donor2->>Engine: Taps [✅ Accept]
        Engine-->>Donor2: "Thank you so much! All required units for this emergency have already been fulfilled by other donors. You remain available for future emergencies."
    end
```

### Key Safety Guarantees
1. **No Donor Overcrowding:** If a hospital needs 2 units, the system locks at 2 commitments so 10 donors don't travel in vain.
2. **Immediate Cooldown Transition:** Once a donor arrives and donates, their status transitions to `Cooldown` for 56–90 days, ensuring they are not pinged again until medically safe.
