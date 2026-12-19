/**
 * Central platform-agnostic conversation orchestrator for KuruthiThozhan.
 *
 * Connects the hexagonal ports (`StorageRepositories`, `PlatformAdapter`,
 * `KeyProvider`) with all domain modules and services. Switching from Telegram
 * to WhatsApp only requires registering `WhatsAppAdapter` — none of this logic
 * knows any platform wire format.
 */

import { randomUUID } from 'node:crypto';
import type {
  InboundMessage,
  OutboundAction,
  OutboundMessage,
  PlatformAdapter,
  PlatformId,
} from '../adapters/port.js';
import { parseBloodType, renderBloodType } from '../domain/bloodType.js';
import type {
  Alert,
  AlertId,
  BloodRequest,
  DonorId,
  DonorProfile,
  Hospital,
  InteractionId,
  LegitimacyReportId,
  Location,
  RequestId,
} from '../domain/entities.js';
import { match, rankByTier, type MatchCandidate } from '../domain/matching.js';
import type { Platform, RequestStatus } from '../domain/types.js';
import {
  buildAlert,
  evaluateDispatchExpansion,
  selectBroadcastBatchWithStats,
} from '../services/alert.js';
import {
  expireAlert,
  isDueForExpiry,
  manualClose,
  onFulfilled,
  recordResponse,
} from '../services/alertLifecycle.js';
import { deliverWithRetry } from '../services/delivery.js';
import { hashPhone } from '../services/identity.js';
import {
  anonymizedMatchCount,
  decryptLocation,
  encryptLocation,
  revealOnAccept,
  retentionCutoff,
  type KeyProvider,
} from '../services/privacy.js';
import {
  expireCooldowns,
  setAvailability,
  setPersonalCooldown,
  updateProfile,
} from '../services/profile.js';
import { evaluateSuspension, recordLegitimacyReport } from '../services/rateLimit.js';
import { createBloodRequest } from '../services/request.js';
import {
  evaluateEscalation,
  onAccept,
  onDecline,
  onExpire,
  status as computeStatusCounts,
  type EscalationLevel,
} from '../services/tracking.js';
import type { StorageRepositories } from '../storage/repositories.js';
import {
  RegistrationService,
  type RegistrationSession,
} from './registration.js';
import {
  RequestFlowService,
  type RequestFlowSession,
} from './requestFlow.js';

export const SESSION_IDLE_TIMEOUT_MS = 15 * 60 * 1000;

type ActiveSession =
  | {
      readonly kind: 'registration';
      readonly state: RegistrationSession;
      readonly lastActivityMs: number;
    }
  | {
      readonly kind: 'request';
      readonly state: RequestFlowSession;
      readonly lastActivityMs: number;
    }
  | {
      readonly kind: 'awaiting_eta';
      readonly alertId: AlertId;
      readonly requestId: RequestId;
      readonly lastActivityMs: number;
    }
  | {
      readonly kind: 'awaiting_share_contact';
      readonly alertId: AlertId;
      readonly requestId: RequestId;
      readonly etaMinutes: number;
      readonly lastActivityMs: number;
    }
  | {
      readonly kind: 'awaiting_personal_cooldown';
      readonly lastActivityMs: number;
    }
  | {
      readonly kind: 'awaiting_donation_date';
      readonly lastActivityMs: number;
    }
  | {
      readonly kind: 'profile_update_blood';
      readonly lastActivityMs: number;
    }
  | {
      readonly kind: 'profile_update_location';
      readonly lastActivityMs: number;
    }
  | {
      readonly kind: 'awaiting_delete_confirm';
      readonly lastActivityMs: number;
    };

export interface OrchestratorDeps {
  readonly storage: StorageRepositories;
  readonly adapters: ReadonlyMap<Platform, PlatformAdapter>;
  readonly keyProvider: KeyProvider;
  readonly keyRef: string;
  readonly phoneHashSalt: string;
  readonly resolveLocation?: (name: string) => Location | null;
  readonly now?: () => Date;
  readonly retrySleep?: (ms: number) => Promise<void>;
}

const ACTIVE_REQUEST_STATUSES: readonly RequestStatus[] = [
  'OPEN',
  'PARTIALLY_FULFILLED',
];

function sessionKey(platform: Platform, senderId: PlatformId): string {
  return `${platform}:${senderId}`;
}

/** Format a phone number with leading `+` so Telegram auto-links it for 1-tap dialing. */
function formatDialablePhone(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 7) return undefined;
  if (trimmed.startsWith('+')) return `+${digits}`;
  if (digits.length === 10) return `+91${digits}`;
  return `+${digits}`;
}

export class ConversationOrchestrator {
  private readonly storage: StorageRepositories;
  private readonly adapters: ReadonlyMap<Platform, PlatformAdapter>;
  private readonly keyProvider: KeyProvider;
  private readonly keyRef: string;
  private readonly phoneHashSalt: string;
  private readonly resolveLocation: (name: string) => Location | null;
  private readonly nowFn: () => Date;
  private readonly retrySleep: (ms: number) => Promise<void>;

  private readonly registrationService: RegistrationService;
  private readonly requestFlowService: RequestFlowService;
  private readonly sessions = new Map<string, ActiveSession>();
  private readonly escalationSent = new Map<RequestId, Set<EscalationLevel>>();

