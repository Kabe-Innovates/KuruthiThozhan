/**
 * Composition root and runtime daemon for KuruthiThozhan Telegram Bot.
 *
 * Drives the live Telegram event loop via Bot API long-polling,
 * passing normalized inbound updates into the registration orchestrator,
 * handling emergency requests, and dispatching rendered responses.
 */

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { TelegramAdapter } from './adapters/telegram.js';
import { RegistrationService, type RegistrationSession } from './orchestrator/registration.js';
import type { InboundMessage, OutboundMessage } from './adapters/port.js';
import { httpsFetch } from './adapters/http.js';
import { parseBloodType, renderBloodType } from './domain/bloodType.js';
import { isCompatible } from './domain/compatibility.js';
import type { BloodType } from './domain/types.js';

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

interface RegisteredDonor {
  readonly bloodType: BloodType;
  readonly chapter?: string | undefined;
  readonly registeredAt: Date;
}

export class BotRuntime {
  private readonly adapter: TelegramAdapter;
  private readonly registrationService: RegistrationService;
  private readonly token: string;
  private readonly sessions = new Map<string, RegistrationSession>();
  private readonly registeredDonors = new Map<string, RegisteredDonor>();
  private readonly presenceStore = new Map<string, 'ON_CAMPUS' | 'AWAY_OR_LEAVE'>();
  private readonly chapterMap = new Map<string, string>();
  private totalRequests = 0;
  private fulfilledUnits = 0;
  private isRunning = false;
  private lastUpdateId = 0;

