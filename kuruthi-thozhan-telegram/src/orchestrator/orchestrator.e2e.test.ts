import { describe, expect, it, afterEach } from 'vitest';
import type {
  OutboundMessage,
  PlatformAdapter,
  PlatformId,
  PlatformPayload,
} from '../adapters/port.js';
import { TelegramAdapter } from '../adapters/telegram.js';
import { WhatsAppAdapter } from '../adapters/whatsapp.js';
import type { Platform } from '../domain/types.js';
import { InMemoryKeyProvider } from '../services/privacy.js';
import { applySeedConfig } from '../storage/seed.js';
import { openSqliteStorage } from '../storage/sqlite.js';
import type { StorageRepositories } from '../storage/repositories.js';
import { ConversationOrchestrator } from './orchestrator.js';

interface SentRecord {
  platform: Platform;
  recipient: PlatformId;
  msg: OutboundMessage;
  payload: PlatformPayload;
}

function createHarness() {
  let currentNow = new Date('2026-12-19T10:00:00Z');
  const sent: SentRecord[] = [];
  const storage = openSqliteStorage(':memory:');

  applySeedConfig(storage, {
    hospitals: [
      {
        id: 'hosp-campus',
        name: 'Campus Medical Centre',
        registrationNumber: 'TN-10001',
        address: 'Main Campus Block A',
        phone: '+91-44-0000-0001',
        email: 'bloodbank@campus.example',
        lat: 13.0827,
        lng: 80.2707,
      },
    ],
    chapters: [
      {
        id: 'nss_campus',
        name: 'Campus NSS Unit',
        lat: 13.0827,
        lng: 80.2707,
        locationName: 'Main Campus',
      },
    ],
    coordinators: [
      {
        platform: 'TELEGRAM',
        platformId: 'coord-1',
        name: 'NSS Lead',
        chapterId: 'nss_campus',
      },
    ],
  });

  const tgAdapter = new TelegramAdapter({
    sendFn: async (_method, params) => {
      // Captured in wrapper below
      void params;
      return { ok: true };
    },
  });
  const waAdapter = new WhatsAppAdapter({
    sendFn: async () => ({ ok: true }),
  });

  function wrap(adapter: PlatformAdapter): PlatformAdapter {
    return {
      platform: adapter.platform,
      parseInbound: (raw) => adapter.parseInbound(raw),
      render: (msg) => adapter.render(msg),
      supportsQuickReplies: () => adapter.supportsQuickReplies(),
      async send(recipient, payload) {
        sent.push({
          platform: adapter.platform,
          recipient,
          msg: payload.source,
          payload,
        });
        return adapter.send(recipient, payload);
      },
    };
  }

  const adapters = new Map<Platform, PlatformAdapter>([
    ['TELEGRAM', wrap(tgAdapter)],
    ['WHATSAPP', wrap(waAdapter)],
  ]);

  const keyProvider = new InMemoryKeyProvider();
  keyProvider.generate('test-key');

  const orchestrator = new ConversationOrchestrator({
    storage,
    adapters,
    keyProvider,
    keyRef: 'test-key',
    phoneHashSalt: 'test-salt',
    now: () => currentNow,
    retrySleep: async () => {},
  });

  async function registerDonor(
    platform: Platform,
    senderId: string,
    phone: string,
    bloodTypeText: string,
    lat: number,
    lng: number,
    chapter?: string,
  ) {
    await orchestrator.handle({
      platform,
      senderId,
      kind: 'text',
      text: chapter !== undefined ? `/start ${chapter}` : '/start',
      timestamp: currentNow,
    });
    await orchestrator.handle({
      platform,
      senderId,
      kind: 'contact',
      contactPhone: phone,
      timestamp: currentNow,
    });
    await orchestrator.handle({
      platform,
      senderId,
      kind: 'text',
      text: bloodTypeText,
      timestamp: currentNow,
    });
    await orchestrator.handle({
      platform,
      senderId,
      kind: 'location',
      location: { lat, lng },
      timestamp: currentNow,
    });
    await orchestrator.handle({
      platform,
      senderId,
      kind: 'action',
      actionPayload: 'consent:yes',
      timestamp: currentNow,
    });
  }

  function advanceMinutes(mins: number) {
    currentNow = new Date(currentNow.getTime() + mins * 60 * 1000);
  }

  function advanceDays(days: number) {
    currentNow = new Date(currentNow.getTime() + days * 24 * 60 * 60 * 1000);
  }

  return {
    storage,
    sent,
    orchestrator,
    registerDonor,
    advanceMinutes,
    advanceDays,
    getNow: () => currentNow,
  };
}

