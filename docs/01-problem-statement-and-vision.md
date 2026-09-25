# 01. Problem Statement and Vision

## Ground Reality of Emergency Blood Donation

In India and across Tamil Nadu, blood emergencies occur under extreme stress and time pressure. When emergency surgeries, trauma cases, or obstetrical emergencies arise, hospital staff frequently inform the patient's family:
> *"Arrange 2 units of replacement blood within 2 hours."*

At that exact moment, relatives are stressed, disoriented, and unfamiliar with blood bank supply chains.

---

## Analysis of Existing Solution Failures

Dozens of websites, mobile applications, and registries have been built over the past decade, yet almost all become inactive. The primary causes include:

### 1. The Frequency-to-Urgency Mismatch (App Graveyard)
- Blood donation is a low-frequency, ultra-high-urgency activity.
- An eligible individual donates once every 3 to 6 months at most.
- Users do not keep a dedicated mobile application installed on their smartphones for an event occurring once or twice a year. Devices inevitably offload, uninstall, or mute notifications for inactive apps.

### 2. The Static Directory Limitation (Stale Registries)
- Public registries and web portals are static contact lists that degrade rapidly over time.
- When an attendant calls numbers from these databases:
  - Many do not answer unknown callers during emergency hours.
  - A significant portion have relocated or changed contact details.
  - Others are medically ineligible due to recent illness, medication, or recent donation.
- Repeated call rejections increase panic during critical care windows.

### 3. Uncontrolled Message Propagation (Zombie Forwards)
Because apps and websites present high adoption friction, users default to informal channels: forwarding text appeals on WhatsApp, Telegram, and social media.

While messaging reach is high, uncontrolled forwarding causes severe systemic issues:
- **Zombie Messages:** Text forwards lack state management. An appeal forwarded across hundreds of groups continues to circulate weeks or months after the requirement has been fulfilled or the patient discharged.
- **Privacy Exposure:** Attendants' personal mobile numbers are permanently exposed on public groups, inviting spam and malicious calls.
- **The Bystander Effect:** Blasting hundreds of individuals in a broadcast group leads to diffusion of responsibility, where group members assume someone else will respond.

---

## Institutional Distribution Model

Public health emergency networks require geographic donor density (liquidity), not merely distributed user numbers. Attempting to onboard individual citizens through open marketing yields scattered, ineffective coverage.

KuruthiThozhan adopts an **Institutional Hub Model**, partnering directly with established student and civic organizations:

```text
Institutional Partners (College NSS, Rotaract, Lions Club)
                        │
                        ▼ (Single Chapter Deep-Link)
             Pre-Vetted Donor Cohorts
                        │
                        ▼ (High Geographic Density)
       Targeted 1-to-1 Dispatch within 5-10 km Radius
```

### Institutional Incentives
1. **Colleges and Universities (NSS, NCC, Youth Red Cross):** Academic institutions maintain regular blood donation drives to satisfy Institutional Social Responsibility and accreditation standards (such as NAAC and NIRF criteria). KuruthiThozhan provides digital tracking and verified participation records.
2. **Civic and Service Organizations (Rotary, Lions, Rotaract):** Service clubs mandate community welfare initiatives. The platform offers aggregate chapter metrics reflecting community lives impacted.
3. **Independent Community Volunteers:** Dedicated voluntary donors who wish to contribute outside institutional channels are supported via standard self-onboarding.

---

## Core Differentiators

| Dimension | Existing Approaches | KuruthiThozhan |
| :--- | :--- | :--- |
| **User Interface** | Dedicated native mobile application or website | Purely conversational (Telegram prototype, WhatsApp production) |
| **Onboarding** | Account registration, passwords, email verification | 30-second messaging prompt (or 1-tap chapter deep link) |
| **Alert Routing** | Public broadcast / Mass group tagging | Direct 1-to-1 targeted dispatch to matched eligible donors |
| **Bystander Mitigation**| High diffusion of responsibility | Addressed via personalized, direct requests |
| **Request Lifecycle** | Unbounded forwards (Zombie messages) | Automated lock once required donor commitments are secured |
| **Donor Privacy** | Phone numbers posted in public forwards | Identifiers tokenized; coordinates encrypted at rest |
| **Cooldown Management**| Manual or omitted | Automated 56 to 90 day medical cooldown calculation |

---

## User Personas

### 1. Institutional Coordinator
- **Role:** College NSS/NCC Officer, Club President, or Student Volunteer Head.
- **Responsibility:** Distributes the unique chapter deep-link to student/member groups, oversees chapter participation, and reviews verified impact summaries.

### 2. Student and Club Member Donor
- **Role:** Enrolled student or active club volunteer.
- **Interaction:** Onboards in seconds via the chapter link. Receives targeted 1-to-1 emergency notifications when an urgent match occurs within range of their campus or residence.

### 3. Independent Voluntary Donor
- **Role:** General citizen volunteer.
- **Interaction:** Registers independently via the bot; participates in the open community donor pool.

### 4. Patient Attendant or Medical Staff (The Requester)
- **Role:** Family member, attendant, or hospital casualty nurse.
- **Interaction:** Initiates an emergency request via simple chat prompts and provides hospital verification.
