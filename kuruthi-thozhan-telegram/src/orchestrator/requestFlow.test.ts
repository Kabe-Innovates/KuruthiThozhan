import { describe, expect, it } from 'vitest';
import type { InboundMessage } from '../adapters/port.js';
import type { Hospital, HospitalId } from '../domain/entities.js';
import { RequestFlowService, type RequestFlowSession } from './requestFlow.js';

const TS = new Date('2026-01-15T12:00:00.000Z');

const ACTIVE_HOSPITAL: Hospital = {
  id: 'hosp-1' as HospitalId,
  name: 'General Hospital',
  registrationNumber: 'REG-1',
  address: '1 Main St',
  phone: '0441234567',
  email: 'gh@example.org',
  verificationStatus: 'VERIFIED',
  suspended: false,
  location: { lat: 13.0827, lng: 80.2707, name: 'GH' },
};

const SUSPENDED_HOSPITAL: Hospital = {
  ...ACTIVE_HOSPITAL,
  id: 'hosp-2' as HospitalId,
  name: 'Suspended Clinic',
  suspended: true,
};

const text = (body: string): InboundMessage => ({
  platform: 'TELEGRAM',
  senderId: 'user-1',
  kind: 'text',
  text: body,
  timestamp: TS,
});

const action = (payload: string): InboundMessage => ({
  platform: 'TELEGRAM',
  senderId: 'user-1',
  kind: 'action',
  actionPayload: payload,
  timestamp: TS,
});

const location = (lat: number, lng: number): InboundMessage => ({
  platform: 'TELEGRAM',
  senderId: 'user-1',
  kind: 'location',
  location: { lat, lng },
  timestamp: TS,
});

const contact = (phone: string, selfVerified?: boolean): InboundMessage => ({
  platform: 'TELEGRAM',
  senderId: 'user-1',
  kind: 'contact',
  contactPhone: phone,
  ...(selfVerified !== undefined ? { contactSelfVerified: selfVerified } : {}),
  timestamp: TS,
});

const photo = (fileId: string): InboundMessage => ({
  platform: 'TELEGRAM',
  senderId: 'user-1',
  kind: 'photo',
  photoFileId: fileId,
  timestamp: TS,
});

function walkThroughContact(
  svc: RequestFlowService,
  trusted: boolean,
): { session: RequestFlowSession; titles: (string | undefined)[]; clearFlags: Record<string, boolean | undefined> } {
  const s1 = svc.start('TELEGRAM', 'user-1', trusted);
  const s2 = svc.handle(s1.session, action('req_hosp:hosp-1'));
  const s3 = svc.handle(s2.session, action('req_bt:O_NEG'));
  const s4 = svc.handle(s3.session, action('req_units:2'));
  const s5 = svc.handle(s4.session, action('req_urg:critical'));
  const s6 = svc.handle(s5.session, location(13.0827, 80.2707));
  const s7 = svc.handle(s6.session, text('Ravi Ward 3'));

  return {
    session: s7.session,
    titles: [
      s1.messages[0]?.title,
      s2.messages[0]?.title,
      s3.messages[0]?.title,
      s4.messages[0]?.title,
      s5.messages[0]?.title,
      s6.messages[0]?.title,
      s7.messages[0]?.title,
    ],
    clearFlags: {
      patientRef: s6.messages[0]?.clearKeyboard,
    },
  };
}

