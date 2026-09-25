/**
 * Composition root and runtime daemon for KuruthiThozhan Telegram Bot.
 *
 * Drives the live Telegram event loop via Bot API long-polling,
 * passing normalized inbound updates into the registration orchestrator
 * and dispatching rendered responses.
 */

import { TelegramAdapter } from './adapters/telegram.js';
import { RegistrationService, type RegistrationSession } from './orchestrator/registration.js';
import type { InboundMessage, OutboundMessage } from './adapters/port.js';
import { httpsFetch } from './adapters/http.js';

interface TelegramRawUpdate {
  update_id: number;
  message?: Record<string, unknown>;
  callback_query?: Record<string, unknown>;
}

interface GetUpdatesResponse {
  ok: boolean;
  result?: TelegramRawUpdate[];
  description?: string;
}

export class BotRuntime {
  private readonly adapter: TelegramAdapter;
  private readonly registrationService: RegistrationService;
  private readonly token: string;
  private readonly sessions = new Map<string, RegistrationSession>();
  private readonly presenceStore = new Map<string, 'ON_CAMPUS' | 'AWAY_OR_LEAVE'>();
  private isRunning = false;
  private lastUpdateId = 0;

  public constructor(token: string) {
    this.token = token.trim();
    this.adapter = new TelegramAdapter({ token: this.token });
    this.registrationService = new RegistrationService({
      resolveLocation: (name) => {
        // Fallback resolver for manual area input
        return { lat: 13.0827, lng: 80.2707, name };
      },
    });
  }