describe('ConversationOrchestrator end-to-end flows', () => {
  const cleanups: StorageRepositories[] = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.close();
    }
  });

  it('registers donors with hashed phone and encrypted location, and unifies cross-platform accounts', async () => {
    const h = createHarness();
    cleanups.push(h.storage);

    await h.registerDonor(
      'TELEGRAM',
      'tg-donor-1',
      '+91 98765 43210',
      'B+',
      13.083,
      80.271,
      'nss_campus',
    );

    const donors = h.storage.donors.listAll();
    expect(donors).toHaveLength(1);
    const d = donors[0]!;
    expect(d.bloodType).toBe('B_POS');
    expect(d.chapterId).toBe('nss_campus');
    expect(d.phoneHash).not.toContain('98765');
    expect(d.location.ciphertext).not.toContain('13.083');

    // Same donor registers on WhatsApp with same phone -> unifies cleanly.
    await h.registerDonor(
      'WHATSAPP',
      '919876543210',
      '+919876543210',
      'B+',
      13.083,
      80.271,
    );
    expect(h.storage.donors.listAll()).toHaveLength(1);
    expect(h.storage.donors.listPlatformAccounts(d.id)).toHaveLength(2);
  });

  it('dispatches exact tier immediately for coordinators, withholds compatible until 15 min, collects ETA, auto-locks, and handles late accept', async () => {
    const h = createHarness();
    cleanups.push(h.storage);

    await h.registerDonor('TELEGRAM', 'd-bpos-1', '+919000000001', 'B+', 13.083, 80.271);
    await h.registerDonor('TELEGRAM', 'd-bpos-2', '+919000000002', 'B+', 13.084, 80.272);
    await h.registerDonor('TELEGRAM', 'd-oneg', '+919000000003', 'O-', 13.083, 80.271);
    h.sent.length = 0;

    // Coordinator initiates request for 1 unit of B+.
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'text', text: '/request', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'action', actionPayload: 'req_hosp:hosp-campus', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'action', actionPayload: 'req_bt:B_POS', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'action', actionPayload: 'req_units:1', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'action', actionPayload: 'req_urg:critical', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'location', location: { lat: 13.0827, lng: 80.2707 }, timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'text', text: 'Ward 3 Patient Arun', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'contact', contactPhone: '+919888877777', timestamp: h.getNow() });

    // Only the two EXACT B+ donors are alerted initially; O- (COMPATIBLE) is withheld.
    const alertRecipients = h.sent
      .filter((s) => s.msg.alert !== undefined)
      .map((s) => s.recipient);
    expect(alertRecipients).toContain('d-bpos-1');
    expect(alertRecipients).toContain('d-bpos-2');
    expect(alertRecipients).not.toContain('d-oneg');

    // Patient ref must never leak into donor alert messages.
    for (const a of h.sent.filter((s) => s.msg.alert !== undefined)) {
      expect(a.msg.body).not.toContain('Arun');
      expect(a.msg.body).not.toContain('Ward 3');
    }

    const req = h.storage.requests.listAll()[0]!;
    expect(req.status).toBe('OPEN');

    const donor1Alert = h.sent.find((s) => s.recipient === 'd-bpos-1' && s.msg.alert !== undefined)!;
    const acceptPayload1 = donor1Alert.msg.actions!.find((a) => a.kind === 'accept')!.payload;
    const donor2Alert = h.sent.find((s) => s.recipient === 'd-bpos-2' && s.msg.alert !== undefined)!;
    const acceptPayload2 = donor2Alert.msg.actions!.find((a) => a.kind === 'accept')!.payload;

    // Donor 1 accepts -> sees requester contact, sends ETA -> consents to share phone.
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'd-bpos-1', kind: 'action', actionPayload: acceptPayload1, timestamp: h.getNow() });
    expect(h.storage.requests.findById(req.id)?.status).toBe('FULFILLED');
    const acceptMsg1 = h.sent.find((s) => s.recipient === 'd-bpos-1' && s.msg.title === 'Thank you for accepting!');
    expect(acceptMsg1?.msg.body).toContain('+919888877777');

    // Donor 1 sends ETA -> prompted for contact share consent.
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'd-bpos-1', kind: 'text', text: '25', timestamp: h.getNow() });
    expect(h.sent.filter((s) => s.recipient === 'd-bpos-1').at(-1)?.msg.inputRequest).toBe('contact_or_skip');

    // Donor 1 consents to share phone number -> requester gets ETA + donor contact (no coordinates).
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'd-bpos-1', kind: 'contact', contactPhone: '+919111122222', timestamp: h.getNow() });
    const etaMsg = h.sent.find((s) => s.recipient === 'coord-1' && s.msg.title === 'Donor en route');
    expect(etaMsg).toBeDefined();
    expect(etaMsg!.msg.body).toContain('25 minutes');
    expect(etaMsg!.msg.body).toContain('+919111122222');
    expect(etaMsg!.msg.body).not.toContain('13.083');

    // Accepting alone does NOT start cooldown until donation is confirmed.
    const donor1RecordBefore = h.storage.donors.findByPlatformAccount('TELEGRAM', 'd-bpos-1')!;
    expect(donor1RecordBefore.status).toBe('available');

    // Requester taps "Confirm Donation" -> starts 56-day cooldown and notifies donor.
    const confirmPayload = etaMsg!.msg.actions!.find((a) => a.payload.startsWith('donate_confirm:'))!.payload;
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'action', actionPayload: confirmPayload, timestamp: h.getNow() });
    const donor1RecordAfter = h.storage.donors.findByPlatformAccount('TELEGRAM', 'd-bpos-1')!;
    expect(donor1RecordAfter.status).toBe('cooldown');
    expect(donor1RecordAfter.cooldownEndDate).toBeDefined();
    expect(h.sent.some((s) => s.recipient === 'd-bpos-1' && s.msg.title === 'Thank you for donating!')).toBe(true);

    // Donor 2 taps Accept late -> gets already fulfilled reply.
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'd-bpos-2', kind: 'action', actionPayload: acceptPayload2, timestamp: h.getNow() });
    const lateReply = h.sent.filter((s) => s.recipient === 'd-bpos-2').at(-1)!;
    expect(lateReply.msg.body.toLowerCase()).toContain('fulfilled');
  });

  it('routes public requests with optional slip photo to coordinator and flags duplicate patient & non-hospital spam', async () => {
    const h = createHarness();
    cleanups.push(h.storage);

    await h.registerDonor('TELEGRAM', 'd-opos', '+919000000010', 'O+', 13.083, 80.271);
    h.sent.length = 0;

    // Public requester submits request with slip photo from a non-hospital home location.
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'pub-1', kind: 'text', text: '/request', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'pub-1', kind: 'action', actionPayload: 'req_hosp:hosp-campus', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'pub-1', kind: 'action', actionPayload: 'req_bt:O_POS', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'pub-1', kind: 'action', actionPayload: 'req_units:1', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'pub-1', kind: 'action', actionPayload: 'req_urg:urgent', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'pub-1', kind: 'location', location: { lat: 13.0500, lng: 80.2200 }, timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'pub-1', kind: 'text', text: 'Ward 5 Meena', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'pub-1', kind: 'text', text: '+919777766666', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'pub-1', kind: 'photo', photoFileId: 'slip-file-123', timestamp: h.getNow() });

    const req1 = h.storage.requests.listAll()[0]!;
    expect(req1.status).toBe('PENDING_APPROVAL');
    expect(req1.slipPhotoFileId).toBe('slip-file-123');
    const approvalMsg = h.sent.find((s) => s.recipient === 'coord-1' && s.msg.photoFileId === 'slip-file-123');
    expect(approvalMsg).toBeDefined();
    expect(approvalMsg!.msg.body).toContain('+919777766666');

    // Second request from SAME non-hospital location AND SAME patient -> flagged for both!
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'pub-2', kind: 'text', text: '/request', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'pub-2', kind: 'action', actionPayload: 'req_hosp:hosp-campus', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'pub-2', kind: 'action', actionPayload: 'req_bt:O_POS', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'pub-2', kind: 'action', actionPayload: 'req_units:1', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'pub-2', kind: 'action', actionPayload: 'req_urg:urgent', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'pub-2', kind: 'location', location: { lat: 13.0501, lng: 80.2201 }, timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'pub-2', kind: 'text', text: 'Ward 5 Meena', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'pub-2', kind: 'text', text: '+919666655555', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'pub-2', kind: 'action', actionPayload: 'req_slip:skip', timestamp: h.getNow() });

    const req2 = h.storage.requests.listAll().find((r) => r.id !== req1.id)!;
    expect(req2.flaggedReason).toContain('duplicate');
    expect(req2.flaggedReason).toContain('non-hospital');

    // Coordinator approves req1 -> dispatches to d-opos.
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'action', actionPayload: `coord:approve:${req1.id}`, timestamp: h.getNow() });
    expect(h.storage.requests.findById(req1.id)?.status).toBe('OPEN');
    expect(h.sent.some((s) => s.recipient === 'd-opos' && s.msg.alert !== undefined)).toBe(true);
  });

  it('supports compatible-tier expansion after 15 min, personal X-day cooldown with auto-expiry, and /delete purge', async () => {
    const h = createHarness();
    cleanups.push(h.storage);

    await h.registerDonor('TELEGRAM', 'd-oneg', '+919000000020', 'O-', 13.083, 80.271);
    h.sent.length = 0;

    // Coordinator requests A+ (no exact A+ donor exists; O- is compatible).
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'text', text: '/request', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'action', actionPayload: 'req_hosp:hosp-campus', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'action', actionPayload: 'req_bt:A_POS', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'action', actionPayload: 'req_units:1', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'action', actionPayload: 'req_urg:critical', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'location', location: { lat: 13.0827, lng: 80.2707 }, timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'text', text: 'ICU Ravi', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'text', text: '+919555544444', timestamp: h.getNow() });

    expect(h.sent.some((s) => s.recipient === 'd-oneg' && s.msg.alert !== undefined)).toBe(false);

    // After 16 minutes, maintenance tick enables COMPATIBLE tier -> alerts O-.
    h.advanceMinutes(16);
    await h.orchestrator.runMaintenanceTick(h.getNow());
    expect(h.sent.some((s) => s.recipient === 'd-oneg' && s.msg.alert !== undefined)).toBe(true);

    // Donor sets personal cooldown for 7 days (no reason stored).
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'd-oneg', kind: 'text', text: '/status', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'd-oneg', kind: 'action', actionPayload: 'status:personal_cooldown', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'd-oneg', kind: 'text', text: '7', timestamp: h.getNow() });
    expect(h.storage.donors.findByPlatformAccount('TELEGRAM', 'd-oneg')?.status).toBe('cooldown');

    // After 8 days, maintenance tick restores donor to available.
    h.advanceDays(8);
    await h.orchestrator.runMaintenanceTick(h.getNow());
    expect(h.storage.donors.findByPlatformAccount('TELEGRAM', 'd-oneg')?.status).toBe('available');

    // /delete permanently purges profile and linked records.
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'd-oneg', kind: 'text', text: '/delete', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'd-oneg', kind: 'action', actionPayload: 'delete:confirm', timestamp: h.getNow() });
    expect(h.storage.donors.listAll()).toHaveLength(0);
  });

  it('blocks /request from advancing past requester_location without a GPS pin', async () => {
    const h = createHarness();
    cleanups.push(h.storage);

    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'text', text: '/request', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'action', actionPayload: 'req_hosp:hosp-campus', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'action', actionPayload: 'req_bt:B_POS', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'action', actionPayload: 'req_units:1', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'action', actionPayload: 'req_urg:critical', timestamp: h.getNow() });

    h.sent.length = 0;
    // Plain text city name must be rejected on /request requester_location step.
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'coord-1', kind: 'text', text: 'Poonamallee', timestamp: h.getNow() });
    expect(h.sent.at(-1)?.msg.body.toLowerCase()).toContain('gps pin is mandatory');
    expect(h.sent.at(-1)?.msg.inputRequest).toBe('location');
    expect(h.storage.requests.listAll()).toHaveLength(0);
  });

  it('rejects text input for location during /start and /profile update (GPS only)', async () => {
    const h = createHarness();
    cleanups.push(h.storage);

    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'tg-gps', kind: 'text', text: '/start', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'tg-gps', kind: 'contact', contactPhone: '+919000000099', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'tg-gps', kind: 'text', text: 'O+', timestamp: h.getNow() });

    h.sent.length = 0;
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'tg-gps', kind: 'text', text: 'Hi', timestamp: h.getNow() });
    expect(h.sent.at(-1)?.msg.body.toLowerCase()).toContain('gps pin is required');
    expect(h.storage.donors.listAll()).toHaveLength(0);

    // Complete with real GPS pin.
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'tg-gps', kind: 'location', location: { lat: 13.04, lng: 80.1 }, timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'tg-gps', kind: 'action', actionPayload: 'consent:yes', timestamp: h.getNow() });
    expect(h.storage.donors.listAll()).toHaveLength(1);

    // Profile update rejects text input too.
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'tg-gps', kind: 'text', text: '/profile', timestamp: h.getNow() });
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'tg-gps', kind: 'action', actionPayload: 'profile:location', timestamp: h.getNow() });
    h.sent.length = 0;
    await h.orchestrator.handle({ platform: 'TELEGRAM', senderId: 'tg-gps', kind: 'text', text: 'Chennai', timestamp: h.getNow() });
    expect(h.sent.at(-1)?.msg.body.toLowerCase()).toContain('gps pin is required');
  });
});