describe('RequestFlowService', () => {
  it('completes the trusted 7-step flow with (1/7)..(7/7) headers and clearKeyboard on patientRefPrompt', () => {
    const svc = new RequestFlowService({
      listHospitals: () => [ACTIVE_HOSPITAL],
    });
    const { session, titles, clearFlags } = walkThroughContact(svc, true);

    expect(titles).toEqual([
      'Emergency Blood Request (1/7)',
      'Emergency Blood Request (2/7)',
      'Emergency Blood Request (3/7)',
      'Emergency Blood Request (4/7)',
      'Emergency Blood Request (5/7)',
      'Emergency Blood Request (6/7)',
      'Emergency Blood Request (7/7)',
    ]);
    expect(clearFlags.patientRef).toBe(true);
    expect(session.step).toBe('requester_contact');
    expect(svc.collected(session)).toBeNull();

    const done = svc.handle(session, contact('+919876543210', true));
    expect(done.session.step).toBe('completed');
    expect(done.messages).toEqual([]);
    expect(svc.collected(done.session)).toEqual({
      hospitalId: 'hosp-1',
      bloodType: 'O_NEG',
      unitsNeeded: 2,
      urgency: 'critical',
      requesterLocation: { lat: 13.0827, lng: 80.2707 },
      patientRef: 'Ravi Ward 3',
      requesterContact: '+919876543210',
    });
  });

  it('completes the public 8-step flow with photo upload, (1/8)..(8/8) headers, and clearKeyboard on slipPhotoPrompt', () => {
    const svc = new RequestFlowService({
      listHospitals: () => [ACTIVE_HOSPITAL],
    });
    const { session, titles, clearFlags } = walkThroughContact(svc, false);

    const s8 = svc.handle(session, contact('+919876543210', true));
    expect(s8.session.step).toBe('slip_photo');
    expect([...titles, s8.messages[0]?.title]).toEqual([
      'Emergency Blood Request (1/8)',
      'Emergency Blood Request (2/8)',
      'Emergency Blood Request (3/8)',
      'Emergency Blood Request (4/8)',
      'Emergency Blood Request (5/8)',
      'Emergency Blood Request (6/8)',
      'Emergency Blood Request (7/8)',
      'Emergency Blood Request (8/8)',
    ]);
    expect(clearFlags.patientRef).toBe(true);
    expect(s8.messages[0]?.clearKeyboard).toBe(true);

    const done = svc.handle(s8.session, photo('file-abc'));
    expect(done.session.step).toBe('completed');
    expect(svc.collected(done.session)?.slipPhotoFileId).toBe('file-abc');
  });

  it('allows skipping optional slip_photo via req_slip:skip', () => {
    const svc = new RequestFlowService({
      listHospitals: () => [ACTIVE_HOSPITAL],
    });
    const { session } = walkThroughContact(svc, false);
    const s8 = svc.handle(session, contact('+919876543210', true));
    const done = svc.handle(s8.session, action('req_slip:skip'));

    expect(done.session.step).toBe('completed');
    expect(svc.collected(done.session)?.slipPhotoFileId).toBeUndefined();
  });

  it('filters out suspended hospitals on start() and aborts cleanly when none remain', () => {
    const filtered = new RequestFlowService({
      listHospitals: () => [ACTIVE_HOSPITAL, SUSPENDED_HOSPITAL],
    }).start('TELEGRAM', 'user-1', false);

    expect(filtered.session.step).toBe('hospital');
    expect(filtered.messages[0]?.actions?.map((a) => a.payload)).toEqual([
      'req_hosp:hosp-1',
    ]);

    const empty = new RequestFlowService({
      listHospitals: () => [SUSPENDED_HOSPITAL],
    }).start('TELEGRAM', 'user-1', false);

    expect(empty.session.step).toBe('aborted');
    expect(empty.messages[0]?.title).toBe('No hospitals available');
  });

  it('rejects text and out-of-range coordinates on requester_location', () => {
    const svc = new RequestFlowService({
      listHospitals: () => [ACTIVE_HOSPITAL],
    });
    const locSession: RequestFlowSession = {
      platform: 'TELEGRAM',
      senderId: 'user-1',
      trusted: true,
      step: 'requester_location',
      hospitalId: 'hosp-1' as HospitalId,
      bloodType: 'A_POS',
      unitsNeeded: 1,
      urgency: 'urgent',
    };

    for (const invalid of [
      text('near central station'),
      location(91, 80),
      location(13, -181),
    ]) {
      const res = svc.handle(locSession, invalid);
      expect(res.session.step).toBe('requester_location');
      expect(res.messages[0]?.inputRequest).toBe('location');
    }
  });

  it('rejects contactSelfVerified: false on requester_contact', () => {
    const svc = new RequestFlowService({
      listHospitals: () => [ACTIVE_HOSPITAL],
    });
    const contactSession: RequestFlowSession = {
      platform: 'TELEGRAM',
      senderId: 'user-1',
      trusted: true,
      step: 'requester_contact',
      hospitalId: 'hosp-1' as HospitalId,
      bloodType: 'A_POS',
      unitsNeeded: 1,
      urgency: 'urgent',
      requesterLocation: { lat: 13.0827, lng: 80.2707 },
      patientRef: 'Ravi Ward 3',
    };

    const res = svc.handle(contactSession, contact('+919876543210', false));
    expect(res.session.step).toBe('requester_contact');
    expect(res.messages[0]?.inputRequest).toBe('contact');
    expect(res.messages[0]?.body.toLowerCase()).toContain('forwarded');
  });

  it.each([
    'hospital',
    'blood_type',
    'units',
    'urgency',
    'requester_location',
    'patient_ref',
    'requester_contact',
    'slip_photo',
  ] as const)('/cancel aborts cleanly at step %s', (step) => {
    const svc = new RequestFlowService({
      listHospitals: () => [ACTIVE_HOSPITAL],
    });
    const res = svc.handle(
      { platform: 'TELEGRAM', senderId: 'user-1', trusted: false, step },
      text(' /CANCEL '),
    );
    expect(res.session.step).toBe('aborted');
    expect(res.messages[0]?.body).toBe('Emergency request cancelled.');
  });
});
