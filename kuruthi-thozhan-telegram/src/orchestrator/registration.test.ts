import { describe, expect, it } from 'vitest';
import {
  MAX_ATTEMPTS,
  MAX_LOCATION_NAME_LENGTH,
  RegistrationService,
  type RegistrationSession,
  type LocationResolver,
} from './registration.js';
import type { InboundMessage } from '../adapters/port.js';
import type { DonorId, DonorProfile } from '../domain/entities.js';

/**
 * Unit tests for the donor registration FSM (task 18.1; Req 1.1, 1.3–1.9).
 * Property-based coverage lives in the optional tasks 18.2–18.6; these examples
 * pin down prompt ordering (Req 1.1), blood-type validation and bounded
 * re-prompt (Req 1.3/1.4), location validation and bounded re-prompt
 * (Req 1.5/1.6), consent gating (Req 1.7), completion confirmation (Req 1.8),
 * and existing-account routing (Req 1.9).
 */

// A resolver that resolves any non-empty name to a fixed coarse location, used
// when the test wants location names to succeed.
const resolveAny: LocationResolver = (name) => ({
  lat: 13.0827,
  lng: 80.2707,
  name,
});

// A resolver that never resolves, used to exercise the rejection path.
const resolveNone: LocationResolver = () => null;

const text = (body: string): InboundMessage => ({
  platform: 'TELEGRAM',
  senderId: 'sender-1',
  kind: 'text',
  text: body,
  timestamp: new Date('2024-06-01T00:00:00.000Z'),
});

const gps = (lat: number, lng: number, name?: string): InboundMessage => ({
  platform: 'TELEGRAM',
  senderId: 'sender-1',
  kind: 'location',
  location: name !== undefined ? { lat, lng, name } : { lat, lng },
  timestamp: new Date('2024-06-01T00:00:00.000Z'),
});

const action = (payload: string): InboundMessage => ({
  platform: 'TELEGRAM',
  senderId: 'sender-1',
  kind: 'action',
  actionPayload: payload,
  timestamp: new Date('2024-06-01T00:00:00.000Z'),
});

const newService = (resolver: LocationResolver = resolveAny) =>
  new RegistrationService({ resolveLocation: resolver });

describe('RegistrationService.start', () => {
  it('begins at the blood_type step with the first prompt (Req 1.1)', () => {
    const { session, messages } = newService().start('TELEGRAM', 'sender-1');
    expect(session.step).toBe('blood_type');
    expect(session.bloodTypeAttempts).toBe(0);
    expect(messages).toHaveLength(1);
    expect(messages[0]!.body.toLowerCase()).toContain('blood type');
  });

  it('routes an already-registered account to the update branch (Req 1.9)', () => {
    const existing: DonorProfile = {
      id: 'donor-1' as DonorId,
      phoneHash: 'hash-1',
      bloodType: 'O_NEG',
      location: { ciphertext: 'c', keyRef: 'k' },
      status: 'available',
      consent: true,
    };
    const service = new RegistrationService({
      resolveLocation: resolveAny,
      findExistingAccount: () => existing,
    });
    const { session, messages } = service.start('TELEGRAM', 'sender-1');
    expect(session.step).toBe('existing_account');
    expect(session.bloodType).toBeUndefined();
    expect(messages[0]!.title).toBe('Already registered');
    expect(messages[0]!.actions?.map((a) => a.payload)).toContain(
      'profile:update',
    );
  });
});

describe('prompt ordering: blood type -> location -> consent (Req 1.1)', () => {
  it('walks the three steps in order on valid input', () => {
    const service = newService();
    const start = service.start('TELEGRAM', 'sender-1');
    expect(start.session.step).toBe('blood_type');

    const afterBlood = service.handle(start.session, text('A+'));
    expect(afterBlood.session.step).toBe('location');
    expect(afterBlood.session.bloodType).toBe('A_POS');
    expect(afterBlood.messages[0]!.body.toLowerCase()).toContain('location');

    const afterLoc = service.handle(afterBlood.session, text('Chennai'));
    expect(afterLoc.session.step).toBe('consent');
    expect(afterLoc.messages[0]!.body.toLowerCase()).toContain('consent');

    const afterConsent = service.handle(afterLoc.session, text('yes'));
    expect(afterConsent.session.step).toBe('completed');
  });
});

describe('blood-type validation and re-prompt (Req 1.3, 1.4)', () => {
  it('parses case-insensitively and advances', () => {
    const service = newService();
    const start = service.start('TELEGRAM', 'sender-1');
    const result = service.handle(start.session, text('  ab neg '));
    expect(result.session.step).toBe('location');
    expect(result.session.bloodType).toBe('AB_NEG');
  });

  it('re-prompts with valid options on invalid input', () => {
    const service = newService();
    const start = service.start('TELEGRAM', 'sender-1');
    const result = service.handle(start.session, text('XYZ'));
    expect(result.session.step).toBe('blood_type');
    expect(result.session.bloodTypeAttempts).toBe(1);
    expect(result.messages[0]!.body).toContain('A+');
  });

  it(`aborts after ${MAX_ATTEMPTS} invalid attempts`, () => {
    const service = newService();
    let session: RegistrationSession = service.start(
      'TELEGRAM',
      'sender-1',
    ).session;
    for (let i = 0; i < MAX_ATTEMPTS - 1; i++) {
      session = service.handle(session, text('nope')).session;
      expect(session.step).toBe('blood_type');
    }
    const final = service.handle(session, text('still-bad'));
    expect(final.session.step).toBe('aborted');
    expect(final.session.bloodTypeAttempts).toBe(MAX_ATTEMPTS);
    expect(final.messages[0]!.title).toBe('Registration cancelled');
  });

  it('advances if a valid input arrives before the cap', () => {
    const service = newService();
    const start = service.start('TELEGRAM', 'sender-1');
    const bad = service.handle(start.session, text('bad'));
    const good = service.handle(bad.session, text('O-'));
    expect(good.session.step).toBe('location');
    expect(good.session.bloodType).toBe('O_NEG');
  });
});

