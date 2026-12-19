# Setup and Operations

## Prerequisites

- Node.js `>= 18.0.0` (verified on `v22.23.2`)
- npm `>= 9.0.0`
- A Telegram Bot token from `@BotFather`

## Installation

```bash
npm install
npm run build --workspace=kuruthi-thozhan-telegram
```

## Environment Variables (`kuruthi-thozhan-telegram/.env`)

Copy `kuruthi-thozhan-telegram/.env.example` to `.env`:

| Variable | Required | Description |
| :--- | :--- | :--- |
| `TELEGRAM_BOT_TOKEN` | Yes | BotFather HTTP API token. |
| `ADMIN_TELEGRAM_IDS` | Recommended | Comma-separated **numeric** Telegram chat IDs (use `/myid` to find yours). |
| `COORDINATOR_TELEGRAM_IDS` | Optional | Additional comma-separated **numeric** coordinator chat IDs. |
| `DB_PATH` | Optional | SQLite file path (default `./data/kuruthi-thozhan.db`). |
| `SEED_FILE` | Optional | Path to seed JSON file (default `./seed.json`). |
| `PHONE_HASH_SALT` | Yes (prod) | Fixed secret salt for SHA-256 phone hashing (keep stable for cross-platform unification). |
| `LOCATION_ENC_KEY` | Yes (prod) | Fixed 64-hex-char (32-byte) AES-256-GCM key so encrypted donor locations remain decryptable after restart. |
| `WHATSAPP_API_TOKEN` | Phase 2 | Meta Cloud API system user token. |
| `WHATSAPP_PHONE_NUMBER_ID` | Phase 2 | Meta WhatsApp Phone Number ID. |

Generate secrets once:

```bash
node -e "const c=require('crypto'); console.log('PHONE_HASH_SALT='+c.randomBytes(16).toString('hex')); console.log('LOCATION_ENC_KEY='+c.randomBytes(32).toString('hex'));"
```

## Seed Data (`kuruthi-thozhan-telegram/seed.json`)

Defines initial hospitals (with exact `lat`/`lng`), optional chapters, and coordinators. Re-applied safely on every startup (`ON CONFLICT ... DO UPDATE`).

```json
{
  "hospitals": [
    {
      "id": "hosp-college",
      "name": "Campus Medical Centre",
      "registrationNumber": "TN-10001",
      "address": "Saveetha Campus",
      "phone": "+91-44-0000-0001",
      "email": "bloodbank@campus.example",
      "lat": 13.0265,
      "lng": 80.0159
    }
  ],
  "chapters": [
    {
      "id": "nss_campus",
      "name": "Campus NSS Unit",
      "lat": 13.0265,
      "lng": 80.0159,
      "locationName": "Saveetha Campus"
    }
  ],
  "coordinators": []
}
```

## Running and Testing

```bash
# Start live Telegram long-polling daemon
npm run start --workspace=kuruthi-thozhan-telegram

# Typecheck, build, and run all unit, property-based, and e2e tests
npm run typecheck --workspace=kuruthi-thozhan-telegram
npm run build --workspace=kuruthi-thozhan-telegram
npm test --workspace=kuruthi-thozhan-telegram
```

## Operational and Troubleshooting Notes

- **Blank `Polling error:` or `ENETUNREACH` on IPv6-only / mobile networks:** `src/adapters/http.ts` uses Node's default Happy Eyeballs (`autoSelectFamily`) with `autoSelectFamilyAttemptTimeout: 3000` so both IPv4-only and high-RTT IPv6 networks connect cleanly.
- **`Bad Request: chat not found`:** Telegram Bot API accepts only numeric chat IDs, not `@usernames`. Send `/myid` to the bot to retrieve the numeric ID.
- **No inline button for Share Phone / Share GPS:** Telegram permits `request_contact` and `request_location` only on `ReplyKeyboardMarkup` (bottom keyboard bar), never on inline bubble buttons.
- **No `tel:` inline button:** Telegram rejects `tel:` URLs on inline buttons. Numbers are formatted as `+91...` in text (auto-linked to the dialer) plus an `https://wa.me/<digits>` button on approval messages.
- **`0` donors alerted even though donors are available:** Check whether test donors hit the **3 alerts / 24h cap** (now shown directly in dispatch replies as `(N skipped: 24h alert cap)`), or whether the donor pin is more than `10 km` from the selected **hospital** coordinates.
- **Resetting test alerts without deleting donor profiles:**
  ```bash
  node -e "const DB=require('better-sqlite3'); const db=new DB('kuruthi-thozhan-telegram/data/kuruthi-thozhan.db'); db.prepare('DELETE FROM alerts').run(); db.prepare('DELETE FROM interactions').run(); db.close();"
  ```
