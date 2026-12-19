/**
 * SQLite row interfaces and domain/port mapping helpers.
 */

import type {
  Alert,
  AlertId,
  AuthToken,
  BloodRequest,
  Chapter,
  Coordinator,
  DonorId,
  DonorProfile,
  Hospital,
  HospitalId,
  InteractionId,
  InteractionRecord,
  InteractionType,
  LegitimacyReport,
  LegitimacyReportId,
  Location,
  RequestId,
} from '../../domain/entities.js';
import type {
  AlertState,
  AvailabilityStatus,
  BloodType,
  MatchPreference,
  MatchTier,
  Platform,
  RequestStatus,
  Urgency,
  VerificationStatus,
} from '../../domain/types.js';
import type { OutboundMessage, PlatformId } from '../../ports/messaging.js';
import type { OutboxMessage, OutboxStatus } from '../../ports/storage.js';

export function toLocation(
  lat: number | null,
  lng: number | null,
  name: string | null,
): Location | undefined {
  if (lat === null || lng === null) return undefined;
  return name !== null ? { lat, lng, name } : { lat, lng };
}

export function toIso(date: Date | undefined): string | null {
  return date !== undefined ? date.toISOString() : null;
}

export function fromIso(raw: string | null): Date | undefined {
  return raw !== null ? new Date(raw) : undefined;
}

export interface DonorRow {
  id: string;
  phone_hash: string;
  blood_type: string;
  location_ciphertext: string;
  location_key_ref: string;
  status: string;
  cooldown_end_date: string | null;
  preferred_platform: string | null;
  last_interacted_platform: string | null;
  consent: number;
  chapter_id: string | null;
}

export function mapDonor(row: DonorRow): DonorProfile {
  const cooldownEndDate = fromIso(row.cooldown_end_date);
  return {
    id: row.id as DonorId,
    phoneHash: row.phone_hash,
    bloodType: row.blood_type as BloodType,
    location: {
      ciphertext: row.location_ciphertext,
      keyRef: row.location_key_ref,
    },
    status: row.status as AvailabilityStatus,
    ...(cooldownEndDate !== undefined ? { cooldownEndDate } : {}),
    ...(row.preferred_platform !== null
      ? { preferredPlatform: row.preferred_platform as Platform }
      : {}),
    ...(row.last_interacted_platform !== null
      ? { lastInteractedPlatform: row.last_interacted_platform as Platform }
      : {}),
    consent: row.consent === 1,
    ...(row.chapter_id !== null ? { chapterId: row.chapter_id } : {}),
  };
}

export interface HospitalRow {
  id: string;
  name: string;
  registration_number: string;
  address: string;
  phone: string;
  email: string;
  verification_status: string;
  token: string | null;
  token_expiry: string | null;
  suspended: number;
  lat: number | null;
  lng: number | null;
  location_name: string | null;
}

export function mapHospital(row: HospitalRow): Hospital {
  const tokenExpiry = fromIso(row.token_expiry);
  const location = toLocation(row.lat, row.lng, row.location_name);
  return {
    id: row.id as HospitalId,
    name: row.name,
    registrationNumber: row.registration_number,
    address: row.address,
    phone: row.phone,
    email: row.email,
    verificationStatus: row.verification_status as VerificationStatus,
    ...(row.token !== null ? { token: row.token as AuthToken } : {}),
    ...(tokenExpiry !== undefined ? { tokenExpiry } : {}),
    suspended: row.suspended === 1,
    ...(location !== undefined ? { location } : {}),
  };
}

export interface ChapterRow {
  id: string;
  name: string;
  lat: number | null;
  lng: number | null;
  location_name: string | null;
}

export function mapChapter(row: ChapterRow): Chapter {
  const location = toLocation(row.lat, row.lng, row.location_name);
  return {
    id: row.id,
    name: row.name,
    ...(location !== undefined ? { location } : {}),
  };
}

export interface CoordinatorRow {
  platform: string;
  platform_id: string;
  name: string;
  chapter_id: string | null;
  active: number;
}

export function mapCoordinator(row: CoordinatorRow): Coordinator {
  return {
    platform: row.platform as Platform,
    platformId: row.platform_id,
    name: row.name,
    ...(row.chapter_id !== null ? { chapterId: row.chapter_id } : {}),
    active: row.active === 1,
  };
}

export interface RequestRow {
  id: string;
  hospital_id: string;
  blood_type: string;
  units_needed: number;
  urgency: string;
  hospital_lat: number;
  hospital_lng: number;
  hospital_location_name: string | null;
  match_preference: string;
  status: string;
  current_radius_km: number;
  created_at: string;
  requester_platform: string | null;
  requester_platform_id: string | null;
  requester_contact: string | null;
  requester_lat: number | null;
  requester_lng: number | null;
  requester_location_name: string | null;
  patient_ref: string | null;
  slip_photo_file_id: string | null;
  flagged_reason: string | null;
  approved_by: string | null;
  tier_stage: string | null;
  last_dispatched_at: string | null;
}