describe('location validation and re-prompt (Req 1.5, 1.6)', () => {
  const atLocationStep = (resolver: LocationResolver): RegistrationSession => {
    const service = new RegistrationService({ resolveLocation: resolver });
    const start = service.start('TELEGRAM', 'sender-1');
    return service.handle(start.session, text('A+')).session;
  };

  it('accepts a shared GPS coordinate', () => {
    const service = newService(resolveNone);
    const session = atLocationStep(resolveNone);
    const result = service.handle(session, gps(13.08, 80.27, 'Pin'));
    expect(result.session.step).toBe('consent');
    expect(result.session.location).toEqual({
      lat: 13.08,
      lng: 80.27,
      name: 'Pin',
    });
  });

  it('accepts a resolvable name of <= 100 chars', () => {
    const service = newService(resolveAny);
    const session = atLocationStep(resolveAny);
    const result = service.handle(session, text('Madurai'));
    expect(result.session.step).toBe('consent');
    expect(result.session.location?.name).toBe('Madurai');
  });

  it('rejects a name longer than 100 chars without resolving', () => {
    let resolverCalled = false;
    const spyResolver: LocationResolver = (name) => {
      resolverCalled = true;
      return resolveAny(name);
    };
    const service = new RegistrationService({ resolveLocation: spyResolver });
    const session = atLocationStep(spyResolver);
    const tooLong = 'x'.repeat(MAX_LOCATION_NAME_LENGTH + 1);
    const result = service.handle(session, text(tooLong));
    expect(result.session.step).toBe('location');
    expect(result.session.locationAttempts).toBe(1);
    expect(resolverCalled).toBe(false);
  });

  it('rejects an unresolvable name and re-prompts', () => {
    const service = newService(resolveNone);
    const session = atLocationStep(resolveNone);
    const result = service.handle(session, text('Atlantis'));
    expect(result.session.step).toBe('location');
    expect(result.session.locationAttempts).toBe(1);
  });

  it(`aborts after ${MAX_ATTEMPTS} invalid location attempts`, () => {
    const service = newService(resolveNone);
    let session = atLocationStep(resolveNone);
    for (let i = 0; i < MAX_ATTEMPTS - 1; i++) {
      session = service.handle(session, text('nowhere')).session;
      expect(session.step).toBe('location');
    }
    const final = service.handle(session, text('nowhere'));
    expect(final.session.step).toBe('aborted');
    expect(final.session.locationAttempts).toBe(MAX_ATTEMPTS);
  });
});

describe('consent gating (Req 1.7, Property 4)', () => {
  const atConsentStep = (): {
    service: RegistrationService;
    session: RegistrationSession;
  } => {
    const service = newService(resolveAny);
    const start = service.start('TELEGRAM', 'sender-1');
    const afterBlood = service.handle(start.session, text('A+'));
    const afterLoc = service.handle(afterBlood.session, text('Chennai'));
    return { service, session: afterLoc.session };
  };

  it('completes only on affirmative consent', () => {
    const { service, session } = atConsentStep();
    const result = service.handle(session, text('YES'));
    expect(result.session.step).toBe('completed');
    expect(result.session.consent).toBe(true);
  });

  it('honours an affirmative quick-reply action', () => {
    const { service, session } = atConsentStep();
    const result = service.handle(session, action('consent:yes'));
    expect(result.session.step).toBe('completed');
  });

  it('aborts on an explicit negative reply (does not complete)', () => {
    const { service, session } = atConsentStep();
    const result = service.handle(session, text('no'));
    expect(result.session.step).toBe('aborted');
    expect(result.session.consent).toBe(false);
  });

  it('re-prompts on an unclear reply without completing', () => {
    const { service, session } = atConsentStep();
    const result = service.handle(session, text('maybe'));
    expect(result.session.step).toBe('consent');
    expect(result.session.consent).toBeUndefined();
  });
});

describe('completion confirmation (Req 1.8, Property 5)', () => {
  it('summarises blood type, location, consent, and update instructions', () => {
    const service = newService(resolveAny);
    const start = service.start('TELEGRAM', 'sender-1');
    const afterBlood = service.handle(start.session, text('B+'));
    const afterLoc = service.handle(afterBlood.session, text('Coimbatore'));
    const done = service.handle(afterLoc.session, text('yes'));

    expect(done.session.step).toBe('completed');
    const body = done.messages[0]!.body;
    expect(body).toContain('B+');
    expect(body).toContain('Coimbatore');
    expect(body.toLowerCase()).toContain('consent');
    expect(body.toLowerCase()).toContain('update');

    const collected = service.collected(done.session);
    expect(collected).toEqual({
      bloodType: 'B_POS',
      location: { lat: 13.0827, lng: 80.2707, name: 'Coimbatore' },
      consent: true,
    });
  });

  it('collected() returns null for an incomplete session', () => {
    const service = newService();
    const start = service.start('TELEGRAM', 'sender-1');
    expect(service.collected(start.session)).toBeNull();
  });
});

describe('immutability', () => {
  it('does not mutate the input session', () => {
    const service = newService();
    const start = service.start('TELEGRAM', 'sender-1');
    const snapshot = { ...start.session };
    service.handle(start.session, text('A+'));
    expect(start.session).toEqual(snapshot);
  });
});