  constructor(deps: OrchestratorDeps) {
    this.storage = deps.storage;
    this.adapters = deps.adapters;
    this.keyProvider = deps.keyProvider;
    this.keyRef = deps.keyRef;
    this.phoneHashSalt = deps.phoneHashSalt;
    this.resolveLocation = deps.resolveLocation ?? (() => null);
    this.nowFn = deps.now ?? (() => new Date());
    this.retrySleep =
      deps.retrySleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));

    this.registrationService = new RegistrationService({
      resolveLocation: this.resolveLocation,
      findExistingAccount: (platform, senderId) =>
        this.storage.donors.findByPlatformAccount(platform, senderId),
      requireContact: true,
      requireGpsOnly: true,
    });

    this.requestFlowService = new RequestFlowService({
      listHospitals: () => this.storage.hospitals.listAll(),
    });
  }

  /** Send a normalized message to a specific platform recipient. */
  private async sendTo(
    platform: Platform,
    recipient: PlatformId,
    msg: OutboundMessage,
  ): Promise<void> {
    const adapter = this.adapters.get(platform);
    if (adapter === undefined) return;
    const result = await adapter.send(recipient, adapter.render(msg));
    if (!result.ok) {
      console.error(
        `[KuruthiThozhan] Send failed (${platform} → ${recipient}): ${result.error ?? 'unknown error'}`,
      );
    }
  }

  /** Deliver an alert/notification to a donor with retry & platform failover. */
  private async deliverToDonor(
    donor: DonorProfile,
    msg: OutboundMessage,
  ): Promise<boolean> {
    const accounts = this.storage.donors.listPlatformAccounts(donor.id);
    if (accounts.length === 0) return false;

    const result = await deliverWithRetry(msg, donor, accounts, {
      adapters: this.adapters,
      now: () => this.nowFn().getTime(),
      delay: this.retrySleep,
    });
    return result.ok;
  }

  /** Notify all active coordinators on a platform (or all platforms). */
  private async notifyCoordinators(msg: OutboundMessage): Promise<void> {
    const coordinators = this.storage.coordinators.listActive();
    for (const coord of coordinators) {
      await this.sendTo(coord.platform, coord.platformId, msg);
    }
  }

  private isTrustedRequester(platform: Platform, senderId: PlatformId): boolean {
    const coord = this.storage.coordinators.find(platform, senderId);
    return coord !== undefined && coord.active;
  }

  private expireIdleSession(
    key: string,
    nowMs: number,
  ): ActiveSession | undefined {
    const existing = this.sessions.get(key);
    if (existing === undefined) return undefined;
    if (nowMs - existing.lastActivityMs >= SESSION_IDLE_TIMEOUT_MS) {
      this.sessions.delete(key);
      return undefined;
    }
    return existing;
  }

  /**
   * Process a single normalized inbound message from any platform adapter.
   */
  public async handle(inbound: InboundMessage): Promise<void> {
    const { platform, senderId } = inbound;
    if (!senderId) return;

    const now = this.nowFn();
    const key = sessionKey(platform, senderId);

    // Update last-interacted platform for existing donors (Req 7.5).
    const existingDonor = this.storage.donors.findByPlatformAccount(
      platform,
      senderId,
    );
    if (existingDonor !== undefined) {
      if (existingDonor.lastInteractedPlatform !== platform) {
        this.storage.donors.save({
          ...existingDonor,
          lastInteractedPlatform: platform,
        });
      }
    }

    // 1. Always handle alert & coordinator inline actions first (even mid-session).
    if (inbound.kind === 'action' && inbound.actionPayload !== undefined) {
      const payload = inbound.actionPayload;
      if (
        payload.startsWith('accept:') ||
        payload.startsWith('decline:') ||
        payload.startsWith('report:') ||
        payload.startsWith('cooldown:')
      ) {
        await this.handleDonorAlertAction(inbound, payload, now);
        return;
      }
      if (payload.startsWith('coord:')) {
        await this.handleCoordinatorAction(inbound, payload, now);
        return;
      }
      if (payload.startsWith('status:')) {
        await this.handleStatusAction(inbound, payload, now);
        return;
      }
      if (payload.startsWith('profile:')) {
        await this.handleProfileAction(inbound, payload);
        return;
      }
      if (payload.startsWith('close:')) {
        await this.handleCloseAction(inbound, payload, now);
        return;
      }
      if (payload.startsWith('delete:')) {
        await this.handleDeleteAction(inbound, payload);
        return;
      }
      if (
        payload.startsWith('donate_confirm:') ||
        payload.startsWith('donate_skip:')
      ) {
        await this.handleDonationConfirmAction(inbound, payload, now);
        return;
      }
    }

    const text = inbound.kind === 'text' ? (inbound.text?.trim() ?? '') : '';

    // 2. Top-level commands always start cleanly (clearing any stale session).
    if (text.startsWith('/help')) {
      this.sessions.delete(key);
      await this.sendHelp(platform, senderId);
      return;
    }
    if (text.startsWith('/myid')) {
      await this.sendTo(platform, senderId, {
        title: 'Your Chat ID',
        body: `Your ${platform} chat ID is: ${senderId}\n\nUse this numeric ID in ADMIN_TELEGRAM_IDS or COORDINATOR_TELEGRAM_IDS.`,
      });
      return;
    }
    if (text.startsWith('/start')) {
      this.sessions.delete(key);
      const chapterParam = text.split(/\s+/)[1];
      const transition = this.registrationService.start(
        platform,
        senderId,
        chapterParam,
      );
      if (transition.session.step !== 'existing_account') {
        this.sessions.set(key, {
          kind: 'registration',
          state: transition.session,
          lastActivityMs: now.getTime(),
        });
      }
      for (const msg of transition.messages) {
        await this.sendTo(platform, senderId, msg);
      }
      return;
    }
    if (text.startsWith('/request') || text.startsWith('/emergency')) {
      this.sessions.delete(key);
      const trusted = this.isTrustedRequester(platform, senderId);
      const transition = this.requestFlowService.start(
        platform,
        senderId,
        trusted,
      );
      if (transition.session.step !== 'aborted') {
        this.sessions.set(key, {
          kind: 'request',
          state: transition.session,
          lastActivityMs: now.getTime(),
        });
      }
      for (const msg of transition.messages) {
        await this.sendTo(platform, senderId, msg);
      }
      return;
    }
    if (text.startsWith('/status')) {
      this.sessions.delete(key);
      await this.sendStatusMenu(platform, senderId);
      return;
    }
    if (text.startsWith('/profile')) {
      this.sessions.delete(key);
      await this.sendProfileView(platform, senderId);
      return;
    }
    if (text.startsWith('/close')) {
      this.sessions.delete(key);
      await this.sendCloseMenu(platform, senderId);
      return;
    }
    if (text.startsWith('/stats')) {
      this.sessions.delete(key);
      await this.sendStats(platform, senderId);
      return;
    }
    if (text.startsWith('/delete')) {
      this.sessions.delete(key);
      await this.sendDeleteConfirm(platform, senderId, now);
      return;
    }
    if (text === '/cancel') {
      const had = this.sessions.delete(key);
      await this.sendTo(platform, senderId, {
        body: had
          ? 'Current action cancelled.'
          : 'No active action to cancel. Send /help to see commands.',
      });
      return;
    }

    // 3. Check active session (enforce 15-min idle timeout, discarding partial data).
    const active = this.expireIdleSession(key, now.getTime());
    if (active === undefined) {
      if (this.sessions.has(key)) {
        // Already deleted inside expireIdleSession
      }
      await this.sendTo(platform, senderId, {
        body: 'Send /start to register, /request to raise a blood request, or /help for all commands.',
      });
      return;
    }

    switch (active.kind) {
      case 'registration':
        await this.advanceRegistration(key, active.state, inbound, now);
        break;
      case 'request':
        await this.advanceRequestFlow(key, active.state, inbound, now);
        break;
      case 'awaiting_eta':
        await this.handleEtaReply(
          key,
          active.alertId,
          active.requestId,
          inbound,
          now,
        );
        break;
      case 'awaiting_share_contact':
        await this.handleShareContactReply(
          key,
          active.alertId,
          active.requestId,
          active.etaMinutes,
          inbound,
        );
        break;
      case 'awaiting_personal_cooldown':
        await this.handlePersonalCooldownReply(key, inbound, now);
        break;
      case 'awaiting_donation_date':
        await this.handleDonationDateReply(key, inbound, now);
        break;
      case 'profile_update_blood':
        await this.handleProfileBloodReply(key, inbound);
        break;
      case 'profile_update_location':
        await this.handleProfileLocationReply(key, inbound);
        break;
      case 'awaiting_delete_confirm':
        await this.sendDeleteConfirm(platform, senderId, now);
        break;
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Registration & cross-platform identity                                   */
  /* ------------------------------------------------------------------------ */

  private async advanceRegistration(
    key: string,
    session: RegistrationSession,
    inbound: InboundMessage,
    now: Date,
  ): Promise<void> {
    const transition = this.registrationService.handle(session, inbound);
    const { platform, senderId } = inbound;

    if (
      transition.session.step === 'completed' ||
      transition.session.step === 'aborted'
    ) {
      this.sessions.delete(key);
    } else {
      this.sessions.set(key, {
        kind: 'registration',
        state: transition.session,
        lastActivityMs: now.getTime(),
      });
    }

    const collected = this.registrationService.collected(transition.session);
    if (collected !== null) {
      // Hash phone immediately — never persist plaintext phone number.
      const phoneInput = collected.contactPhone ?? `${platform}:${senderId}`;
      const phoneHash = hashPhone(phoneInput, this.phoneHashSalt);
      const existingByPhone = this.storage.donors.findByPhoneHash(phoneHash);

      if (existingByPhone !== undefined) {
        this.storage.donors.linkPlatformAccount({
          platform,
          platformId: senderId,
          donorId: existingByPhone.id,
        });
        this.storage.donors.save({
          ...existingByPhone,
          bloodType: collected.bloodType,
          location: encryptLocation(
            collected.location,
            this.keyRef,
            this.keyProvider,
          ),
          lastInteractedPlatform: platform,
          consent: true,
          ...(collected.chapterId !== undefined
            ? { chapterId: collected.chapterId }
            : {}),
        });
        await this.sendTo(platform, senderId, {
          title: 'Account linked',
          body:
            `Your ${platform} account has been linked to your existing donor profile ` +
            `(${renderBloodType(collected.bloodType)}). You will not receive duplicate alerts across platforms.`,
        });
        return;
      }

      const donorId = `donor-${randomUUID().slice(0, 8)}` as DonorId;
      const encryptedLocation = encryptLocation(
        collected.location,
        this.keyRef,
        this.keyProvider,
      );
      const donor: DonorProfile = {
        id: donorId,
        phoneHash,
        bloodType: collected.bloodType,
        location: encryptedLocation,
        status: 'available',
        preferredPlatform: platform,
        lastInteractedPlatform: platform,
        consent: true,
        ...(collected.chapterId !== undefined
          ? { chapterId: collected.chapterId }
          : {}),
      };
      this.storage.donors.save(donor);
      this.storage.donors.linkPlatformAccount({
        platform,
        platformId: senderId,
        donorId,
      });
    }

    for (const msg of transition.messages) {
      await this.sendTo(platform, senderId, msg);
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Request creation, dedup/spam checks & coordinator approval               */
  /* ------------------------------------------------------------------------ */

  private async advanceRequestFlow(
    key: string,
    session: RequestFlowSession,
    inbound: InboundMessage,
    now: Date,
  ): Promise<void> {
    const transition = this.requestFlowService.handle(session, inbound);
    const { platform, senderId } = inbound;

    if (
      transition.session.step === 'completed' ||
      transition.session.step === 'aborted'
    ) {
      this.sessions.delete(key);
    } else {
      this.sessions.set(key, {
        kind: 'request',
        state: transition.session,
        lastActivityMs: now.getTime(),
      });
    }

    for (const msg of transition.messages) {
      await this.sendTo(platform, senderId, msg);
    }

    const draft = this.requestFlowService.collected(transition.session);
    if (draft === null) return;

    const hospital = this.storage.hospitals.findById(draft.hospitalId);
    if (hospital === undefined) {
      await this.sendTo(platform, senderId, {
        body: 'Selected hospital could not be found. Please start again with /request.',
      });
      return;
    }

    const result = createBloodRequest(
      {
        hospital,
        bloodType: draft.bloodType,
        unitsNeeded: draft.unitsNeeded,
        urgency: draft.urgency,
        requesterPlatform: platform,
        requesterPlatformId: senderId,
        ...(draft.requesterContact !== undefined
          ? { requesterContact: draft.requesterContact }
          : {}),
        requesterLocation: draft.requesterLocation,
        patientRef: draft.patientRef,
        ...(draft.slipPhotoFileId !== undefined
          ? { slipPhotoFileId: draft.slipPhotoFileId }
          : {}),
        trusted: session.trusted,
      },
      {
        hospitals: this.storage.hospitals.listAll(),
        existingRequests: this.storage.requests.listAll(),
        now,
      },
    );

    if (!result.ok) {
      const reasons = result.errors.map((e) => `• ${e.message}`).join('\n');
      await this.sendTo(platform, senderId, {
        title: 'Request validation failed',
        body: reasons,
      });
      return;
    }

    const request = result.request;
    this.storage.requests.save(request);

    if (result.needsApproval) {
      const flagLine = result.flagged
        ? `\n⚠️ Flagged: ${result.flaggedReason ?? 'Needs review'}`
        : '';
      await this.sendTo(platform, senderId, {
        title: 'Request submitted for approval',
        body:
          `Request ${request.id} (${renderBloodType(request.bloodType)}, ${request.unitsNeeded} unit(s) at ${hospital.name}) ` +
          `has been sent to verified coordinators for quick review.${result.flagged ? '\nNote: flagged for duplicate/location check.' : ''}`,
      });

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
      if (dialablePhone !== undefined) {
        const waDigits = dialablePhone.replace(/\D/g, '');
        if (waDigits.length >= 10) {
          approvalActions.unshift({
            kind: 'generic',
            label: `📞 Call / WhatsApp ${dialablePhone}`,
            payload: `call:${request.id}`,
            url: `https://wa.me/${waDigits}`,
          });
        }
      }

      const approvalMsg: OutboundMessage = {
        title: result.flagged
          ? '⚠️ FLAGGED Blood Request — Review Required'
          : 'New Public Blood Request — Approval Needed',
        body:
          `Request ID: ${request.id}\n` +
          `Hospital: ${hospital.name}\n` +
          `Blood Type: ${renderBloodType(request.bloodType)}\n` +
          `Units: ${request.unitsNeeded}\n` +
          `Urgency: ${request.urgency.toUpperCase()}\n` +
          `Requester contact: ${dialablePhone ?? 'Not provided'}\n` +
          `Patient/Ward (internal only): ${request.patientRef ?? 'N/A'}\n` +
          `Requester pin: ${request.requesterLocation?.lat.toFixed(4)}, ${request.requesterLocation?.lng.toFixed(4)}` +
          flagLine,
        ...(request.slipPhotoFileId !== undefined
          ? { photoFileId: request.slipPhotoFileId }
          : {}),
        actions: approvalActions,
      };
      await this.notifyCoordinators(approvalMsg);
      return;
    }

    // Verified coordinator / hospital with no duplicate flag → dispatch immediately.
    const dispatch = await this.dispatchWave(request, hospital, now);
    const capNote =
      dispatch.skippedByCap > 0
        ? ` (${dispatch.skippedByCap} skipped: 24h alert cap)`
        : '';
    await this.sendTo(platform, senderId, {
      title: 'Emergency Dispatch Active',
      body:
        `Request ID: ${request.id}\n` +
        `Hospital: ${hospital.name}\n` +
        `Requirement: ${renderBloodType(request.bloodType)} (${request.unitsNeeded} unit(s), ${request.urgency})\n` +
        `Matched donors alerted: ${dispatch.sentCount} (anonymized)${capNote}\n` +
        `Search radius: ${request.currentRadiusKm} km (EXACT match first; compatible tier opens after 15 min if unfilled).`,
    });
  }

  private async handleCoordinatorAction(
    inbound: InboundMessage,
    payload: string,
    now: Date,
  ): Promise<void> {
    const { platform, senderId } = inbound;
    if (!this.isTrustedRequester(platform, senderId)) {
      await this.sendTo(platform, senderId, {
        body: 'Only verified coordinators can approve or reject requests.',
      });
      return;
    }

    const parts = payload.split(':');
    const verb = parts[1];
    const requestId = parts[2] as RequestId | undefined;
    if (requestId === undefined) return;

    const req = this.storage.requests.findById(requestId);
    if (req === undefined) {
      await this.sendTo(platform, senderId, { body: 'Request not found.' });
      return;
    }
    if (req.status !== 'PENDING_APPROVAL') {
      await this.sendTo(platform, senderId, {
        body: `Request ${req.id} is already ${req.status}.`,
      });
      return;
    }

    if (verb === 'reject') {
      this.storage.requests.save({
        ...req,
        status: 'REJECTED',
        approvedBy: senderId,
      });
      await this.sendTo(platform, senderId, {
        body: `Request ${req.id} rejected.`,
      });
      if (
        req.requesterPlatform !== undefined &&
        req.requesterPlatformId !== undefined
      ) {
        await this.sendTo(req.requesterPlatform, req.requesterPlatformId, {
          title: 'Request not approved',
          body: `Your blood request ${req.id} was not approved by a coordinator.`,
        });
      }
      return;
    }

    if (verb === 'approve') {
      const opened: BloodRequest = {
        ...req,
        status: 'OPEN',
        approvedBy: senderId,
      };
      this.storage.requests.save(opened);

      const hospital = this.storage.hospitals.findById(opened.hospitalId);
      const dispatch =
        hospital !== undefined
          ? await this.dispatchWave(opened, hospital, now)
          : { sentCount: 0, skippedByCap: 0 };
      const capNote =
        dispatch.skippedByCap > 0
          ? ` (${dispatch.skippedByCap} skipped: 24h alert cap)`
          : '';

      await this.sendTo(platform, senderId, {
        body: `Request ${opened.id} approved and dispatched to ${dispatch.sentCount} eligible donor(s).${capNote}`,
      });

      if (
        opened.requesterPlatform !== undefined &&
        opened.requesterPlatformId !== undefined
      ) {
        await this.sendTo(opened.requesterPlatform, opened.requesterPlatformId, {
          title: 'Request approved & dispatched',
          body:
            `Your blood request ${opened.id} has been approved.\n` +
            `Matched donors alerted: ${dispatch.sentCount} (anonymized)${capNote}\n` +
            `Radius: ${opened.currentRadiusKm} km.`,
        });
      }
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Dispatch engine (uses domain matching, privacy, rate limit, alerts)      */
  /* ------------------------------------------------------------------------ */

  private async dispatchWave(
    request: BloodRequest,
    hospital: Hospital,
    now: Date,
  ): Promise<{ readonly sentCount: number; readonly skippedByCap: number }> {
    const allDonors = this.storage.donors.listAll();
    const activeRequestIds = new Set(
      this.storage.requests
        .listByStatuses(ACTIVE_REQUEST_STATUSES)
        .map((r) => r.id),
    );
    const committedDonorIds = new Set<DonorId>();
    for (const rid of activeRequestIds) {
      if (rid === request.id) continue;
      for (const a of this.storage.alerts.listByRequest(rid)) {
        if (a.state === 'ACCEPTED') {
          committedDonorIds.add(a.donorId);
        }
      }
    }

    // Exclude the requester themselves from receiving their own alert.
    const requesterDonorId =
      request.requesterPlatform !== undefined &&
      request.requesterPlatformId !== undefined
        ? this.storage.donors.findByPlatformAccount(
            request.requesterPlatform,
            request.requesterPlatformId,
          )?.id
        : undefined;

    // Decrypt locations strictly inside matching computation (Req 6.1).
    const candidates: MatchCandidate[] = [];
    for (const donor of allDonors) {
      if (requesterDonorId !== undefined && donor.id === requesterDonorId) {
        continue;
      }
      try {
        const location = decryptLocation(donor.location, this.keyProvider);
        candidates.push({
          donor,
          location,
          committedToActiveRequest: committedDonorIds.has(donor.id),
        });
      } catch {
        // Skip records that fail decryption.
      }
    }

    const matched = match(request, candidates, request.currentRadiusKm, now);
    const tiered = rankByTier(matched.matches, request.bloodType);
    const existingAlerts = this.storage.alerts.listByRequest(request.id);
    const allAlerts = [
      ...this.storage.alerts.listByState('SENT'),
      ...this.storage.alerts.listByState('ACCEPTED'),
      ...this.storage.alerts.listByState('DECLINED'),
      ...this.storage.alerts.listByState('EXPIRED'),
      ...this.storage.alerts.listByState('SUPERSEDED'),
    ];
    const { batch, skippedByCap } = selectBroadcastBatchWithStats(
      request,
      tiered,
      existingAlerts,
      allAlerts,
      request.hospitalLocation,
      now,
      request.tierStage ?? 'EXACT',
    );

    let sent = 0;
    for (const item of batch) {
      const alertId = `alert-${randomUUID().slice(0, 8)}` as AlertId;
      const msg = buildAlert(request, item.donor, item.tier, {
        hospitalName: hospital.name,
        distanceKm: item.distanceKm,
      });

      const ok = await this.deliverToDonor(item.donor, msg);
      if (ok) {
        const alert: Alert = {
          id: alertId,
          requestId: request.id,
          donorId: item.donor.id,
          tier: item.tier,
          state: 'SENT',
          sentAt: now,
        };
        this.storage.alerts.save(alert);
        this.storage.interactions.save({
          id: `int-${randomUUID().slice(0, 8)}` as InteractionId,
          donorId: item.donor.id,
          requestId: request.id,
          type: 'ALERT_SENT',
          createdAt: now,
        });
        sent += 1;
      }
    }

    this.storage.requests.save({
      ...request,
      lastDispatchedAt: now,
    });

    // Privacy check: callers only ever receive anonymized counts.
    return {
      sentCount: anonymizedMatchCount(batch.slice(0, sent)),
      skippedByCap,
    };
  }

  /* ------------------------------------------------------------------------ */
  /* Donor alert response (accept / ETA / decline / report fake)              */
  /* ------------------------------------------------------------------------ */

  private async handleDonorAlertAction(
    inbound: InboundMessage,
    payload: string,
    now: Date,
  ): Promise<void> {
    const { platform, senderId } = inbound;
    const parts = payload.split(':');
    const verb = parts[0];
    const requestId = parts[1] as RequestId | undefined;
    const donorId = parts[2] as DonorId | undefined;
    if (requestId === undefined || donorId === undefined) return;

    const request = this.storage.requests.findById(requestId);
    const alert = this.storage.alerts.findByRequestAndDonor(requestId, donorId);
    const donor = this.storage.donors.findById(donorId);
    if (request === undefined || alert === undefined || donor === undefined) {
      await this.sendTo(platform, senderId, {
        body: 'This alert is no longer available.',
      });
      return;
    }

    if (verb === 'report') {
      const newReport = {
        id: `rep-${randomUUID().slice(0, 8)}` as LegitimacyReportId,
        hospitalId: request.hospitalId,
        donorId,
        requestId: request.id,
        createdAt: now,
      };
      this.storage.reports.save(newReport);
      const hospital = this.storage.hospitals.findById(request.hospitalId);
      if (hospital !== undefined) {
        const existingReports = this.storage.reports.listByHospital(hospital.id);
        const updatedReports = recordLegitimacyReport(existingReports, newReport);
        const outcome = evaluateSuspension(
          hospital,
          updatedReports,
          this.storage.requests.listAll(),
          now,
        );
        if (
          outcome.decision === 'suspended' &&
          outcome.suspendedHospital !== undefined
        ) {
          this.storage.hospitals.save(outcome.suspendedHospital);
          for (const reqId of outcome.cancelledRequestIds ?? []) {
            const targetReq = this.storage.requests.findById(reqId);
            if (targetReq !== undefined) {
              this.storage.requests.save({ ...targetReq, status: 'CLOSED' });
            }
          }
          if (outcome.adminNotification !== undefined) {
            await this.notifyCoordinators(outcome.adminNotification);
          }
        } else if (
          outcome.decision === 'review_flag' &&
          outcome.adminNotification !== undefined
        ) {
          await this.notifyCoordinators(outcome.adminNotification);
        }
      }
      await this.sendTo(platform, senderId, {
        body: 'Thank you. Your report has been recorded and coordinators have been notified.',
      });
      return;
    }

    if (verb === 'cooldown') {
      // Decline the alert cleanly if it is still awaiting a response.
      if (alert.state === 'SENT') {
        const outcome = recordResponse(alert, { kind: 'decline' });
        if (outcome.kind === 'declined') {
          this.storage.alerts.save(outcome.alert);
          this.storage.interactions.save({
            id: `int-${randomUUID().slice(0, 8)}` as InteractionId,
            donorId,
            requestId,
            type: 'DECLINED',
            createdAt: now,
          });
          const updatedAlerts = this.storage.alerts.listByRequest(requestId);
          const track = onDecline(request, updatedAlerts);
          if (track.statusChanged) {
            this.storage.requests.save(track.request);
          }
        }
      }

      await this.sendTo(platform, senderId, {
        title: 'Set Cooldown (max 3 months)',
        body: 'Alert declined. Pick a cooldown duration — you return to available automatically (no reason needed):',
        actions: [
          { kind: 'generic', label: '7 days', payload: 'status:days:7' },
          { kind: 'generic', label: '30 days', payload: 'status:days:30' },
          {
            kind: 'generic',
            label: '56 days (donated)',
            payload: 'status:days:56',
          },
          {
            kind: 'generic',
            label: '90 days (3 months)',
            payload: 'status:days:90',
          },
          {
            kind: 'generic',
            label: 'Custom days (1–90)',
            payload: 'status:personal_cooldown',
          },
        ],
      });
      return;
    }

    // Late tap after request already locked / closed / expired.
    if (
      request.status === 'FULFILLED' ||
      request.status === 'CLOSED' ||
      request.status === 'EXPIRED'
    ) {
      await this.sendTo(platform, senderId, {
        body: `Thank you for responding! Request ${request.id} is already ${request.status.toLowerCase()}. You remain available for future emergencies.`,
      });
      return;
    }

    if (alert.state === 'EXPIRED') {
      await this.sendTo(platform, senderId, {
        body: 'This alert has expired. Thank you for responding — you remain available for future emergencies.',
      });
      return;
    }

    if (verb === 'decline') {
      const outcome = recordResponse(alert, { kind: 'decline' });
      if (outcome.kind !== 'declined') return;
      this.storage.alerts.save(outcome.alert);
      this.storage.interactions.save({
        id: `int-${randomUUID().slice(0, 8)}` as InteractionId,
        donorId,
        requestId,
        type: 'DECLINED',
        createdAt: now,
      });
      const updatedAlerts = this.storage.alerts.listByRequest(requestId);
      const track = onDecline(request, updatedAlerts);
      if (track.statusChanged) {
        this.storage.requests.save(track.request);
      }
      await this.sendTo(platform, senderId, {
        body: 'Alert declined. Thank you for responding — you remain available for future emergencies.',
      });
      return;
    }

    if (verb === 'accept') {
      const hospital = this.storage.hospitals.findById(request.hospitalId);
      const hospitalName = hospital?.name ?? 'the hospital';
      const outcome = recordResponse(
        alert,
        { kind: 'accept', etaMinutes: 1 },
        {
          name: hospitalName,
          address: hospital?.address ?? hospitalName,
          ...(hospital?.location !== undefined
            ? { location: hospital.location }
            : {}),
        },
      );
      if (outcome.kind !== 'accepted') return;

      this.storage.alerts.save(outcome.alert);
      this.storage.interactions.save({
        id: `int-${randomUUID().slice(0, 8)}` as InteractionId,
        donorId,
        requestId,
        type: 'ACCEPTED',
        createdAt: now,
      });

      const updatedAlerts = this.storage.alerts.listByRequest(requestId);
      const track = onAccept(request, updatedAlerts);
      this.storage.requests.save(track.request);

      // Prompt donor for ETA.
      this.sessions.set(sessionKey(platform, senderId), {
        kind: 'awaiting_eta',
        alertId: alert.id,
        requestId,
        lastActivityMs: now.getTime(),
      });
      const dialableReqContact = formatDialablePhone(request.requesterContact);
      const contactLine =
        dialableReqContact !== undefined
          ? `\nRequester contact: ${dialableReqContact}`
          : '';
      await this.sendTo(platform, senderId, {
        title: 'Thank you for accepting!',
        body:
          `Hospital: ${hospitalName}\n` +
          `Address: ${hospital?.address ?? 'Check with coordinator'}` +
          contactLine +
          '\n\nWhat is your estimated arrival time in minutes? (e.g., 30)',
      });

      // Auto-lock & notify unresponded donors once accepted === unitsNeeded.
      if (track.fulfilled && track.statusChanged) {
        const fulfilledOutcome = onFulfilled(track.request, updatedAlerts);
        for (const a of fulfilledOutcome.alerts) {
          this.storage.alerts.save(a);
        }
        for (const n of fulfilledOutcome.notifications) {
          const target = this.storage.donors.findById(n.donorId);
          if (target !== undefined) {
            await this.deliverToDonor(target, n.message);
          }
        }
        if (
          track.request.requesterPlatform !== undefined &&
          track.request.requesterPlatformId !== undefined &&
          track.hospitalNotification !== undefined
        ) {
          await this.sendTo(
            track.request.requesterPlatform,
            track.request.requesterPlatformId,
            track.hospitalNotification,
          );
        }
      }
    }
  }

  private async handleEtaReply(
    key: string,
    alertId: AlertId,
    requestId: RequestId,
    inbound: InboundMessage,
    _now: Date,
  ): Promise<void> {
    const { platform, senderId } = inbound;
    const raw = inbound.text?.trim() ?? '';
    const eta = Number.parseInt(raw, 10);
    if (!Number.isFinite(eta) || eta < 1 || eta > 240) {
      await this.sendTo(platform, senderId, {
        body: 'Please reply with your ETA in minutes (a number between 1 and 240).',
      });
      return;
    }

    this.sessions.delete(key);
    const alert = this.storage.alerts.findById(alertId);
    const request = this.storage.requests.findById(requestId);
    if (alert === undefined || request === undefined) return;

    this.storage.alerts.save({ ...alert, etaMinutes: eta });

    // Ask donor consent before sharing their phone contact with the requester.
    this.sessions.set(key, {
      kind: 'awaiting_share_contact',
      alertId,
      requestId,
      etaMinutes: eta,
      lastActivityMs: this.nowFn().getTime(),
    });
    await this.sendTo(platform, senderId, {
      title: 'Share Contact Consent',
      body:
        `ETA ${eta} min recorded.\n\n` +
        'Do you agree to share your phone number with the requester so they can coordinate with you? (Never saved permanently.)',
      inputRequest: 'contact_or_skip',
    });
  }

  private async handleShareContactReply(
    key: string,
    alertId: AlertId,
    requestId: RequestId,
    eta: number,
    inbound: InboundMessage,
  ): Promise<void> {
    const { platform, senderId } = inbound;
    const text = inbound.text?.trim().toLowerCase() ?? '';
    const keepPrivate =
      text.includes('keep private') ||
      text === 'no' ||
      text === 'n' ||
      text === 'skip';
    const sharedPhone =
      inbound.kind === 'contact' && inbound.contactPhone !== undefined
        ? inbound.contactPhone.trim()
        : undefined;

    if (!keepPrivate && sharedPhone === undefined) {
      await this.sendTo(platform, senderId, {
        body: 'Tap "📱 Share my phone number" to share it with the requester, or "🔒 Keep private" to send only your ETA.',
        inputRequest: 'contact_or_skip',
      });
      return;
    }

    this.sessions.delete(key);
    const alert = this.storage.alerts.findById(alertId);
    const request = this.storage.requests.findById(requestId);
    if (alert === undefined || request === undefined) return;

    const donor = this.storage.donors.findById(alert.donorId);
    let revealedId = 'donor';
    if (donor !== undefined) {
      const accounts = this.storage.donors.listPlatformAccounts(donor.id);
      if (accounts.length > 0) {
        // Req 6.4: reveal ONLY platform id, never coordinates.
        revealedId = revealOnAccept(donor, accounts);
      }
    }

    await this.sendTo(platform, senderId, {
      title: 'Thank you!',
      body: sharedPhone !== undefined
        ? `Your ETA (${eta} min) and phone number have been shared with the requester. Safe travels!\n\nYour 56-day cooldown will start only after donation is confirmed.`
        : `Your ETA (${eta} min) has been shared with the requester (phone kept private). Safe travels!\n\nYour 56-day cooldown will start only after donation is confirmed.`,
    });

    if (
      request.requesterPlatform !== undefined &&
      request.requesterPlatformId !== undefined
    ) {
      const hospital = this.storage.hospitals.findById(request.hospitalId);
      const counts = computeStatusCounts(
        request,
        this.storage.alerts.listByRequest(request.id),
      );
      const dialableDonorContact = formatDialablePhone(sharedPhone);
      const contactLine =
        dialableDonorContact !== undefined
          ? `\nDonor contact: ${dialableDonorContact}`
          : '\nDonor contact: kept private by donor';
      await this.sendTo(
        request.requesterPlatform,
        request.requesterPlatformId,
        {
          title: 'Donor en route',
          body:
            `A donor (ID: ${revealedId}) accepted your request at ${hospital?.name ?? 'the hospital'} ` +
            `with ETA ${eta} minutes.` +
            contactLine +
            `\nCommitted: ${counts.accepted} / ${request.unitsNeeded} unit(s).` +
            '\n\nOnce they donate, tap below to start their 56-day cooldown:',
          actions: [
            {
              kind: 'generic',
              label: '🩸 Confirm Donation',
              payload: `donate_confirm:${request.id}:${alert.donorId}`,
            },
            {
              kind: 'generic',
              label: 'Not donated',
              payload: `donate_skip:${request.id}:${alert.donorId}`,
            },
          ],
        },
      );
    }
  }

  private async handleDonationConfirmAction(
    inbound: InboundMessage,
    payload: string,
    now: Date,
  ): Promise<void> {
    const { platform, senderId } = inbound;
    const parts = payload.split(':');
    const verb = parts[0];
    const requestId = parts[1] as RequestId | undefined;
    const donorId = parts[2] as DonorId | undefined;
    if (requestId === undefined || donorId === undefined) return;

    const request = this.storage.requests.findById(requestId);
    const donor = this.storage.donors.findById(donorId);
    if (request === undefined || donor === undefined) {
      await this.sendTo(platform, senderId, {
        body: 'Request or donor record not found.',
      });
      return;
    }

    const authorized =
      this.isTrustedRequester(platform, senderId) ||
      (request.requesterPlatform === platform &&
        request.requesterPlatformId === senderId);
    if (!authorized) {
      await this.sendTo(platform, senderId, {
        body: 'Only the requester or a verified coordinator can confirm a donation.',
      });
      return;
    }

    if (verb === 'donate_skip') {
      await this.sendTo(platform, senderId, {
        body: `Recorded: donor did not donate for ${request.id}. They remain available for future emergencies.`,
      });
      return;
    }

    const res = setAvailability(donor, 'cooldown', now, now);
    if (!res.ok) {
      await this.sendTo(platform, senderId, { body: res.error.message });
      return;
    }

    this.storage.donors.save(res.value);
    const until = res.value.cooldownEndDate?.toISOString().slice(0, 10) ?? '';

    await this.sendTo(platform, senderId, {
      title: 'Donation confirmed',
      body: `Thank you for confirming! Donor cooldown is now active for 56 days (until ${until}).`,
    });

    await this.deliverToDonor(res.value, {
      title: 'Thank you for donating!',
      body: `Your donation for request ${request.id} has been confirmed. Your 56-day recovery cooldown is active until ${until}. You will be notified when you are eligible again.`,
    });
  }

  /* ------------------------------------------------------------------------ */
  /* Donor commands: /status, /profile, /close, /stats, /delete, /help        */
  /* ------------------------------------------------------------------------ */

  private async sendHelp(
    platform: Platform,
    senderId: PlatformId,
  ): Promise<void> {
    await this.sendTo(platform, senderId, {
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
    });
  }

  private async sendStatusMenu(
    platform: Platform,
    senderId: PlatformId,
  ): Promise<void> {
    const donor = this.storage.donors.findByPlatformAccount(platform, senderId);
    if (donor === undefined) {
      await this.sendTo(platform, senderId, {
        body: 'You are not registered yet. Send /start to register as a donor.',
      });
      return;
    }

    const cooldownInfo =
      donor.status === 'cooldown' && donor.cooldownEndDate !== undefined
        ? ` (until ${donor.cooldownEndDate.toISOString().slice(0, 10)})`
        : '';

    const actions: OutboundAction[] = [
      { kind: 'generic', label: 'Available now', payload: 'status:available' },
      { kind: 'generic', label: 'Cooldown: 7 days', payload: 'status:days:7' },
      { kind: 'generic', label: 'Cooldown: 30 days', payload: 'status:days:30' },
      {
        kind: 'generic',
        label: 'Cooldown: 56 days (donated)',
        payload: 'status:days:56',
      },
      {
        kind: 'generic',
        label: 'Cooldown: 90 days (3 months)',
        payload: 'status:days:90',
      },
      {
        kind: 'generic',
        label: 'Custom cooldown (1–90 days)',
        payload: 'status:personal_cooldown',
      },
    ];

    await this.sendTo(platform, senderId, {
      title: 'Donor Availability',
      body: `Current status: ${donor.status}${cooldownInfo}.\nSelect Available or set a cooldown up to 3 months (no reason required; resets automatically):`,
      actions,
    });
  }

  private async handleStatusAction(
    inbound: InboundMessage,
    payload: string,
    now: Date,
  ): Promise<void> {
    const { platform, senderId } = inbound;
    const donor = this.storage.donors.findByPlatformAccount(platform, senderId);
    if (donor === undefined) {
      await this.sendTo(platform, senderId, {
        body: 'Send /start to register first.',
      });
      return;
    }

    const key = sessionKey(platform, senderId);
    if (payload === 'status:available') {
      const res = setAvailability(donor, 'available', now);
      if (res.ok) {
        this.storage.donors.save(res.value);
        await this.sendTo(platform, senderId, {
          body: 'Status updated to: available.',
        });
      }
      return;
    }

    if (payload.startsWith('status:days:')) {
      const days = Number.parseInt(payload.slice('status:days:'.length), 10);
      const res = setPersonalCooldown(donor, days, now);
      if (res.ok) {
        this.storage.donors.save(res.value);
        await this.sendTo(platform, senderId, {
          body: `Status set to cooldown for ${days} day(s), until ${res.value.cooldownEndDate?.toISOString().slice(0, 10)}. You will be notified automatically when it ends.`,
        });
      }
      return;
    }

    if (payload === 'status:personal_cooldown') {
      this.sessions.set(key, {
        kind: 'awaiting_personal_cooldown',
        lastActivityMs: now.getTime(),
      });
      await this.sendTo(platform, senderId, {
        body: 'How many days would you like to stay on cooldown? (Whole number, 1–90 days / max 3 months. No reason needed.)',
      });
      return;
    }

    if (payload === 'status:donation_cooldown') {
      this.sessions.set(key, {
        kind: 'awaiting_donation_date',
        lastActivityMs: now.getTime(),
      });
      await this.sendTo(platform, senderId, {
        body: 'Enter your last donation date as YYYY-MM-DD (today or up to 56 days ago):',
      });
    }
  }

  private async handlePersonalCooldownReply(
    key: string,
    inbound: InboundMessage,
    now: Date,
  ): Promise<void> {
    const { platform, senderId } = inbound;
    const donor = this.storage.donors.findByPlatformAccount(platform, senderId);
    if (donor === undefined) {
      this.sessions.delete(key);
      return;
    }
    const days = Number.parseInt(inbound.text?.trim() ?? '', 10);
    const res = setPersonalCooldown(donor, days, now);
    if (!res.ok) {
      await this.sendTo(platform, senderId, { body: res.error.message });
      return;
    }
    this.sessions.delete(key);
    this.storage.donors.save(res.value);
    await this.sendTo(platform, senderId, {
      body: `Status set to cooldown until ${res.value.cooldownEndDate?.toISOString().slice(0, 10)}. You will be notified automatically when it ends.`,
    });
  }

  private async handleDonationDateReply(
    key: string,
    inbound: InboundMessage,
    now: Date,
  ): Promise<void> {
    const { platform, senderId } = inbound;
    const donor = this.storage.donors.findByPlatformAccount(platform, senderId);
    if (donor === undefined) {
      this.sessions.delete(key);
      return;
    }
    const raw = inbound.text?.trim() ?? '';
    const date = /^\d{4}-\d{2}-\d{2}$/.test(raw)
      ? new Date(`${raw}T00:00:00Z`)
      : new Date(NaN);
    const res = setAvailability(donor, 'cooldown', now, date);
    if (!res.ok) {
      await this.sendTo(platform, senderId, { body: res.error.message });
      return;
    }
    this.sessions.delete(key);
    this.storage.donors.save(res.value);
    await this.sendTo(platform, senderId, {
      body: `Donation logged! 56-day cooldown active until ${res.value.cooldownEndDate?.toISOString().slice(0, 10)}.`,
    });
  }

  private async sendProfileView(
    platform: Platform,
    senderId: PlatformId,
  ): Promise<void> {
    const donor = this.storage.donors.findByPlatformAccount(platform, senderId);
    if (donor === undefined) {
      await this.sendTo(platform, senderId, {
        body: 'No profile found. Send /start to register.',
      });
      return;
    }
    const accounts = this.storage.donors.listPlatformAccounts(donor.id);
    const chapterLine =
      donor.chapterId !== undefined ? `\n• Chapter: ${donor.chapterId}` : '';
    const cooldownLine =
      donor.status === 'cooldown' && donor.cooldownEndDate !== undefined
        ? ` (until ${donor.cooldownEndDate.toISOString().slice(0, 10)})`
        : '';

    await this.sendTo(platform, senderId, {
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
    });
  }

  private async handleProfileAction(
    inbound: InboundMessage,
    payload: string,
  ): Promise<void> {
    const { platform, senderId } = inbound;
    const key = sessionKey(platform, senderId);
    const now = this.nowFn();

    if (payload === 'profile:availability') {
      await this.sendStatusMenu(platform, senderId);
      return;
    }
    if (payload === 'profile:blood') {
      this.sessions.set(key, {
        kind: 'profile_update_blood',
        lastActivityMs: now.getTime(),
      });
      await this.sendTo(platform, senderId, {
        body: 'Reply with your new blood type (A+, A-, B+, B-, AB+, AB-, O+, O-):',
      });
      return;
    }
    if (payload === 'profile:location') {
      this.sessions.set(key, {
        kind: 'profile_update_location',
        lastActivityMs: now.getTime(),
      });
      await this.sendTo(platform, senderId, {
        body: 'Tap the "📍 Share GPS location" button at the bottom of your screen (GPS pin required):',
        inputRequest: 'location',
      });
      return;
    }
    if (payload === 'profile:update') {
      await this.sendProfileView(platform, senderId);
    }
  }

  private async handleProfileBloodReply(
    key: string,
    inbound: InboundMessage,
  ): Promise<void> {
    const { platform, senderId } = inbound;
    const donor = this.storage.donors.findByPlatformAccount(platform, senderId);
    if (donor === undefined) {
      this.sessions.delete(key);
      return;
    }
    const parsed = inbound.text !== undefined ? parseBloodType(inbound.text) : null;
    if (parsed === null) {
      await this.sendTo(platform, senderId, {
        body: 'Invalid blood type. Please enter one of: A+, A-, B+, B-, AB+, AB-, O+, O-.',
      });
      return;
    }
    this.sessions.delete(key);
    this.storage.donors.save({ ...donor, bloodType: parsed });
    await this.sendTo(platform, senderId, {
      body: `Blood type updated to ${renderBloodType(parsed)}.`,
    });
  }

  private async handleProfileLocationReply(
    key: string,
    inbound: InboundMessage,
  ): Promise<void> {
    const { platform, senderId } = inbound;
    const donor = this.storage.donors.findByPlatformAccount(platform, senderId);
    if (donor === undefined) {
      this.sessions.delete(key);
      return;
    }
    if (
      inbound.kind !== 'location' ||
      inbound.location === undefined ||
      !Number.isFinite(inbound.location.lat) ||
      !Number.isFinite(inbound.location.lng)
    ) {
      await this.sendTo(platform, senderId, {
        body: 'A GPS pin is required (text names are not accepted). Tap the "📍 Share GPS location" button at the bottom of your screen.',
        inputRequest: 'location',
      });
      return;
    }
    const loc: Location = inbound.location;
    this.sessions.delete(key);
    const updated = updateProfile(donor, {
      location: encryptLocation(loc, this.keyRef, this.keyProvider),
    });
    this.storage.donors.save(updated);
    await this.sendTo(platform, senderId, {
      body: `Location updated to GPS pin (${loc.lat.toFixed(4)}, ${loc.lng.toFixed(4)}) — encrypted at rest.`,
    });
  }

  private async sendCloseMenu(
    platform: Platform,
    senderId: PlatformId,
  ): Promise<void> {
    const isCoord = this.isTrustedRequester(platform, senderId);
    const open = this.storage.requests.listByStatuses([
      'PENDING_APPROVAL',
      'OPEN',
      'PARTIALLY_FULFILLED',
    ]);
    const closable = isCoord
      ? open
      : open.filter(
          (r) =>
            r.requesterPlatform === platform &&
            r.requesterPlatformId === senderId,
        );

    if (closable.length === 0) {
      await this.sendTo(platform, senderId, {
        body: 'You have no active requests to close.',
      });
      return;
    }

    await this.sendTo(platform, senderId, {
      title: 'Close Active Request',
      body: 'Select a request to close:',
      actions: closable.map((r) => ({
        kind: 'generic',
        label: `Close ${r.id} (${renderBloodType(r.bloodType)})`,
        payload: `close:${r.id}`,
      })),
    });
  }

  private async handleCloseAction(
    inbound: InboundMessage,
    payload: string,
    _now: Date,
  ): Promise<void> {
    const { platform, senderId } = inbound;
    const requestId = payload.slice('close:'.length) as RequestId;
    const req = this.storage.requests.findById(requestId);
    if (req === undefined) {
      await this.sendTo(platform, senderId, { body: 'Request not found.' });
      return;
    }

    const authorized =
      this.isTrustedRequester(platform, senderId) ||
      (req.requesterPlatform === platform &&
        req.requesterPlatformId === senderId);
    if (!authorized) {
      await this.sendTo(platform, senderId, {
        body: 'You are not authorized to close this request.',
      });
      return;
    }

    const alerts = this.storage.alerts.listByRequest(req.id);
    const outcome = manualClose(req, alerts);
    this.storage.requests.save(outcome.request);
    for (const a of outcome.alerts) {
      this.storage.alerts.save(a);
    }
    for (const n of outcome.notifications) {
      const donor = this.storage.donors.findById(n.donorId);
      if (donor !== undefined) {
        await this.deliverToDonor(donor, n.message);
      }
    }

    await this.sendTo(platform, senderId, {
      body: `Request ${req.id} closed. Accepted donors have been notified.`,
    });
  }

  private async sendStats(
    platform: Platform,
    senderId: PlatformId,
  ): Promise<void> {
    const coord = this.storage.coordinators.find(platform, senderId);
    const chapterScope = coord?.chapterId;
    const donors =
      chapterScope !== undefined
        ? this.storage.donors.listByChapter(chapterScope)
        : this.storage.donors.listAll();
    const availableCount = donors.filter((d) => d.status === 'available').length;
    const cooldownCount = donors.filter((d) => d.status === 'cooldown').length;

    const requests = this.storage.requests.listAll();
    const activeCount = requests.filter(
      (r) =>
        r.status === 'OPEN' ||
        r.status === 'PARTIALLY_FULFILLED' ||
        r.status === 'PENDING_APPROVAL',
    ).length;
    const fulfilledCount = requests.filter((r) => r.status === 'FULFILLED').length;

    const header =
      chapterScope !== undefined
        ? `Chapter Stats (${chapterScope})`
        : 'Registry Stats';

    await this.sendTo(platform, senderId, {
      title: header,
      body:
        `• Registered donors: ${donors.length}\n` +
        `• Available: ${availableCount}\n` +
        `• On cooldown: ${cooldownCount}\n` +
        `• Active / pending requests: ${activeCount}\n` +
        `• Fulfilled requests: ${fulfilledCount}`,
    });
  }

  private async sendDeleteConfirm(
    platform: Platform,
    senderId: PlatformId,
    now: Date,
  ): Promise<void> {
    const donor = this.storage.donors.findByPlatformAccount(platform, senderId);
    if (donor === undefined) {
      await this.sendTo(platform, senderId, {
        body: 'No donor profile found to delete.',
      });
      return;
    }

    this.sessions.set(sessionKey(platform, senderId), {
      kind: 'awaiting_delete_confirm',
      lastActivityMs: now.getTime(),
    });
    await this.sendTo(platform, senderId, {
      title: 'Delete Donor Profile',
      body: 'This permanently deletes your profile, encrypted location, platform links, and interaction history. Confirm?',
      actions: [
        { kind: 'generic', label: 'Confirm Delete', payload: 'delete:confirm' },
        { kind: 'generic', label: 'Cancel', payload: 'delete:cancel' },
      ],
    });
  }

  private async handleDeleteAction(
    inbound: InboundMessage,
    payload: string,
  ): Promise<void> {
    const { platform, senderId } = inbound;
    this.sessions.delete(sessionKey(platform, senderId));

    if (payload === 'delete:cancel') {
      await this.sendTo(platform, senderId, {
        body: 'Profile deletion cancelled.',
      });
      return;
    }

    const donor = this.storage.donors.findByPlatformAccount(platform, senderId);
    if (donor === undefined) {
      await this.sendTo(platform, senderId, {
        body: 'No donor profile found.',
      });
      return;
    }

    this.storage.donors.deleteDonor(donor.id);
    await this.sendTo(platform, senderId, {
      title: 'Profile deleted',
      body: 'Your donor profile and all associated data have been permanently deleted.',
    });
  }

  /* ------------------------------------------------------------------------ */
  /* Maintenance tick (expiry, expansion, cooldowns, 90d purge, escalation)   */
  /* ------------------------------------------------------------------------ */

  public async runMaintenanceTick(now: Date = this.nowFn()): Promise<void> {
    // 1. Expire idle conversation sessions and notify users.
    const nowMs = now.getTime();
    for (const [key, session] of this.sessions) {
      if (nowMs - session.lastActivityMs >= SESSION_IDLE_TIMEOUT_MS) {
        this.sessions.delete(key);
        const sep = key.indexOf(':');
        if (sep > 0) {
          const platform = key.slice(0, sep) as Platform;
          const senderId = key.slice(sep + 1);
          await this.sendTo(platform, senderId, {
            body: 'Your session expired after 15 minutes of inactivity. Partial data was discarded — start again anytime.',
          });
        }
      }
    }

    // 2. Expire SENT alerts older than 15 minutes.
    const sentAlerts = this.storage.alerts.listByState('SENT');
    for (const alert of sentAlerts) {
      if (!isDueForExpiry(alert, now)) continue;
      const expiredOutcome = expireAlert(alert, now);
      this.storage.alerts.save(expiredOutcome.alert);
      this.storage.interactions.save({
        id: `int-${randomUUID().slice(0, 8)}` as InteractionId,
        donorId: alert.donorId,
        requestId: alert.requestId,
        type: 'EXPIRED',
        createdAt: now,
      });
      const req = this.storage.requests.findById(alert.requestId);
      if (req !== undefined) {
        const track = onExpire(
          req,
          this.storage.alerts.listByRequest(req.id),
        );
        if (track.statusChanged) {
          this.storage.requests.save(track.request);
        }
      }
      const donor = this.storage.donors.findById(alert.donorId);
      if (donor !== undefined) {
        await this.deliverToDonor(donor, expiredOutcome.donorMessage);
      }
    }

    // 3. Expand unfulfilled active requests (compatible tier / +5 km up to 50 km) + 1h/2h escalation.
    const activeRequests = this.storage.requests.listByStatuses(
      ACTIVE_REQUEST_STATUSES,
    );
    for (const req of activeRequests) {
      const reqAlerts = this.storage.alerts.listByRequest(req.id);
      const counts = computeStatusCounts(req, reqAlerts);
      const expansion = evaluateDispatchExpansion(req, counts.accepted, now);
      if (expansion.action !== 'none') {
        const updatedReq: BloodRequest = {
          ...req,
          currentRadiusKm: expansion.nextRadiusKm,
          tierStage: expansion.nextTierStage,
        };
        this.storage.requests.save(updatedReq);
        const hospital = this.storage.hospitals.findById(updatedReq.hospitalId);
        if (hospital !== undefined) {
          await this.dispatchWave(updatedReq, hospital, now);
        }
        if (
          updatedReq.requesterPlatform !== undefined &&
          updatedReq.requesterPlatformId !== undefined
        ) {
          const detail =
            expansion.action === 'enable_compatible'
              ? 'Expanding alerts to compatible blood types.'
              : `Expanding search radius to ${expansion.nextRadiusKm} km.`;
          await this.sendTo(
            updatedReq.requesterPlatform,
            updatedReq.requesterPlatformId,
            { body: `Request ${updatedReq.id}: ${detail}` },
          );
        }
      }

      const notified = this.escalationSent.get(req.id) ?? new Set();
      const level = evaluateEscalation(req, now, notified);
      if (level !== 'none') {
        notified.add(level);
        this.escalationSent.set(req.id, notified);
        const escMsg: OutboundMessage = {
          title:
            level === 'interim_1h'
              ? '1-hour progress update'
              : '2-hour escalation notice',
          body:
            `Request ${req.id}: ${counts.accepted}/${req.unitsNeeded} unit(s) committed ` +
            `(${counts.pending} pending, ${counts.declined} declined, ${counts.expired} expired).` +
            (level === 'escalate_2h'
              ? ' Consider escalating to nearby blood banks or chapters.'
              : ''),
        };
        await this.notifyCoordinators(escMsg);
        if (
          req.requesterPlatform !== undefined &&
          req.requesterPlatformId !== undefined
        ) {
          await this.sendTo(req.requesterPlatform, req.requesterPlatformId, escMsg);
        }
      }
    }

    // 4. Expire finished cooldowns (both 56-day donation and personal X-day cooldowns).
    const allDonors = this.storage.donors.listAll();
    const cooldownResult = expireCooldowns(now, allDonors);
    for (const notif of cooldownResult.notifications) {
      const updated = cooldownResult.donors.find((d) => d.id === notif.donorId);
      if (updated !== undefined) {
        this.storage.donors.save(updated);
        await this.deliverToDonor(updated, notif.message);
      }
    }

    // 5. Purge interaction history older than 90 days (Req 6.5).
    this.storage.interactions.deleteOlderThan(retentionCutoff(now));
  }
}
