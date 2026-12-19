/**
 * Donor registration flow for KuruthiThozhan (orchestration layer).
 *
 * Implements the donor-registration state machine described in the design
 * ("Conversation Orchestrator" and "Registration Service"). Registration is a
 * sequential, three-step conversation — **blood type → location → consent**
 * (Req 1.1) — modelled here as an explicit finite state machine so the
 * conversation orchestrator (task 18.8) can drive it without owning the
 * step-by-step logic.
 *
 * Design choices:
 *  - **Pure transitions.** The flow is expressed as a {@link RegistrationSession}
 *    value (current step, collected data, per-field attempt counters) plus
 *    transition functions that take the session and an
 *    {@link InboundMessage} and return the *next* session together with the
 *    {@link OutboundMessage} prompt(s) to emit. Nothing is mutated and no I/O is
 *    performed, mirroring the pure-core style used elsewhere in the codebase.
 *  - **Injected side-channels.** Two concerns that *would* require I/O are
 *    abstracted behind injected functions so the machine stays testable:
 *      - location-name resolution ({@link LocationResolver}); a shared GPS pin
 *        arrives directly on {@link InboundMessage.location} and needs no
 *        resolver (Req 1.5);
 *      - existing-account detection ({@link ExistingAccountLookup}), used at the
 *        start of registration to route an already-registered platform account
 *        to the update branch instead of creating a duplicate (Req 1.9).
 *
 * Bounded re-prompting (Req 1.4, 1.6): blood type and location each tolerate at
 * most {@link MAX_ATTEMPTS} invalid submissions; the final invalid submission
 * aborts the flow. Consent gating (Req 1.7): registration completes only on an
 * affirmative reply. On completion (Req 1.8) the flow emits a confirmation that
 * summarises the stored blood type, location, and consent status plus update
 * instructions, and exposes the collected profile data for persistence.
 *
 * The 15-minute idle-timeout behaviour (Req 1.10) is intentionally NOT handled
 * here; it belongs to the conversation orchestrator (task 18.8) which owns
 * per-session timers. This module only advances the flow when input arrives.
 */

import type {
  InboundMessage,
  OutboundAction,
  OutboundMessage,
  PlatformId,
} from '../adapters/port.js';
import type { DonorProfile, Location } from '../domain/entities.js';
import type { BloodType, Platform } from '../domain/types.js';
import { BLOOD_TYPES } from '../domain/types.js';
import { parseBloodType, renderBloodType } from '../domain/bloodType.js';

/**
 * Maximum number of invalid submissions tolerated for the blood-type and
 * location steps before the flow aborts (Req 1.4, 1.6; Property 2). A valid
 * submission at any point before this cap advances the flow.
 */
export const MAX_ATTEMPTS = 3;

/** Maximum accepted length of a manually entered location name (Req 1.5). */
export const MAX_LOCATION_NAME_LENGTH = 100;

/**
 * The step a {@link RegistrationSession} is currently at. The first three are
 * active collection steps (visited in order, Req 1.1); the remaining three are
 * terminal outcomes.
 */
export type RegistrationStep =
  /** Awaiting 1-tap phone contact share (for cross-platform identity). */
  | 'contact'
  /** Awaiting the donor's blood type (Req 1.3, 1.4). */
  | 'blood_type'
  /** Awaiting the donor's location — GPS or city/area name (Req 1.5, 1.6). */
  | 'location'
  /** Awaiting the donor's explicit consent (Req 1.7). */
  | 'consent'
  /** Registration finished successfully (Req 1.8). */
  | 'completed'
  /** Flow ended without completing (re-prompt cap hit, or consent declined). */
  | 'aborted'
  /** The platform account is already registered; routed to update (Req 1.9). */
  | 'existing_account';

/**
 * Immutable state of an in-progress (or finished) donor registration.
 *
 * Transition functions return a fresh session rather than mutating this one.
 * The collected fields ({@link RegistrationSession.bloodType},
 * {@link RegistrationSession.location}, {@link RegistrationSession.consent}) are
 * populated as the corresponding steps complete; when {@link step} is
 * `'completed'` all three are present (see {@link CompletedRegistration}).
 */
