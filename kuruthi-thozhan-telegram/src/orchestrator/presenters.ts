/**
 * Pure outbound message builders (presenters) for KuruthiThozhan.
 *
 * Depends only on canonical `src/ports/messaging.ts` types and pure domain/service
 * types — no storage, adapters, or side effects.
 */

import { renderBloodType } from '../domain/bloodType.js';
import type {
  BloodRequest,
  DonorProfile,
  Hospital,
  HospitalId,
  PlatformAccount,
} from '../domain/entities.js';
import { distanceKm } from '../domain/vicinity.js';
import type { OutboundAction, OutboundMessage } from '../ports/messaging.js';
import type {
  EscalationLevel,
  RequestStatusCounts,
} from '../services/tracking.js';
import { formatDialablePhone, formatMapsLink } from './helpers.js';

export function buildWhatsAppCallAction(
  dialablePhone: string | undefined,
): OutboundAction | undefined {
  if (dialablePhone === undefined) return undefined;
  const waDigits = dialablePhone.replace(/\D/g, '');
  if (waDigits.length < 10) return undefined;
  return {
    kind: 'generic',
    label: `📞 Call / WhatsApp ${dialablePhone}`,
    payload: '',
    url: `https://wa.me/${waDigits}`,
  };
}

export function buildHelpMessage(): OutboundMessage {
  return {
    title: 'KuruthiThozhan Commands',
    body:
      '• /start [chapter] — Register as a blood donor\n' +
      '• /request — Raise an emergency blood request (alias /emergency)\n' +
      '• /status — Set available or cooldown (1–90 days, auto-resets)\n' +
      '• /profile — View or update your blood type / location\n' +
      '• /close — Close an active blood request\n' +
      '• /stats — View live registry statistics\n' +
      '• /delete — Permanently delete your donor profile\n' +
      '• /myid — Show your numeric chat ID (for coordinator setup)\n' +
      '• /cancel — Cancel current step\n' +
      '• /help — Show this message',
  };
}

export interface CoordinatorApprovalOptions {
  readonly flagged: boolean;
  readonly flaggedReason?: string;
}

export function buildCoordinatorApprovalMessage(
  request: BloodRequest,
  hospital: Hospital,
  opts: CoordinatorApprovalOptions,
): OutboundMessage {
  const dialablePhone = formatDialablePhone(request.requesterContact);
  const approvalActions: OutboundAction[] = [
    {
      kind: 'generic',
      label: 'Approve & Dispatch',
      payload: `coord:approve:${request.id}`,
    },
    {
      kind: 'generic',
      label: 'Reject',
      payload: `coord:reject:${request.id}`,
    },
  ];
  const waAction = buildWhatsAppCallAction(dialablePhone);
  if (waAction !== undefined) {
    approvalActions.unshift(waAction);
  }

  const pinLine =
    request.requesterLocation !== undefined
      ? `\nRequester pin: ${request.requesterLocation.lat.toFixed(4)}, ${request.requesterLocation.lng.toFixed(4)}` +
        (hospital.location !== undefined
          ? ` (${distanceKm(hospital.location, request.requesterLocation).toFixed(1)} km from hospital)`
          : '') +
        `\nMap: ${formatMapsLink(request.requesterLocation.lat, request.requesterLocation.lng)}`
      : '';

  const flagLine = opts.flagged
    ? `\n⚠️ Flagged: ${opts.flaggedReason ?? 'Needs review'}`
    : '';

  return {
    title: opts.flagged
      ? '⚠️ FLAGGED Blood Request — Review Required'
      : 'New Public Blood Request — Approval Needed',
    body:
      `Request ID: ${request.id}\n` +
      `Hospital: ${hospital.name}\n` +
      `Blood Type: ${renderBloodType(request.bloodType)}\n` +
      `Units: ${request.unitsNeeded}\n` +
      `Urgency: ${request.urgency.toUpperCase()}\n` +
      `Requester contact: ${dialablePhone ?? 'Not provided'}\n` +
      `Patient/Ward (internal only): ${request.patientRef ?? 'N/A'}` +
      pinLine +
      flagLine,
    ...(request.slipPhotoFileId !== undefined
      ? { photoFileId: request.slipPhotoFileId }
      : {}),
    actions: approvalActions,
  };
}

export function buildCooldownButtonsMessage(
  body: string,
  title = 'Set Cooldown (max 3 months)',
): OutboundMessage {
  return {
    title,
    body,
    actions: [
      { kind: 'generic', label: '7 days', payload: 'status:days:7' },
      { kind: 'generic', label: '30 days', payload: 'status:days:30' },
      { kind: 'generic', label: '60 days', payload: 'status:days:60' },
      {
        kind: 'generic',
        label: '90 days (donated)',
        payload: 'status:days:90',
      },
      {
        kind: 'generic',
        label: 'Custom days (1–90)',
        payload: 'status:personal_cooldown',
      },
    ],
  };
}

export function buildStatusMenuMessage(donor: DonorProfile): OutboundMessage {
  const cooldownInfo =
    donor.status === 'cooldown' && donor.cooldownEndDate !== undefined
      ? ` (until ${donor.cooldownEndDate.toISOString().slice(0, 10)})`
      : '';

  // Product decision: cooldown-only (no permanent `unavailable` toggle).
  const actions: OutboundAction[] = [
    { kind: 'generic', label: 'Available now', payload: 'status:available' },
    { kind: 'generic', label: 'Cooldown: 7 days', payload: 'status:days:7' },
    { kind: 'generic', label: 'Cooldown: 30 days', payload: 'status:days:30' },
    { kind: 'generic', label: 'Cooldown: 60 days', payload: 'status:days:60' },
    {
      kind: 'generic',
      label: 'Cooldown: 90 days (donated)',
      payload: 'status:days:90',
    },
    {
      kind: 'generic',
      label: 'Custom cooldown (1–90 days)',
      payload: 'status:personal_cooldown',
    },
  ];

  return {
    title: 'Donor Availability',
    body: `Current status: ${donor.status}${cooldownInfo}.\nSelect Available or set a cooldown up to 3 months (no reason required; resets automatically):`,
    actions,
  };
}

