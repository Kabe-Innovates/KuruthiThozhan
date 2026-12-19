# Conversational Flows and Commands

All flows run through `ConversationOrchestrator` (`src/orchestrator/orchestrator.ts`) behind the platform-agnostic `PlatformAdapter` port. Idle conversation sessions expire after **15 minutes**, discarding partial input.

## Command Reference

| Command | Who | Description |
| :--- | :--- | :--- |
| `/start [chapter]` | Anyone | Onboard as a donor (optional chapter deep-link) or view update options if already registered. |
| `/request` (alias `/emergency`) | Anyone | Start a guided emergency blood request. |
| `/status` | Donor | Set `available` or start a cooldown (`7`, `30`, `60`, `90 (donated)` days, or custom `1–90` days). |
| `/profile` | Donor | View profile summary and update blood type, GPS location, or availability. |
| `/close` | Requester / Coordinator | Close an active request and notify accepted donors. |
| `/stats` | Anyone / Coordinator | Show live SQLite registry metrics (chapter-scoped for chapter coordinators). |
| `/delete` | Donor | Explicitly confirm permanent deletion of profile and linked records. |
| `/myid` | Anyone | Display the caller's numeric platform chat ID (for coordinator configuration). |
| `/cancel` | Anyone | Cancel the current multi-step prompt. |
| `/help` | Anyone | List available commands. |

## 1. Donor Onboarding (`/start [chapter]`)

1. **1-tap Contact share** (`request_contact` reply keyboard): phone is hashed immediately and checked for cross-platform unification.
2. **Blood type**: case-insensitive validation against the 8 ABO/Rh types (max 3 attempts).
3. **GPS location (mandatory)**: shared GPS pin only (`request_location` reply keyboard). Text inputs are rejected to avoid geocoding mismatches.
4. **Explicit consent**: `Yes` / `No` inline buttons.

Already-registered accounts route directly to update options. Registering from a second platform with the same phone hash links the new platform account to the existing donor profile.

## 2. Emergency Request (`/request`)

1. **Hospital**: inline dropdown loaded from `seed.json` (carries exact coordinates).
2. **Blood type**: 8 inline buttons or text.
3. **Units needed**: integer `1–20` (quick buttons `1`, `2`, `3` or typed).
4. **Urgency**: `Critical`, `Urgent`, or `Routine`.
5. **Requester GPS pin (mandatory)**: plain text rejected; used for non-hospital spam-cluster detection.
6. **Patient name / ward**: internal reference for soft deduplication only; never sent to donors.
7. **Callback contact number**: 1-tap contact share or typed 7–15 digits; shown to coordinators and accepting donors (formatted as `+91...` for 1-tap dialing).
8. **Optional requisition slip photo** (unverified public requesters only): photo upload or `Skip photo`.

## 3. Trust, Deduplication, and Coordinator Approval

- **Verified coordinators** dispatch immediately unless flagged as a potential duplicate patient request.
- **Unverified requesters** and **flagged requests** enter `PENDING_APPROVAL` and are forwarded to all active coordinators with:
  - Request details, internal `patient_ref`, requester pin, optional slip photo, and any flag reason.
  - **`📞 Call / WhatsApp +91...`** URL button (`https://wa.me/<digits>`), **`Approve & Dispatch`**, and **`Reject`**.
  - *(Telegram forbids `tel:` URLs on inline buttons, so numbers are formatted with `+` in text for native 1-tap dialing.)*
- **Soft patient dedup (`src/services/dedup.ts`):** flags matching `(hospitalId, bloodType, normalized patientRef)` within 24 hours.
- **Non-hospital location spam check:** flags requests from the same non-hospital location cluster (`200 m`, `24h`). Requests originating near a known hospital coordinate are exempt.

## 4. Tiered Dispatch and Donor Response

- **Matching:** ABO/Rh compatible, `status === 'available'`, not committed to another active request, **requester excluded from self-alert**, within search radius of the **hospital** (`10 km` default).
- **Tiering:** `EXACT` blood type alerts go first. After **15 minutes** unfilled, `COMPATIBLE` tier opens; subsequent 15-minute ticks expand radius by `+5 km` up to `50 km`.
- **Rate limit:** maximum **3 alerts per donor per rolling 24h window**. Dispatch replies display `(N skipped: 24h alert cap)` when donors are skipped.
- **Alert actions:**
  - **`Accept`**: displays hospital name, address, and dialable requester contact; prompts **ETA (minutes)**; then prompts **contact-share consent** (`📱 Share my phone number` / `🔒 Keep private`). Does **not** start cooldown automatically.
  - **`Decline`**: records decline; donor stays eligible.
  - **`Report not legitimate`**: records legitimacy report (`3` in 30d = review flag, `5` distinct donors in 7d = auto-suspend hospital).
  - **`Set cooldown (max 3 months)`**: declines the alert and offers `7`, `30`, `60`, `90 (donated)` days, or custom `1–90` days (no permanent `unavailable` toggle; auto-resets to `available`).
- **Donation confirmation & `STANDBY`:** when `accepted >= unitsNeeded`, the request enters `STANDBY` (pauses alerts instead of locking `FULFILLED`) and notifies unresponded donors. The requester's **"Donor en route"** notification includes **`🩸 Donor donated`** (starts 90-day India NBTC cooldown; marks `FULFILLED` once confirmed = `unitsNeeded`), **`🔄 Not donated / Still need`** (reopens `STANDBY → OPEN`/`PARTIALLY_FULFILLED` and re-dispatches), and **`✅ Arranged — Close`**.
- **Follow-up & auto-expiry:** silent `STANDBY` requests ping the requester at `ETA + 30 min` (or `1h` if no ETA) with `Reopen` / `Close` buttons. Unanswered alerts expire after **15 minutes**; silent non-terminal requests auto-expire after **24 hours**. Late taps receive an already-fulfilled/closed reply.
- **Escalation:** unfulfilled requests emit a **1-hour** progress update and a **2-hour** escalation notice.