export interface RegistrationSession {
  /** Platform the registration is taking place on. */
  readonly platform: Platform;
  /** Platform-native id of the registering donor. */
  readonly senderId: PlatformId;
  /** Current step / terminal outcome. */
  readonly step: RegistrationStep;
  /** Collected blood type once the blood-type step completes. */
  readonly bloodType?: BloodType;
  /** Collected location once the location step completes. */
  readonly location?: Location;
  /** Recorded consent decision once the consent step completes. */
  readonly consent?: boolean;
  /** Count of invalid contact-share submissions so far. */
  readonly contactAttempts?: number;
  /** Count of invalid blood-type submissions so far (Req 1.4). */
  readonly bloodTypeAttempts: number;
  /** Count of invalid location submissions so far (Req 1.6). */
  readonly locationAttempts: number;
  /** Optional raw phone captured via 1-tap contact share (hashed before persistence). */
  readonly contactPhone?: string;
  /** Optional chapter id from `/start <chapter>`. */
  readonly chapterId?: string;
}

/**
 * The fully collected registration data exposed on successful completion
 * (Req 1.8). The orchestrator/data layer (tasks 18.8/20.1) turns this into a
 * persisted {@link DonorProfile} (assigning identity, encrypting the location).
 */
export interface CompletedRegistration {
  readonly bloodType: BloodType;
  readonly location: Location;
  /** Always `true` — registration only completes on affirmative consent. */
  readonly consent: true;
  /** Optional raw phone number captured from contact share (hash immediately). */
  readonly contactPhone?: string;
  /** Optional chapter affiliation from deep-link. */
  readonly chapterId?: string;
}

/**
 * The result of starting or advancing a registration: the next session state
 * and the messages to send the donor in response.
 */
export interface RegistrationTransition {
  /** The next session state (never the same object as the input). */
  readonly session: RegistrationSession;
  /** Messages to deliver to the donor for this step. */
  readonly messages: readonly OutboundMessage[];
}

/**
 * Resolves a manually entered city/area name to a coarse {@link Location}, or
 * `null` when the name cannot be resolved (Req 1.5, 1.6). Injected so the flow
 * stays free of any geocoding I/O. A shared GPS pin bypasses this entirely.
 */
export type LocationResolver = (name: string) => Location | null;

/**
 * Detects whether a platform account is already linked to a donor profile
 * (Req 1.9). Returns the existing {@link DonorProfile} when found, else
 * `undefined`. Injected so identity/persistence concerns stay outside the FSM.
 */
export type ExistingAccountLookup = (
  platform: Platform,
  senderId: PlatformId,
) => DonorProfile | undefined;

/** How a raw consent reply was interpreted (Req 1.7; Property 4). */
type ConsentInterpretation = 'affirmative' | 'negative' | 'unclear';

/** Accepted affirmative consent replies (compared case-insensitively). */
const AFFIRMATIVE_REPLIES = new Set([
  'yes',
  'y',
  'yeah',
  'yep',
  'yup',
  'ok',
  'okay',
  'sure',
  'agree',
  'i agree',
  'confirm',
  'accept',
  'consent',
  'i consent',
]);

/** Accepted negative consent replies (compared case-insensitively). */
const NEGATIVE_REPLIES = new Set([
  'no',
  'n',
  'nope',
  'nah',
  'decline',
  'disagree',
  'cancel',
  'stop',
  'reject',
]);

/**
 * Donor registration service: an FSM-driven, mostly-pure step processor.
 *
 * Construct with the injected {@link LocationResolver} and (optionally) the
 * {@link ExistingAccountLookup}; then call {@link RegistrationService.start} to
 * begin a registration and {@link RegistrationService.handle} to advance it as
 * each inbound message arrives. Both return a {@link RegistrationTransition}.
 */
export class RegistrationService {
  private readonly resolveLocation: LocationResolver;
  private readonly findExistingAccount: ExistingAccountLookup;
  private readonly requireContact: boolean;
  private readonly requireGpsOnly: boolean;