export function buildProfileMessage(
  donor: DonorProfile,
  accounts: readonly PlatformAccount[],
): OutboundMessage {
  const chapterLine =
    donor.chapterId !== undefined ? `\n• Chapter: ${donor.chapterId}` : '';
  const cooldownLine =
    donor.status === 'cooldown' && donor.cooldownEndDate !== undefined
      ? ` (until ${donor.cooldownEndDate.toISOString().slice(0, 10)})`
      : '';

  return {
    title: 'Your Donor Profile',
    body:
      `• Blood type: ${renderBloodType(donor.bloodType)}\n` +
      `• Status: ${donor.status}${cooldownLine}\n` +
      `• Linked platforms: ${accounts.map((a) => a.platform).join(', ')}` +
      chapterLine,
    actions: [
      {
        kind: 'generic',
        label: 'Update blood type',
        payload: 'profile:blood',
      },
      {
        kind: 'generic',
        label: 'Update location',
        payload: 'profile:location',
      },
      {
        kind: 'generic',
        label: 'Update availability',
        payload: 'profile:availability',
      },
    ],
  };
}

export function buildCloseMenuMessage(
  closableRequests: readonly BloodRequest[],
  hospitalLookup: (id: HospitalId) => Hospital | undefined,
): OutboundMessage {
  return {
    title: 'Close Active Request',
    body: 'Select a request to close:',
    actions: closableRequests.map((r) => {
      const hospitalName = hospitalLookup(r.hospitalId)?.name ?? r.hospitalId;
      return {
        kind: 'generic',
        label: `Close ${r.id} (${renderBloodType(r.bloodType)}, ${r.unitsNeeded}u, ${r.status} · ${hospitalName})`,
        payload: `close:${r.id}`,
      };
    }),
  };
}

export interface StatsMessageOptions {
  readonly chapterScope?: string;
  readonly totalDonors: number;
  readonly availableCount: number;
  readonly cooldownCount: number;
  readonly activeRequestCount: number;
  readonly fulfilledRequestCount: number;
}

export function buildStatsMessage(opts: StatsMessageOptions): OutboundMessage {
  const header =
    opts.chapterScope !== undefined
      ? `Chapter Stats (${opts.chapterScope})`
      : 'Registry Stats';
  const requestScopeLabel =
    opts.chapterScope !== undefined ? ' (all hospitals)' : '';

  return {
    title: header,
    body:
      `• Registered donors: ${opts.totalDonors}\n` +
      `• Available: ${opts.availableCount}\n` +
      `• On cooldown: ${opts.cooldownCount}\n` +
      `• Active / pending requests${requestScopeLabel}: ${opts.activeRequestCount}\n` +
      `• Fulfilled requests${requestScopeLabel}: ${opts.fulfilledRequestCount}`,
  };
}

export function buildDeleteConfirmMessage(): OutboundMessage {
  return {
    title: 'Delete Donor Profile',
    body: 'This permanently deletes your profile, encrypted location, platform links, and interaction history. Confirm?',
    actions: [
      { kind: 'generic', label: 'Confirm Delete', payload: 'delete:confirm' },
      { kind: 'generic', label: 'Cancel', payload: 'delete:cancel' },
    ],
  };
}

export function buildEscalationMessage(
  request: BloodRequest,
  counts: RequestStatusCounts,
  level: Exclude<EscalationLevel, 'none'>,
  audience: 'coordinator' | 'requester',
  hospitalName = 'the hospital',
): OutboundMessage {
  const summary =
    `Request ${request.id} (${renderBloodType(request.bloodType)} at ${hospitalName}): ` +
    `${counts.accepted}/${request.unitsNeeded} unit(s) committed ` +
    `(${counts.pending} pending, ${counts.declined} declined, ${counts.expired} expired).`;

  const actions: readonly OutboundAction[] = [
    {
      kind: 'generic',
      label: `Close ${request.id}`,
      payload: `close:${request.id}`,
    },
  ];

  if (audience === 'coordinator') {
    return {
      title:
        level === 'interim_1h'
          ? '1-hour progress update'
          : '2-hour escalation notice',
      body:
        summary +
        (level === 'escalate_2h'
          ? ' Consider escalating to nearby blood banks or chapters.'
          : ''),
      actions,
    };
  }

  return {
    title:
      level === 'interim_1h'
        ? '1-hour progress update'
        : '2-hour status update',
    body:
      summary +
      (level === 'escalate_2h'
        ? ' Our coordinators have been alerted. If you still need blood urgently, please coordinate directly with the hospital blood bank as well.'
        : ' We are continuing to search for matching donors.'),
    actions,
  };
}

export function buildStandbyFollowupMessage(
  request: BloodRequest,
  hospitalName = 'the hospital',
): OutboundMessage {
  return {
    title: 'Still need blood?',
    body:
      `Request ${request.id} (${renderBloodType(request.bloodType)}, ${request.unitsNeeded} unit(s) at ${hospitalName}) ` +
      'is currently on STANDBY with alerts paused.\n\n' +
      'Did you receive the blood, or should we alert more donors?',
    actions: [
      {
        kind: 'generic',
        label: '🔄 Still need — alert more donors',
        payload: `reopen:${request.id}`,
      },
      {
        kind: 'generic',
        label: '✅ Arranged — Close',
        payload: `close:${request.id}`,
      },
    ],
  };
}