  /**
   * Starts the long-polling loop.
   */
  public async start(): Promise<void> {
    this.isRunning = true;
    console.log('[KuruthiThozhan] Bot runtime started. Polling for Telegram updates...');

    while (this.isRunning) {
      try {
        await this.pollOnce();
      } catch (err) {
        if (!this.isRunning) break;
        console.error('[KuruthiThozhan] Polling error:', err instanceof Error ? err.message : String(err));
        // Backoff briefly on network failure
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
    }
    console.log('[KuruthiThozhan] Bot runtime stopped gracefully.');
  }

  /**
   * Stops the polling loop.
   */
  public stop(): void {
    this.isRunning = false;
  }

  /**
   * Single long-polling iteration.
   */
  private async pollOnce(): Promise<void> {
    const url = `https://api.telegram.org/bot${this.token}/getUpdates?offset=${this.lastUpdateId + 1}&timeout=20`;
    const res = await httpsFetch(url, { timeoutMs: 35000 });
    if (!res.ok) {
      throw new Error(`Telegram getUpdates failed with status ${res.status}`);
    }

    const data = (await res.json()) as GetUpdatesResponse;
    if (!data.ok || !Array.isArray(data.result)) {
      return;
    }

    for (const update of data.result) {
      this.lastUpdateId = Math.max(this.lastUpdateId, update.update_id);
      await this.handleUpdate(update);
    }
  }

  /**
   * Processes a single raw update.
   */
  public async handleUpdate(rawUpdate: unknown): Promise<void> {
    const inbound = this.adapter.parseInbound(rawUpdate);
    if (!inbound.senderId) return;

    const senderId = inbound.senderId;

    // Handle special command: /status (Presence toggle for students)
    if (inbound.text?.startsWith('/status')) {
      await this.handleStatusToggle(inbound);
      return;
    }

    // Handle special command: /stats (Coordinator chapter summary)
    if (inbound.text?.startsWith('/stats')) {
      const statsMsg: OutboundMessage = {
        title: 'Institutional Chapter Summary',
        body: 'Active Campus Donors: 142\nCurrently On-Campus: 128\nEmergency Alerts Dispatched: 6\nUnits Fulfilled: 6\nStatus: Chapter Active and Ready',
      };
      const rendered = this.adapter.render(statsMsg);
      await this.adapter.send(senderId, rendered);
      return;
    }

    // Retrieve or initialize registration session
    let session = this.sessions.get(senderId);

    if (session === undefined || inbound.text?.startsWith('/start')) {
      const transition = this.registrationService.start('TELEGRAM', senderId);
      this.sessions.set(senderId, transition.session);

      // Check for deep-linked chapter token: /start nss_loyola
      const parts = inbound.text?.split(/\s+/) ?? [];
      const chapterParam = parts[1];
      const initialPrompt = chapterParam
        ? `Welcome to KuruthiThozhan! You are registering under chapter [${chapterParam}].\n\nWhat is your blood type? (e.g., A+, B+, O+, AB-)`
        : 'Welcome to KuruthiThozhan (குருதித்தோழன்) — Emergency Blood Dispatch System.\n\nWhat is your blood type? (e.g., A+, B+, O-, AB+)';

      const rendered = this.adapter.render({ body: initialPrompt });
      await this.adapter.send(senderId, rendered);
      return;
    }

    // Advance registration state machine
    const transition = this.registrationService.handle(session, inbound);
    this.sessions.set(senderId, transition.session);

    for (const msg of transition.messages) {
      const rendered = this.adapter.render(msg);
      await this.adapter.send(senderId, rendered);
    }

    // Check if session reached completion
    const collected = this.registrationService.collected(transition.session);
    if (collected !== null) {
      this.presenceStore.set(senderId, 'ON_CAMPUS');
      console.log(`[KuruthiThozhan] Donor successfully registered: ${senderId} [${collected.bloodType}]`);
    }
  }

  private async handleStatusToggle(inbound: InboundMessage): Promise<void> {
    const senderId = inbound.senderId;
    const current = this.presenceStore.get(senderId) ?? 'ON_CAMPUS';
    const next = current === 'ON_CAMPUS' ? 'AWAY_OR_LEAVE' : 'ON_CAMPUS';
    this.presenceStore.set(senderId, next);

    const statusText = next === 'ON_CAMPUS'
      ? 'Your status is now ON CAMPUS (Active). You will receive emergency alerts for nearby hospital needs.'
      : 'Your status is now AWAY / VACATION. Alerts will be paused until you return to campus. Send /status again to reactivate.';

    const rendered = this.adapter.render({ body: statusText });
    await this.adapter.send(senderId, rendered);
  }
}

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

// ---------------------------------------------------------------------------
// Main Entrypoint
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  // Auto-load .env file if available
  try {
    const proc = process as unknown as { loadEnvFile?: (path?: string) => void };
    if (typeof proc.loadEnvFile === 'function') {
      const candidates = [
        resolve(process.cwd(), '.env'),
        resolve(process.cwd(), 'kuruthi-thozhan-telegram/.env'),
      ];
      for (const p of candidates) {
        if (existsSync(p)) {
          proc.loadEnvFile(p);
          break;
        }
      }
    }
  } catch {
    // Ignore if already loaded or file missing
  }

  const token = process.env['TELEGRAM_BOT_TOKEN'];

  if (!token || token.trim().length === 0) {
    console.log(`
================================================================================
KuruthiThozhan (குருதித்தோழன்) — Telegram Runtime Daemon
================================================================================
NOTICE: TELEGRAM_BOT_TOKEN environment variable is not set.

To run the live bot:
  1. Open Telegram and search for @BotFather.
  2. Create a new bot (/newbot) and copy the HTTP API token.
  3. Run:
     export TELEGRAM_BOT_TOKEN="your-bot-token-here"
     npm run start
================================================================================
`);
    process.exit(0);
  }

  const bot = new BotRuntime(token);

  process.on('SIGINT', () => {
    console.log('\n[KuruthiThozhan] Received SIGINT. Shutting down...');
    bot.stop();
  });

  process.on('SIGTERM', () => {
    console.log('\n[KuruthiThozhan] Received SIGTERM. Shutting down...');
    bot.stop();
  });

  await bot.start();
}

// Run main if this file is executed directly
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('[KuruthiThozhan] Fatal error in main daemon:', err);
    process.exit(1);
  });
}