  /**
   * @param deps.resolveLocation - resolves a city/area name to a coarse
   *   {@link Location}, or `null` if unresolvable (Req 1.5, 1.6).
   * @param deps.findExistingAccount - optional lookup that detects an
   *   already-registered platform account (Req 1.9). Defaults to "no existing
   *   account" so the service is usable before identity wiring exists.
   * @param deps.requireContact - when true, asks for a 1-tap phone contact share
   *   first so future WhatsApp accounts unify via hashed phone.
   * @param deps.requireGpsOnly - when true, accepts only a shared GPS pin and
   *   rejects typed location text.
   */
  constructor(deps: {
    resolveLocation: LocationResolver;
    findExistingAccount?: ExistingAccountLookup;
    requireContact?: boolean;
    requireGpsOnly?: boolean;
  }) {
    this.resolveLocation = deps.resolveLocation;
    this.findExistingAccount = deps.findExistingAccount ?? (() => undefined);
    this.requireContact = deps.requireContact ?? false;
    this.requireGpsOnly = deps.requireGpsOnly ?? false;
  }

  /**
   * Begin a donor registration for a platform account (Req 1.1, 1.9).
   *
   * If the account is already registered, the flow short-circuits to the
   * `existing_account` branch with a message offering profile-update options
   * rather than collecting a duplicate (Req 1.9). Otherwise it starts at the
   * blood-type step and emits the first prompt (Req 1.1, 1.3).
   *
   * @param platform - platform the donor is registering on
   * @param senderId - platform-native id of the donor
   * @param chapterId - optional chapter id from `/start <chapter>`
   * @returns the initial {@link RegistrationTransition}
   */
  start(
    platform: Platform,
    senderId: PlatformId,
    chapterId?: string,
  ): RegistrationTransition {
    const existing = this.findExistingAccount(platform, senderId);
    if (existing !== undefined) {
      return {
        session: {
          platform,
          senderId,
          step: 'existing_account',
          bloodTypeAttempts: 0,
          locationAttempts: 0,
          ...(chapterId !== undefined ? { chapterId } : {}),
        },
        messages: [existingAccountMessage()],
      };
    }

    if (this.requireContact) {
      return {
        session: {
          platform,
          senderId,
          step: 'contact',
          bloodTypeAttempts: 0,
          locationAttempts: 0,
          ...(chapterId !== undefined ? { chapterId } : {}),
        },
        messages: [contactPrompt(chapterId)],
      };
    }

    return {
      session: {
        platform,
        senderId,
        step: 'blood_type',
        bloodTypeAttempts: 0,
        locationAttempts: 0,
        ...(chapterId !== undefined ? { chapterId } : {}),
      },
      messages: [bloodTypePrompt()],
    };
  }

  /**
   * Advance an in-progress registration with the donor's next message.
   *
   * Dispatches on {@link RegistrationSession.step}. For terminal sessions
   * (`completed`, `aborted`, `existing_account`) the session is returned
   * unchanged with no messages — the orchestrator decides what to do next.
   *
   * @param session - the current session state
   * @param inbound - the donor's inbound message
   * @returns the next {@link RegistrationTransition}
   */
  handle(
    session: RegistrationSession,
    inbound: InboundMessage,
  ): RegistrationTransition {
    switch (session.step) {
      case 'contact':
        return this.handleContact(session, inbound);
      case 'blood_type':
        return this.handleBloodType(session, inbound);
      case 'location':
        return this.handleLocation(session, inbound);
      case 'consent':
        return this.handleConsent(session, inbound);
      case 'completed':
      case 'aborted':
      case 'existing_account':
        // Terminal states accept no further input.
        return { session, messages: [] };
    }
  }

  /** Contact step: accepts a 1-tap self-verified shared contact phone number. */
  private handleContact(
    session: RegistrationSession,
    inbound: InboundMessage,
  ): RegistrationTransition {
    if (inbound.kind === 'contact') {
      if (inbound.contactSelfVerified === false) {
        return {
          session,
          messages: [
            {
              title: 'Donor registration',
              body: 'Please share your own phone number using the button below — forwarded contacts are not allowed.',
              inputRequest: 'contact',
            },
          ],
        };
      }
      if (
        inbound.contactPhone !== undefined &&
        inbound.contactPhone.trim().length > 0
      ) {
        return {
          session: {
            ...session,
            step: 'blood_type',
            contactPhone: inbound.contactPhone.trim(),
          },
          messages: [bloodTypePrompt()],
        };
      }
    }

    const attempts = (session.contactAttempts ?? 0) + 1;
    if (attempts >= MAX_ATTEMPTS) {
      return {
        session: { ...session, step: 'aborted', contactAttempts: attempts },
        messages: [
          {
            title: 'Registration cancelled',
            body: `We couldn't verify your phone number after ${MAX_ATTEMPTS} attempts, so registration has been cancelled. Send /start anytime to try again.`,
            clearKeyboard: true,
          },
        ],
      };
    }

    return {
      session: { ...session, contactAttempts: attempts },
      messages: [
        {
          title: 'Donor registration',
          body:
            `Please tap the "📱 Share phone number" button below (typed numbers cannot be verified) — attempt ${attempts}/${MAX_ATTEMPTS}.`,
          inputRequest: 'contact',
        },
      ],
    };
  }

