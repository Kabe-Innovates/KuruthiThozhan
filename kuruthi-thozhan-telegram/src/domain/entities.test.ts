import { describe, expect, it } from 'vitest';
import type {
  Alert,
  AuthToken,
  BloodRequest,
  DonorId,
  DonorProfile,
  EncryptedLocation,
  Hospital,
  HospitalId,
  InteractionRecord,
  LegitimacyReport,
  Location,
  PlatformAccount,
  RequestId,
} from './entities.js';

/**
 * These tests exercise the core entity interfaces by constructing concrete,
 * fully-typed instances. They serve as compile-time shape checks (the file
 * fails to type-check if a required field is missing or mistyped) plus a few
 * runtime assertions confirming field values round-trip as plain data.
 */

const donorId = 'donor-1' as DonorId;
const hospitalId = 'hospital-1' as HospitalId;
const requestId = 'request-1' as RequestId;

const encryptedLocation: EncryptedLocation = {
  ciphertext: 'cipher-blob',
  keyRef: 'key-2024',
};

describe('core entity interfaces', () => {
  it('constructs a DonorProfile with optional cooldown/platform fields omitted', () => {
    const donor: DonorProfile = {
      id: donorId,
      phoneHash: 'hash-abc',
      bloodType: 'O_NEG',
      location: encryptedLocation,
      status: 'available',
      consent: true,
    };

    expect(donor.bloodType).toBe('O_NEG');
    expect(donor.consent).toBe(true);
    expect(donor.cooldownEndDate).toBeUndefined();
    expect(donor.location.ciphertext).toBe('cipher-blob');
  });

  it('constructs a DonorProfile in cooldown with platform routing set', () => {
    const cooldownEnd = new Date('2024-03-01T00:00:00Z');
    const donor: DonorProfile = {
      id: donorId,
      phoneHash: 'hash-abc',
      bloodType: 'A_POS',
      location: encryptedLocation,
      status: 'cooldown',
      cooldownEndDate: cooldownEnd,
      preferredPlatform: 'TELEGRAM',
      lastInteractedPlatform: 'WHATSAPP',
      consent: true,
    };

    expect(donor.status).toBe('cooldown');
    expect(donor.cooldownEndDate).toBe(cooldownEnd);
    expect(donor.preferredPlatform).toBe('TELEGRAM');
  });

  it('links a PlatformAccount to a donor', () => {
    const account: PlatformAccount = {
      platform: 'DISCORD',
      platformId: 'discord-9999',
      donorId,
    };

    expect(account.platform).toBe('DISCORD');
    expect(account.donorId).toBe(donorId);
  });

  it('constructs a plaintext Location with city/district name', () => {
    const location: Location = { lat: 13.0827, lng: 80.2707, name: 'Chennai' };
    expect(location.name).toBe('Chennai');
    expect(location.lat).toBeCloseTo(13.0827);
  });

  it('constructs a verified Hospital with token and expiry', () => {
    const hospital: Hospital = {
      id: hospitalId,
      name: 'General Hospital',
      registrationNumber: 'REG-12345',
      address: '1 Main St',
      phone: '+910000000000',
      email: 'admin@hospital.example',
      verificationStatus: 'VERIFIED',
      token: 'token-xyz' as AuthToken,
      tokenExpiry: new Date('2025-01-01T00:00:00Z'),
      suspended: false,
    };

    expect(hospital.verificationStatus).toBe('VERIFIED');
    expect(hospital.suspended).toBe(false);
    expect(hospital.token).toBe('token-xyz');
  });

  it('constructs a pending Hospital without a token', () => {
    const hospital: Hospital = {
      id: hospitalId,
      name: 'Pending Clinic',
      registrationNumber: 'REG-99999',
      address: '2 Side St',
      phone: '+910000000001',
      email: 'admin@clinic.example',
      verificationStatus: 'PENDING',
      suspended: false,
    };

    expect(hospital.token).toBeUndefined();
    expect(hospital.tokenExpiry).toBeUndefined();
  });

  it('constructs a BloodRequest with all required fields', () => {
    const request: BloodRequest = {
      id: requestId,
      hospitalId,
      bloodType: 'B_POS',
      unitsNeeded: 3,
      urgency: 'critical',
      hospitalLocation: { lat: 13.0827, lng: 80.2707 },
      matchPreference: 'EXACT_AND_COMPATIBLE',
      status: 'OPEN',
      currentRadiusKm: 10,
      createdAt: new Date('2024-01-01T00:00:00Z'),
    };

    expect(request.unitsNeeded).toBe(3);
    expect(request.currentRadiusKm).toBe(10);
    expect(request.matchPreference).toBe('EXACT_AND_COMPATIBLE');
  });

  it('constructs an Alert and an accepted Alert with ETA', () => {
    const sent: Alert = {
      id: 'alert-1' as Alert['id'],
      requestId,
      donorId,
      tier: 'EXACT',
      state: 'SENT',
      sentAt: new Date('2024-01-01T00:00:00Z'),
    };
    const accepted: Alert = { ...sent, state: 'ACCEPTED', etaMinutes: 20 };

    expect(sent.etaMinutes).toBeUndefined();
    expect(accepted.etaMinutes).toBe(20);
    expect(accepted.tier).toBe('EXACT');
  });

  it('constructs an InteractionRecord with a createdAt for purge', () => {
    const record: InteractionRecord = {
      id: 'interaction-1' as InteractionRecord['id'],
      donorId,
      requestId,
      type: 'ALERT_SENT',
      createdAt: new Date('2024-01-01T00:00:00Z'),
    };

    expect(record.type).toBe('ALERT_SENT');
    expect(record.createdAt).toBeInstanceOf(Date);
  });

  it('constructs a LegitimacyReport linking hospital and donor', () => {
    const report: LegitimacyReport = {
      id: 'report-1' as LegitimacyReport['id'],
      hospitalId,
      donorId,
      requestId,
      createdAt: new Date('2024-01-01T00:00:00Z'),
    };

    expect(report.hospitalId).toBe(hospitalId);
    expect(report.donorId).toBe(donorId);
  });
});
