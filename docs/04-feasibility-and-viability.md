# 04. Feasibility & Viability Study

This document details the multi-dimensional feasibility and viability assessment of KuruthiThozhan, prepared for our team reviews and academic project evaluation.

---

## 📊 Feasibility Matrix

```text
┌────────────────────────┬───────────────┬──────────────────────────────────────────┐
│ Dimension              │ Rating        │ Key Drivers                              │
├────────────────────────┼───────────────┼──────────────────────────────────────────┤
│ 1. Technical           │ 🟢 High       │ Pure domain ready, 282 tests passing     │
│ 2. Operational         │ 🟡 Med-High   │ Zero-install model; campus launch strategy│
│ 3. Economic / Cost     │ 🟢 High       │ ₹0 prototype cost on Telegram API        │
│ 4. Legal / Regulatory  │ 🟢 High       │ Strict compliance with NBTC & DPDP 2023  │
│ 5. Academic / Viva     │ 🟢 Very High  │ Strong architecture & PBT verification   │
└────────────────────────┴───────────────┴──────────────────────────────────────────┘
```

---

## 1. Technical Feasibility: 🟢 HIGH

### Current Status
- **Core Domain:** 100% complete and verified. ABO-Rh compatibility matrix, Haversine spherical vicinity calculations, cooldown math, and rate-limiting are fully implemented.
- **Testing:** 282 property-based and unit tests pass with zero errors in ~3 seconds.
- **Messaging Integration:**
  - **Telegram Bot API:** Implemented. Supports native inline keyboard buttons, location pins, and callback queries without any business verification or API fees.
  - **WhatsApp Cloud API (Future):** Meta offers official webhooks and Cloud APIs. The hexagonal port abstraction allows plugging in WhatsApp templates without changing the domain logic.

---

## 2. Operational Feasibility: 🟡 MEDIUM-HIGH

The biggest hurdle in emergency health-tech is the **Cold-Start Problem** (having sufficient donor density in a specific area):
- **Why Traditional Apps Fail:** Requiring 10,000 people to download an app in a city before fulfilling the first request causes 99% failure.
- **KuruthiThozhan Strategy:** **Micro-Campus Rollout.**
  - Start by deploying the bot across our college campus, department student bodies, hostel groups, and NSS/NCC units.
  - Onboarding 100–200 students creates immediate local liquidity for hospitals within a 5 km radius of our campus.

---

## 3. Economic & Financial Viability: 🟢 HIGH

| Environment | Platform | Operating Cost | Rationale |
| :--- | :--- | :--- | :--- |
| **Prototyping & Viva Demo** | Telegram Bot API | **₹0 (Free)** | Unlimited bot messages, inline buttons, webhooks at zero cost. |
| **Hosting** | Render / Railway / AWS EC2 Micro | **₹0 (Free Tier)** | Lightweight Node.js daemon consumes <100MB RAM. |
| **Production Scale** | WhatsApp Cloud API | **Negligible** | Meta provides 1,000 free service conversations/month; non-profit grants are available for emergency health services. |

---

## 4. Legal, Ethical & Regulatory Viability: 🟢 HIGH

Operating in the blood donation space in India requires strict adherence to legal standards:

1. **National Blood Transfusion Council (NBTC) & Drugs and Cosmetics Act:**
   - **Prohibition of Paid Blood:** The Supreme Court of India (1996) strictly banned commercial blood sales. KuruthiThozhan is strictly **Voluntary Non-Remunerated Blood Donation (VNRD)** and prohibits any financial transactions.
   - **Medical Responsibility:** The platform serves purely as a **communication dispatcher**. Final testing (screening for HIV, Hepatitis, cross-matching) is physically performed by the licensed hospital blood bank.

2. **Digital Personal Data Protection (DPDP) Act 2023:**
   - Publicly exposing donors' personal phone numbers on websites violates privacy.
   - KuruthiThozhan tokenizes donor identity and encrypts location data at rest. Personal contact details are never exposed to the public internet.

---

## 5. Academic & Mini-Project Viability: 🟢 VERY HIGH

### Why KuruthiThozhan Excels in Project Evaluation:
1. **Architecture Distinction:**
   - Most student projects follow basic CRUD patterns. KuruthiThozhan uses **Hexagonal Architecture (Ports and Adapters)** and **Domain-Driven Design (DDD)**.
2. **Verification Rigor:**
   - Evaluators are accustomed to seeing simple unit tests. KuruthiThozhan features **Property-Based Testing (PBT)** using `fast-check`, proving that invariants hold across thousands of randomized inputs.
3. **The Live 2-Phone Demo:**
   - In the project viva, the team can demonstrate real-time emergency dispatch live across two smartphones in front of the examiners.