  /**
   * Extract the fully collected registration data from a completed session,
   * or `null` if the session has not reached the `completed` step (Req 1.8).
   */
  collected(session: RegistrationSession): CompletedRegistration | null {
    if (
      session.step !== 'completed' ||
      session.bloodType === undefined ||
      session.location === undefined ||
      session.consent !== true
    ) {
      return null;
    }
    return {
      bloodType: session.bloodType,
      location: session.location,
      consent: true,
      ...(session.contactPhone !== undefined
        ? { contactPhone: session.contactPhone }
        : {}),
      ...(session.chapterId !== undefined
        ? { chapterId: session.chapterId }
        : {}),
    };
  }

  /** Blood-type step: validate (Req 1.3), advance or bounded re-prompt (Req 1.4). */
  private handleBloodType(
    session: RegistrationSession,
    inbound: InboundMessage,
  ): RegistrationTransition {
    const bloodType =
      inbound.text !== undefined ? parseBloodType(inbound.text) : null;

    if (bloodType === null) {
      return this.rejectBloodType(session);
    }

    // Valid blood type → advance to the location step (Req 1.1).
    return {
      session: { ...session, step: 'location', bloodType },
      messages: [locationPrompt(this.requireGpsOnly)],
    };
  }

  /** Record an invalid blood type and either re-prompt or abort (Req 1.4). */
  private rejectBloodType(
    session: RegistrationSession,
  ): RegistrationTransition {
    const attempts = session.bloodTypeAttempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      return {
        session: { ...session, step: 'aborted', bloodTypeAttempts: attempts },
        messages: [abortMessage('blood type')],
      };
    }
    return {
      session: { ...session, bloodTypeAttempts: attempts },
      messages: [invalidBloodTypePrompt()],
    };
  }

  /** Location step: accept GPS or a ≤100-char resolvable name (Req 1.5/1.6). */
  private handleLocation(
    session: RegistrationSession,
    inbound: InboundMessage,
  ): RegistrationTransition {
    const location = this.resolveInboundLocation(inbound);

    if (location === null) {
      return this.rejectLocation(session);
    }

    // Valid location → advance to the consent step (Req 1.1).
    return {
      session: { ...session, step: 'consent', location },
      messages: [consentPrompt()],
    };
  }

  /**
   * Resolve an inbound message to a {@link Location}, or `null` if it is not an
   * acceptable location (Req 1.5; Property 3).
   *
   * A shared GPS pin ({@link InboundMessage.location}) is always accepted. A
   * typed name is accepted iff it is at most {@link MAX_LOCATION_NAME_LENGTH}
   * characters and the injected {@link LocationResolver} resolves it; longer or
   * unresolvable names are rejected.
   */
  private resolveInboundLocation(inbound: InboundMessage): Location | null {
    // Shared GPS coordinate — always acceptable when finite and in geographic range (Req 1.5).
    if (inbound.location !== undefined) {
      const { lat, lng, name } = inbound.location;
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        lat < -90 ||
        lat > 90 ||
        lng < -180 ||
        lng > 180
      ) {
        return null;
      }
      return name !== undefined ? { lat, lng, name } : { lat, lng };
    }

    if (this.requireGpsOnly) {
      return null;
    }

    const raw = inbound.text?.trim();
    if (raw === undefined || raw.length === 0) {
      return null;
    }
    // Reject over-length names without consulting the resolver (Req 1.5).
    if (raw.length > MAX_LOCATION_NAME_LENGTH) {
      return null;
    }
    return this.resolveLocation(raw);
  }

  /** Record an invalid location and either re-prompt or abort (Req 1.6). */
  private rejectLocation(session: RegistrationSession): RegistrationTransition {
    const attempts = session.locationAttempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      return {
        session: { ...session, step: 'aborted', locationAttempts: attempts },
        messages: [abortMessage('location')],
      };
    }
    return {
      session: { ...session, locationAttempts: attempts },
      messages: [invalidLocationPrompt(this.requireGpsOnly)],
    };
  }

  /** Consent step: complete only on affirmative consent (Req 1.7; Property 4). */
  private handleConsent(
    session: RegistrationSession,
    inbound: InboundMessage,
  ): RegistrationTransition {
    const decision = interpretConsent(inbound);

    if (decision === 'affirmative') {
      const completed: RegistrationSession = {
        ...session,
        step: 'completed',
        consent: true,
      };
      return {
        session: completed,
        messages: [confirmationMessage(completed)],
      };
    }

    if (decision === 'negative') {
      // Explicit refusal: registration cannot complete (Req 1.7).
      return {
        session: { ...session, step: 'aborted', consent: false },
        messages: [consentDeclinedMessage()],
      };
    }

    // Unclear reply: re-prompt for an explicit yes/no without recording consent.
    return { session, messages: [unclearConsentPrompt()] };
  }
}