export function mapRequest(row: RequestRow): BloodRequest {
  const hospitalLocation: Location =
    row.hospital_location_name !== null
      ? {
          lat: row.hospital_lat,
          lng: row.hospital_lng,
          name: row.hospital_location_name,
        }
      : { lat: row.hospital_lat, lng: row.hospital_lng };
  const requesterLocation = toLocation(
    row.requester_lat,
    row.requester_lng,
    row.requester_location_name,
  );
  const lastDispatchedAt = fromIso(row.last_dispatched_at);

  return {
    id: row.id as RequestId,
    hospitalId: row.hospital_id as HospitalId,
    bloodType: row.blood_type as BloodType,
    unitsNeeded: row.units_needed,
    urgency: row.urgency as Urgency,
    hospitalLocation,
    matchPreference: row.match_preference as MatchPreference,
    status: row.status as RequestStatus,
    currentRadiusKm: row.current_radius_km,
    createdAt: new Date(row.created_at),
    ...(row.requester_platform !== null
      ? { requesterPlatform: row.requester_platform as Platform }
      : {}),
    ...(row.requester_platform_id !== null
      ? { requesterPlatformId: row.requester_platform_id }
      : {}),
    ...(row.requester_contact !== null
      ? { requesterContact: row.requester_contact }
      : {}),
    ...(requesterLocation !== undefined ? { requesterLocation } : {}),
    ...(row.patient_ref !== null ? { patientRef: row.patient_ref } : {}),
    ...(row.slip_photo_file_id !== null
      ? { slipPhotoFileId: row.slip_photo_file_id }
      : {}),
    ...(row.flagged_reason !== null
      ? { flaggedReason: row.flagged_reason }
      : {}),
    ...(row.approved_by !== null ? { approvedBy: row.approved_by } : {}),
    ...(row.tier_stage !== null ? { tierStage: row.tier_stage as MatchTier } : {}),
    ...(lastDispatchedAt !== undefined ? { lastDispatchedAt } : {}),
  };
}

export interface AlertRow {
  id: string;
  request_id: string;
  donor_id: string;
  tier: string;
  state: string;
  sent_at: string;
  eta_minutes: number | null;
  donation_confirmed_at: string | null;
}

export function mapAlert(row: AlertRow): Alert {
  const donationConfirmedAt = fromIso(row.donation_confirmed_at);
  return {
    id: row.id as AlertId,
    requestId: row.request_id as RequestId,
    donorId: row.donor_id as DonorId,
    tier: row.tier as MatchTier,
    state: row.state as AlertState,
    sentAt: new Date(row.sent_at),
    ...(row.eta_minutes !== null ? { etaMinutes: row.eta_minutes } : {}),
    ...(donationConfirmedAt !== undefined ? { donationConfirmedAt } : {}),
  };
}

export interface InteractionRow {
  id: string;
  donor_id: string;
  request_id: string;
  type: string;
  created_at: string;
}

export function mapInteraction(row: InteractionRow): InteractionRecord {
  return {
    id: row.id as InteractionId,
    donorId: row.donor_id as DonorId,
    requestId: row.request_id as RequestId,
    type: row.type as InteractionType,
    createdAt: new Date(row.created_at),
  };
}

export interface ReportRow {
  id: string;
  hospital_id: string;
  donor_id: string;
  request_id: string | null;
  created_at: string;
}

export function mapReport(row: ReportRow): LegitimacyReport {
  return {
    id: row.id as LegitimacyReportId,
    hospitalId: row.hospital_id as HospitalId,
    donorId: row.donor_id as DonorId,
    ...(row.request_id !== null
      ? { requestId: row.request_id as RequestId }
      : {}),
    createdAt: new Date(row.created_at),
  };
}

export interface OutboxRow {
  id: string;
  platform: string;
  recipient: string;
  donor_id: string | null;
  message_json: string;
  status: string;
  attempts: number;
  next_attempt_at: string;
  last_error: string | null;
  created_at: string;
}

export function mapOutbox(row: OutboxRow): OutboxMessage {
  return {
    id: row.id,
    platform: row.platform as Platform,
    recipient: row.recipient as PlatformId,
    ...(row.donor_id !== null ? { donorId: row.donor_id as DonorId } : {}),
    message: JSON.parse(row.message_json) as OutboundMessage,
    status: row.status as OutboxStatus,
    attempts: row.attempts,
    nextAttemptAt: new Date(row.next_attempt_at),
    ...(row.last_error !== null ? { lastError: row.last_error } : {}),
    createdAt: new Date(row.created_at),
  };
}