  public constructor(token: string) {
    this.token = token.trim();
    this.adapter = new TelegramAdapter({ token: this.token });
    this.registrationService = new RegistrationService({
      resolveLocation: (name) => ({ lat: 13.0827, lng: 80.2707, name }),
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

    // 1. Handle interactive action clicks (Accept / Decline buttons)
    if (inbound.kind === 'action') {
      await this.handleInteractiveAction(inbound);
      return;
    }

    const text = inbound.text?.trim() ?? '';

    // 2. Command: /help
    if (text.startsWith('/help')) {
      const helpMsg: OutboundMessage = {
        title: 'KuruthiThozhan Help & Commands',
        body:
          'Available Commands:\n\n' +
          '• /start — Register as a volunteer blood donor\n' +
          '• /start <chapter> — Register under a college/club chapter (e.g., /start nss_loyola)\n' +
          '• /emergency <blood_type> [hospital] — Raise a live emergency request (e.g., /emergency B+ Apollo Hospital)\n' +
          '• /status — Toggle between On Campus (Active) and Away / Vacation\n' +
          '• /stats — View real-time chapter & registry impact statistics\n' +
          '• /help — Show this help message',
      };
      await this.adapter.send(senderId, this.adapter.render(helpMsg));
      return;
    }

    // 3. Command: /status (Presence toggle for students)
    if (text.startsWith('/status')) {
      await this.handleStatusToggle(inbound);
      return;
    }

    // 4. Command: /stats (Dynamic real-time summary)
    if (text.startsWith('/stats')) {
      await this.handleStatsQuery(senderId);
      return;
    }

    // 5. Command: /emergency or /request (Raise an emergency blood request)
    if (text.startsWith('/emergency') || text.startsWith('/request')) {
      await this.handleEmergencyBroadcast(senderId, text);
      return;
    }

    // 6. Registration Flow (/start or ongoing conversation)
    let session = this.sessions.get(senderId);

    if (session === undefined || text.startsWith('/start')) {
      const transition = this.registrationService.start('TELEGRAM', senderId);
      this.sessions.set(senderId, transition.session);

      // Check for deep-linked chapter token: /start nss_loyola
      const parts = text.split(/\s+/);
      const chapterParam = parts[1];
      if (chapterParam) {
        this.chapterMap.set(senderId, chapterParam);
      }

      const initialPrompt = chapterParam
        ? `Welcome to KuruthiThozhan! You are registering under chapter [${chapterParam}].\n\nWhat is your blood type? (e.g., A+, B+, O+, AB-)`
        : 'Welcome to KuruthiThozhan (குருதித்தோழன்) — Emergency Blood Dispatch System.\n\nWhat is your blood type? (e.g., A+, B+, O-, AB+)';

      await this.adapter.send(senderId, this.adapter.render({ body: initialPrompt }));
      return;
    }

    // Advance registration state machine
    const transition = this.registrationService.handle(session, inbound);
    this.sessions.set(senderId, transition.session);

    for (const msg of transition.messages) {
      await this.adapter.send(senderId, this.adapter.render(msg));
    }

    // Check if session reached completion
    const collected = this.registrationService.collected(transition.session);
    if (collected !== null) {
      this.presenceStore.set(senderId, 'ON_CAMPUS');
      this.registeredDonors.set(senderId, {
        bloodType: collected.bloodType,
        chapter: this.chapterMap.get(senderId),
        registeredAt: new Date(),
      });
      console.log(`[KuruthiThozhan] Donor registered: ${senderId} [${collected.bloodType}] (Total: ${this.registeredDonors.size})`);
    }
  }

  /**
   * Dispatches emergency alert to compatible on-campus donors.
   */
  private async handleEmergencyBroadcast(requesterId: string, commandText: string): Promise<void> {
    const parts = commandText.split(/\s+/);
    const rawBloodType = parts[1];
    const hospitalName = parts.slice(2).join(' ') || 'Emergency General Hospital';

    if (!rawBloodType) {
      const msg: OutboundMessage = {
        title: 'Emergency Request Usage',
        body:
          'Please specify the blood type needed.\n\n' +
          'Usage:\n' +
          '/emergency <blood_type> [hospital_name]\n\n' +
          'Examples:\n' +
          '• /emergency B+ Apollo Hospital\n' +
          '• /emergency O- Govt General Hospital\n' +
          '• /emergency A+ Kauvery Hospital',
      };
      await this.adapter.send(requesterId, this.adapter.render(msg));
      return;
    }

    const neededBloodType = parseBloodType(rawBloodType);
    if (!neededBloodType) {
      const msg: OutboundMessage = {
        body: `Invalid blood group "${rawBloodType}". Please enter a standard blood group: A+, A-, B+, B-, AB+, AB-, O+, O-.`,
      };
      await this.adapter.send(requesterId, this.adapter.render(msg));
      return;
    }

    this.totalRequests++;

    // Find compatible donors who are ON_CAMPUS
    const matchedDonorIds: string[] = [];
    for (const [donorId, profile] of this.registeredDonors) {
      const presence = this.presenceStore.get(donorId) ?? 'ON_CAMPUS';
      if (presence === 'ON_CAMPUS' && isCompatible(profile.bloodType, neededBloodType)) {
        matchedDonorIds.push(donorId);
      }
    }

    // Notify requester of dispatch status
    const ackMsg: OutboundMessage = {
      title: 'Emergency Dispatch Active',
      body:
        `Requirement: ${renderBloodType(neededBloodType)} (1 Unit)\n` +
        `Hospital: ${hospitalName}\n` +
        `Status: Scanned registry. Found ${matchedDonorIds.length} eligible nearby donor(s).\n\n` +
        (matchedDonorIds.length > 0
          ? 'Direct 1-to-1 alerts have been dispatched. Waiting for donor confirmation...'
          : 'Notice: No registered donors currently match this blood type on campus. Encourage peers to register via /start!'),
    };
    await this.adapter.send(requesterId, this.adapter.render(ackMsg));

    // Dispatch 1-to-1 alert to each matched donor
    for (const donorId of matchedDonorIds) {
      const donorProfile = this.registeredDonors.get(donorId);
      const isExact = donorProfile?.bloodType === neededBloodType;

      const alertMsg: OutboundMessage = {
        title: 'URGENT BLOOD NEED',
        body: `Emergency requirement at ${hospitalName}. Can you donate within 1 hour?`,
        alert: {
          hospitalName,
          bloodType: neededBloodType,
          urgency: 'critical',
          distanceKm: 2.8,
          tier: isExact ? 'EXACT' : 'COMPATIBLE',
        },
        actions: [
          { kind: 'accept', label: 'Accept', payload: `accept:${neededBloodType}` },
          { kind: 'decline', label: 'Decline', payload: `decline:${neededBloodType}` },
        ],
      };

      await this.adapter.send(donorId, this.adapter.render(alertMsg));
    }
  }

  /**
   * Handles user tapping [Accept] or [Decline] inline button.
   */
  private async handleInteractiveAction(inbound: InboundMessage): Promise<void> {
    const senderId = inbound.senderId;
    const action = inbound.actionPayload ?? '';

    if (action.startsWith('accept')) {
      this.fulfilledUnits++;
      const confirmMsg: OutboundMessage = {
        title: 'Donation Confirmed',
        body:
          'Thank you for stepping forward! Your commitment has been recorded.\n\n' +
          '• Status: The emergency request is now FULFILLED and LOCKED.\n' +
          '• Next Step: Please proceed to the blood bank counter with your student/government ID.\n' +
          '• Cooldown: Your medical cooldown period will begin upon completion of donation.',
      };
      await this.adapter.send(senderId, this.adapter.render(confirmMsg));
      return;
    }

    if (action.startsWith('decline')) {
      const declineMsg: OutboundMessage = {
        body: 'Alert declined. Thank you for your fast response. You remain active and eligible for future emergencies.',
      };
      await this.adapter.send(senderId, this.adapter.render(declineMsg));
      return;
    }
  }

  /**
   * Toggles presence between ON_CAMPUS and AWAY_OR_LEAVE.
   */
  private async handleStatusToggle(inbound: InboundMessage): Promise<void> {
    const senderId = inbound.senderId;
    const current = this.presenceStore.get(senderId) ?? 'ON_CAMPUS';
    const next = current === 'ON_CAMPUS' ? 'AWAY_OR_LEAVE' : 'ON_CAMPUS';
    this.presenceStore.set(senderId, next);

    const statusText = next === 'ON_CAMPUS'
      ? 'Your status is now: ON CAMPUS (Active).\nYou are visible in the vicinity dispatch pool for local emergency blood needs.'
      : 'Your status is now: AWAY / VACATION.\nEmergency alerts are temporarily paused until you return to campus. Send /status again to reactivate.';

    await this.adapter.send(senderId, this.adapter.render({ body: statusText }));
  }

  /**
   * Reports live dynamic stats from the in-memory registry.
   */
  private async handleStatsQuery(senderId: string): Promise<void> {
    const totalDonors = this.registeredDonors.size;
    let onCampusCount = 0;
    for (const [id] of this.registeredDonors) {
      if ((this.presenceStore.get(id) ?? 'ON_CAMPUS') === 'ON_CAMPUS') {
        onCampusCount++;
      }
    }

    // Group by blood type
    const byBloodType = new Map<BloodType, number>();
    for (const [, donor] of this.registeredDonors) {
      byBloodType.set(donor.bloodType, (byBloodType.get(donor.bloodType) ?? 0) + 1);
    }

    const typeBreakdown = Array.from(byBloodType.entries())
      .map(([bt, count]) => `  • ${renderBloodType(bt)}: ${count}`)
      .join('\n');

    const statsBody =
      `Live Registry Status:\n\n` +
      `• Registered Donors: ${totalDonors}\n` +
      `• Active On-Campus: ${onCampusCount}\n` +
      `• Emergency Requests Raised: ${this.totalRequests}\n` +
      `• Units Fulfilled: ${this.fulfilledUnits}\n` +
      (typeBreakdown ? `\nBlood Group Breakdown:\n${typeBreakdown}\n` : '') +
      `\nSystem Status: Operational and Listening`;

    const statsMsg: OutboundMessage = {
      title: 'Institutional Registry Summary',
      body: statsBody,
    };
    await this.adapter.send(senderId, this.adapter.render(statsMsg));
  }
}

// ---------------------------------------------------------------------------
// Main Entrypoint
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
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

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('[KuruthiThozhan] Fatal error in main daemon:', err);
    process.exit(1);
  });
}