/**
 * Interpret a raw consent reply as affirmative, negative, or unclear
 * (Req 1.7; Property 4). An `action` payload of `consent:yes` / `consent:no`
 * (from a quick-reply button) is honoured, otherwise the free text is matched
 * case-insensitively against the known affirmative/negative replies.
 */
function interpretConsent(inbound: InboundMessage): ConsentInterpretation {
  if (inbound.kind === 'action' && inbound.actionPayload !== undefined) {
    const payload = inbound.actionPayload.trim().toLowerCase();
    if (payload === 'consent:yes' || payload === 'yes') return 'affirmative';
    if (payload === 'consent:no' || payload === 'no') return 'negative';
  }

  const text = inbound.text?.trim().toLowerCase();
  if (text === undefined || text.length === 0) {
    return 'unclear';
  }
  if (AFFIRMATIVE_REPLIES.has(text)) return 'affirmative';
  if (NEGATIVE_REPLIES.has(text)) return 'negative';
  return 'unclear';
}

/** The list of valid blood types in canonical human form (e.g. "A+, O-"). */
function validBloodTypeList(): string {
  return BLOOD_TYPES.map(renderBloodType).join(', ');
}

/** 1-tap contact share prompt for cross-platform identity (hashed immediately). */
function contactPrompt(chapterId?: string): OutboundMessage {
  const welcome =
    chapterId !== undefined
      ? `Welcome to KuruthiThozhan! You are registering under chapter [${chapterId}].\n\n`
      : 'Welcome to KuruthiThozhan (குருதித்தோழன்)!\n\n';
  return {
    title: 'Donor registration',
    body:
      welcome +
      'Tap the "📱 Share phone number" button at the bottom of your screen to verify your account (if hidden, tap the keyboard icon in the message bar).\n\nYour number is hashed immediately and never stored in plaintext (this lets Telegram and WhatsApp link to one profile).',
    inputRequest: 'contact',
  };
}

/** First blood-type prompt (Req 1.1, 1.3). */
function bloodTypePrompt(): OutboundMessage {
  return {
    title: 'Donor registration',
    body:
      "Welcome! Let's register you as a blood donor. " +
      `What is your blood type? Valid options: ${validBloodTypeList()}.`,
    clearKeyboard: true,
  };
}

/** Re-prompt shown after an invalid blood type, listing valid options (Req 1.4). */
function invalidBloodTypePrompt(): OutboundMessage {
  return {
    body:
      "That doesn't look like a valid blood type. " +
      `Please reply with one of: ${validBloodTypeList()}.`,
  };
}

