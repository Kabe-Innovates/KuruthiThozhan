# 03. Conversational Flows and State Machines

KuruthiThozhan uses conversational state machines to manage all user interactions. This document specifies the operational flows for donor onboarding, status management, emergency dispatch, and request fulfillment.

---

## 1. Donor Onboarding Flows

Donors onboard either through an institutional deep-link (College/Club) or through direct registration.

### Flow 1A: Institutional Chapter Onboarding (Deep-Link)
When an NSS, Rotaract, or Lions coordinator distributes their chapter link (e.g., `t.me/kuruthi_thozhan_bot?start=nss_loyola`):

```mermaid
sequenceDiagram
    autonumber
    actor Member as Student / Club Member
    participant Bot as KuruthiThozhan Bot
    participant Profile as Profile Service

    Member->>Bot: /start nss_loyola
    Bot-->>Member: "Welcome, Loyola NSS Member. What is your blood group? (e.g., A+, B+, O-, AB+)"
    Member->>Bot: "B+"
    Bot-->>Member: "Blood type B+ recorded. Campus location set to Loyola College, Chennai. Do you agree to receive emergency alerts for nearby patients?"
    Member->>Bot: [Accept Terms]
    Bot->>Profile: Create DonorProfile (Affiliation=INSTITUTIONAL_COLLEGE, Chapter=nss_loyola, PresenceStatus=ON_CAMPUS)
    Bot-->>Member: "Registration complete. You are an active life-saver for your chapter pool."
```

### Flow 1B: Independent Volunteer Onboarding
General citizens registering independently follow a 3-step prompt to capture blood type, custom vicinity location (GPS pin or area name), and privacy consent.

---

## 2. Campus Presence and Vacation Toggle Flow

To prevent dispatching emergency requests to college students who are home during semester vacations or away on leave, donors can toggle presence via `/status`:

```mermaid
sequenceDiagram
    autonumber
    actor Student as Student Donor
    participant Bot as KuruthiThozhan Bot
    participant Profile as Profile Service

    Student->>Bot: /status
    Bot-->>Student: "Current status: ON CAMPUS (Active). Are you currently away on vacation or leave?"
    Student->>Bot: [Mark as Away / Vacation]
    Bot->>Profile: Update PresenceStatus = AWAY_OR_LEAVE
    Bot-->>Student: "Status updated to AWAY. You will not receive local campus emergency alerts until you toggle back."
```

---

## 3. Emergency Request Creation Flow

Anyone aware of a verified requirement can initiate an emergency request:

```mermaid
sequenceDiagram
    autonumber
    actor Requester as Patient Attendant / Nurse
    participant Bot as KuruthiThozhan Bot
    participant Verification as Verification Layer

    Requester->>Bot: "Need blood urgently"
    Bot-->>Requester: "Emergency Dispatch: Which hospital is the patient admitted in?"
    Requester->>Bot: "Govt Rajaji Hospital, Madurai"
    Bot-->>Requester: "What blood group is required and how many units?"
    Requester->>Bot: "O-Negative, 2 units"
    Bot-->>Requester: "Please upload a photo of the Hospital Blood Requisition Slip / Doctor's note for verification."
    Requester->>Bot: [Uploads Hospital Requisition Slip]
    Bot->>Verification: Verification Check (OCR / Coordinator validation)
    Verification-->>Bot: Verified (Valid slip, active date)
    Bot-->>Requester: "Request verified. Scanning for compatible donors within radius..."
```

---

## 4. Targeted Dispatch and Donor Response

The matching engine selects eligible donors within range whose `PresenceStatus` is `ON_CAMPUS` and sends direct 1-to-1 alerts:

```mermaid
sequenceDiagram
    autonumber
    participant Engine as Dispatch Engine
    actor Donor1 as Matched Donor 1 (3 km)
    actor Donor2 as Matched Donor 2 (5 km)
    actor Requester as Patient Attendant

    Engine->>Donor1: URGENT: O- blood needed at Govt Rajaji Hospital (3.2 km away). Can you donate? [Accept] [Decline]
    Engine->>Donor2: URGENT: O- blood needed at Govt Rajaji Hospital (5.1 km away). Can you donate? [Accept] [Decline]
    
    Donor1->>Engine: Taps [Accept]
    Engine-->>Donor1: "Thank you. What is your estimated arrival time (in minutes)?"
    Donor1->>Engine: "35 minutes"
    Engine->>Requester: "1 donor has accepted and is en route (ETA: 35 minutes)."
```

---

## 5. Fulfillment and Auto-Lock (Mitigating Zombie Forwards)

```mermaid
sequenceDiagram
    autonumber
    participant Engine as Dispatch Engine
    actor Donor2 as Matched Donor 2
    actor Requester as Patient Attendant

    Note over Engine: Required units: 2<br/>Committed units: 2
    Engine->>Engine: State Transition: ACTIVE -> FULFILLED (LOCKED)
    
    Engine->>Requester: "All 2 requested units are committed by matched donors. Request is closed."
    
    alt If unresponded donor replies late
        Donor2->>Engine: Taps [Accept]
        Engine-->>Donor2: "Thank you for responding. All units for this request have been fulfilled. You remain available for future emergencies."
    end
```

---

## 6. Coordinator Impact Reporting

Club and college coordinators can run `/stats` to retrieve impact summaries for their institutional records:

```text
User: /stats
Bot:  Loyola College NSS Chapter Summary
      - Active Registered Donors: 342
      - Currently On Campus: 298
      - Emergency Alerts Dispatched: 18
      - Units Fulfilled: 14
      - Lives Impacted This Academic Year: 14
```
