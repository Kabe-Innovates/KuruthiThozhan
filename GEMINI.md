# KuruthiThozhan — Gemini Context

@./AGENTS.md

## Working Preferences

- Keep responses concise and evidence-backed; cite exact `file:line` paths for findings.
- Respect locked product decisions in `AGENTS.md` (GPS-only, cooldown-only 1–90 days, no permanent `unavailable` toggle, consent-first transient contact sharing, confirm-before-cooldown).
- Never modify `src/domain/` to import from `adapters/`, `storage/`, `ports/`, or Node I/O; keep imports flowing inward toward `src/domain/` and `src/ports/`.
- Do not change `STANDBY` vs `FULFILLED` auto-lock or wire `hospitalVerification.ts` without confirming with the user first.
- Verify edits with:
  ```bash
  npm run typecheck --workspace=kuruthi-thozhan-telegram && npm run build --workspace=kuruthi-thozhan-telegram && npm test --workspace=kuruthi-thozhan-telegram
  ```
- Remember Telegram API constraints: `request_contact` / `request_location` work only on bottom `ReplyKeyboardMarkup`; `tel:` URLs are rejected on inline buttons; `sendPhoto` captions max 1024 chars; `callback_data` max 64 UTF-8 bytes.
- Never inspect, log, or commit `.env` secrets or local SQLite database contents containing real user data.