/** Location prompt (Req 1.5). */
function locationPrompt(gpsOnly = false): OutboundMessage {
  return {
    body: gpsOnly
      ? 'Tap the "📍 Share GPS location" button at the bottom of your screen (GPS pin required; text names are not accepted).'
      : 'Tap the "📍 Share GPS location" button at the bottom of your screen, or type your city/area name ' +
        `(up to ${MAX_LOCATION_NAME_LENGTH} characters).`,
    inputRequest: 'location',
  };
}

/** Re-prompt shown after an unresolvable/too-long location (Req 1.6). */
function invalidLocationPrompt(gpsOnly = false): OutboundMessage {
  return {
    body: gpsOnly
      ? 'A GPS pin is required (text names are not accepted). Please tap the "📍 Share GPS location" button at the bottom of your screen.'
      : "We couldn't recognise that location. Please tap \"📍 Share GPS location\" or " +
        `enter a valid city/area name (up to ${MAX_LOCATION_NAME_LENGTH} characters).`,
    inputRequest: 'location',
  };
}

/** Consent prompt — explicit yes/no with quick-reply actions (Req 1.7). */
function consentPrompt(): OutboundMessage {
  const actions: readonly OutboundAction[] = [
    { kind: 'generic', label: 'Yes', payload: 'consent:yes' },
    { kind: 'generic', label: 'No', payload: 'consent:no' },
  ];
  return {
    body:
      'Do you consent to receive blood donation alert messages? ' +
      'Please reply Yes or No.',
    actions,
    clearKeyboard: true,
  };
}

/** Re-prompt shown when a consent reply could not be understood (Req 1.7). */
function unclearConsentPrompt(): OutboundMessage {
  const actions: readonly OutboundAction[] = [
    { kind: 'generic', label: 'Yes', payload: 'consent:yes' },
    { kind: 'generic', label: 'No', payload: 'consent:no' },
  ];
  return {
    body:
      'Please reply Yes to consent to receiving blood donation alerts, or No ' +
      'to cancel registration.',
    actions,
  };
}

/** Message sent when the donor declines consent (Req 1.7). */
function consentDeclinedMessage(): OutboundMessage {
  return {
    title: 'Registration cancelled',
    body:
      'No problem — registration was cancelled because consent is required to ' +
      'receive blood donation alerts. You can restart registration at any time.',
    clearKeyboard: true,
  };
}

/** Message sent when a bounded re-prompt cap is reached (Req 1.4, 1.6). */
function abortMessage(field: 'blood type' | 'location'): OutboundMessage {
  return {
    title: 'Registration cancelled',
    body:
      `We couldn't validate your ${field} after ${MAX_ATTEMPTS} attempts, so ` +
      'registration has been cancelled. You can restart registration at any time.',
    clearKeyboard: true,
  };
}

/** Existing-account branch message offering profile-update options (Req 1.9). */
function existingAccountMessage(): OutboundMessage {
  const actions: readonly OutboundAction[] = [
    { kind: 'generic', label: 'Update profile', payload: 'profile:update' },
    {
      kind: 'generic',
      label: 'Update availability',
      payload: 'profile:availability',
    },
  ];
  return {
    title: 'Already registered',
    body:
      'This account is already registered as a donor. Use /profile to update ' +
      'your blood type or location, or /status to change your availability.',
    actions,
  };
}

/**
 * Build the completion confirmation (Req 1.8; Property 5).
 *
 * Summarises the stored blood type, location, and consent status, and includes
 * instructions for updating preferences. Assumes the session has reached the
 * `completed` step with all fields populated.
 */
function confirmationMessage(session: RegistrationSession): OutboundMessage {
  const bloodType =
    session.bloodType !== undefined ? renderBloodType(session.bloodType) : '';
  const location = session.location;
  const locationLabel =
    location?.name !== undefined && location.name.length > 0
      ? location.name
      : location !== undefined
        ? `${location.lat.toFixed(4)}, ${location.lng.toFixed(4)}`
        : '';
  const consentLabel = session.consent === true ? 'granted' : 'not granted';

  return {
    title: 'Registration complete',
    body:
      'You are registered as a blood donor. Here is your profile:\n' +
      `• Blood type: ${bloodType}\n` +
      `• Location: ${locationLabel}\n` +
      `• Consent to alerts: ${consentLabel}\n` +
      'To update your blood type or location use /profile, to change your availability use /status, ' +
      'and to permanently remove your data use /delete.',
  };
}
