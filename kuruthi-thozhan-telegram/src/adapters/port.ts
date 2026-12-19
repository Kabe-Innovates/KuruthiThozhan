/**
 * Platform Adapter port and normalized message models for KuruthiThozhan.
 *
 * This module defines the hexagonal **port** that isolates all platform-specific
 * messaging concerns (Telegram / WhatsApp / Discord) behind a single uniform
 * interface (design "Platform Adapter Layer", Req 7.1). The domain core,
 * orchestrator, alert pipeline, and tracking services depend ONLY on the
 * platform-agnostic types declared here — never on a concrete platform SDK.
 *
 * Concrete adapters live in sibling modules:
 *   - `telegram.ts`  (Phase 1, task 19.2)
 *   - `whatsapp.ts`  (Phase 2, task 22.1)
 *   - `discord.ts`   (Phase 3, task 23.1)
 *
 * The central contract is {@link PlatformAdapter.render}: it adapts an
 * {@link OutboundMessage} to a platform's capabilities, but it MUST preserve
 * every informational field the message carries regardless of platform
 * (Req 7.6). Platforms lacking quick replies fall back to keyword commands
 * while still rendering all fields.
 */

import type {
  BloodType,
  MatchTier,
  Platform,
  Urgency,
} from '../domain/types.js';

/**
 * A platform-native account identifier (e.g. a Telegram chat id, a WhatsApp
 * phone-number id, a Discord user id). Opaque to the domain core; each adapter
 * interprets it according to its platform. It is a plain string at runtime so
 * it serialises and compares like any other id.
 */
export type PlatformId = string;

/**
 * The kind of inbound interaction a donor or hospital performed.
 *
 * - `text`     — free-text message (e.g. a typed blood type during registration).
 * - `location` — a shared geographic location (GPS pin or place).
 * - `action`   — a tap on a quick-reply button / inline button, or the keyword
 *                fallback for the same, carrying an opaque action payload.
 * - `contact`  — a shared phone contact (e.g. Telegram 1-tap Share Contact).
 * - `photo`    — an uploaded photo (e.g. optional hospital requisition slip).
 */
export type InboundKind = 'text' | 'location' | 'action' | 'contact' | 'photo';

/**
 * A normalized incoming message produced by {@link PlatformAdapter.parseInbound}.
 *
 * Every platform webhook/SDK event is translated into this single shape so the
 * orchestrator and services are completely platform-agnostic (Req 7.1). Optional
 * fields are populated according to {@link InboundMessage.kind}.
 */
export interface InboundMessage {
  /** Platform the message originated from. */
  readonly platform: Platform;
  /** Platform-native id of the sender (donor/hospital account). */
  readonly senderId: PlatformId;
  /** What kind of interaction this is; governs which optional fields are set. */
  readonly kind: InboundKind;
  /** Free-text body for `text` messages; may also accompany other kinds. */
  readonly text?: string;
  /**
   * Coordinates shared by the sender, present for `location` messages
   * (latitude/longitude in decimal degrees).
   */
  readonly location?: {
    readonly lat: number;
    readonly lng: number;
    /** Optional human-readable place/name the platform supplied. */
    readonly name?: string;
  };
  /**
   * Opaque action payload for `action` messages — the same string that was
   * attached to the corresponding outbound {@link OutboundAction.payload}
   * (e.g. a callback/quick-reply identifier such as `accept:<alertId>`).
   */
  readonly actionPayload?: string;
  /**
   * Raw phone number returned by a 1-tap contact share (`kind: 'contact'`).
   * Services MUST hash this immediately and never persist it in plaintext.
   */
  readonly contactPhone?: string;
  /**
   * Whether the platform verified the shared contact belongs to the sender
   * (e.g., Telegram `contact.user_id === message.from.id`).
   */
  readonly contactSelfVerified?: boolean;
  /**
   * Chat scope where the message arrived (`'private'` for 1-to-1 DMs).
   * Sensitive commands/flows should reject non-private chats.
   */
  readonly chatType?: 'private' | 'group' | 'supergroup' | 'channel';
  /**
   * Platform-native file identifier for an uploaded photo (`kind: 'photo'`).
   */
  readonly photoFileId?: string;
  /** When the platform reports the message was sent/received. */
  readonly timestamp: Date;
}

/**
 * Semantic role of an outbound interactive action. Concrete adapters map these
 * onto their native affordances (Telegram/Discord inline buttons, WhatsApp
 * quick-reply or keyword fallback) while preserving the action's meaning.
 *
 * - `accept` / `decline` — single-tap alert response (Req 5.1).
 * - `report`             — "report not legitimate" action (Req 9.5).
 * - `generic`            — any other prompt choice (registration/request flows).
 */
export type OutboundActionKind = 'accept' | 'decline' | 'report' | 'generic';

/**
 * A single interactive action offered to the recipient (quick-reply button or
 * its keyword-command fallback).
 */
export interface OutboundAction {
  /** Semantic role of the action. */
  readonly kind: OutboundActionKind;
  /** Human-readable button text shown to the recipient. */
  readonly label: string;
  /**
   * Opaque payload echoed back as {@link InboundMessage.actionPayload} when the
   * recipient triggers this action (callback data / quick-reply id).
   */
  readonly payload: string;
  /**
   * Optional URL to open directly when the user taps the button (e.g.
   * `tg://user?id=...` or `https://wa.me/...`). Telegram blocks `tel:` URLs on
   * inline buttons, so phone numbers are also formatted with `+` in text for
   * 1-tap dialing.
   */
  readonly url?: string;
}

/**
 * Structured, platform-agnostic informational fields carried by an alert.
 *
 * These are the fields an adapter's {@link PlatformAdapter.render} MUST surface
 * in full on every platform (Req 7.6). They mirror the alert-content
 * requirements: hospital name, blood type, urgency, distance, and the
 * exact/compatible tier label (Req 4.6, 5.1, 9.5, 10.3). The alert builder
 * (task 14.1) populates this structure.
 */
export interface AlertFields {
  /** Name of the requesting hospital (Req 4.6). */
  readonly hospitalName: string;
  /** Blood type requested / relevant to this alert (Req 4.6). */
  readonly bloodType: BloodType;
  /** Urgency of the underlying request (Req 4.6). */
  readonly urgency: Urgency;
  /** Distance from the donor to the hospital, in kilometres (Req 4.6). */
  readonly distanceKm: number;
  /**
   * Whether this donor is an exact or compatible-but-non-identical match;
   * drives the human-readable tier label (Req 10.3).
   */
  readonly tier: MatchTier;
}

/**
 * A rich, platform-agnostic outbound message.
 *
 * `OutboundMessage` is the single currency every consumer (alert builder,
 * registration/request orchestrator) uses to express what should be sent,
 * independent of platform. It must be general enough for two uses:
 *
 *  1. **Alerts** — set {@link OutboundMessage.alert} with the structured
 *     {@link AlertFields} plus accept/decline/report {@link OutboundMessage.actions}.
 *  2. **Conversational prompts** — registration/request prompts use `title`/`body`
 *     text plus optional `actions`, leaving `alert` undefined.
 *
 * Adapters MUST preserve every populated field when rendering (Req 7.6).
 */
export interface OutboundMessage {
  /** Optional short heading (e.g. "🩸 Urgent blood request"). */
  readonly title?: string;
  /**
   * Primary text body. For prompts this is the prompt text; for alerts it is a
   * human-readable summary. Always populate this so platforms without rich
   * formatting still convey the message.
   */
  readonly body: string;
  /**
   * Structured alert fields, present only for alert messages. When set, every
   * field MUST appear in the rendered output regardless of platform (Req 7.6).
   */
  readonly alert?: AlertFields;
  /**
   * Interactive actions/quick-reply buttons (e.g. accept / decline / report,
   * or registration prompt choices). Empty or omitted for plain notifications.
   */
  readonly actions?: readonly OutboundAction[];
  /**
   * Optional hint asking the adapter to display a native 1-tap input request
   * button (e.g. Telegram `request_contact` / `request_location`, WhatsApp
   * `location_request_message`). `'contact_or_skip'` adds a "Keep private"
   * button alongside the contact share button.
   */
  readonly inputRequest?: 'contact' | 'location' | 'contact_or_skip';
  /**
   * Optional platform-native photo file id to attach (e.g. forwarding a
   * requisition slip photo to a coordinator for approval).
   */
  readonly photoFileId?: string;
  /**
   * When true, asks the adapter to dismiss any previously displayed reply
   * keyboard (e.g. Telegram `remove_keyboard: true`) after contact/location input.
   */
  readonly clearKeyboard?: boolean;
}

/**
 * Platform-specific rendered output of {@link PlatformAdapter.render}.
 *
 * Deliberately general: it carries the platform it was rendered for, the
 * payload to hand to that platform's send API (shape is adapter-defined), and a
 * back-reference to the source {@link OutboundMessage}. The back-reference lets
 * tests assert that every informational field was preserved (Req 7.6, Property
 * 36) without coupling to any platform's wire format.
 */
export interface PlatformPayload {
  /** Platform this payload was rendered for. */
  readonly platform: Platform;
  /**
   * Adapter-defined wire payload handed to the platform's send API. Opaque to
   * the domain core.
   */
  readonly payload: unknown;
  /** The message this payload was rendered from (for traceability/testing). */
  readonly source: OutboundMessage;
}

/**
 * Outcome of a delivery attempt via {@link PlatformAdapter.send}.
 *
 * Carries the retry-relevant information the delivery service needs to decide
 * whether to retry or fail over to the donor's next preferred platform (Req 7.7).
 */
export interface DeliveryResult {
  /** Whether delivery ultimately succeeded. */
  readonly ok: boolean;
  /** Platform the delivery was attempted on. */
  readonly platform: Platform;
  /** Recipient the payload was sent to. */
  readonly recipient: PlatformId;
  /** Human-readable error description when `ok` is false. */
  readonly error?: string;
  /** Number of attempts made (≥ 1); supports the ≤ 3 retry policy (Req 7.7). */
  readonly attempts?: number;
  /** Optional server-provided retry delay in seconds (e.g. Telegram HTTP 429). */
  readonly retryAfterSec?: number;
  /** True when the failure is permanent (e.g. 400/403 blocked bot) and should not retry. */
  readonly permanent?: boolean;
}

/**
 * The Platform Adapter port (design "Platform Adapter Layer").
 *
 * One implementation per platform translates between that platform's
 * webhooks/SDK and the normalized message models above. This is the ONLY place
 * platform SDKs are imported. Implementing this port is all a new platform
 * requires — the domain core never changes (Req 7.1).
 */
export interface PlatformAdapter {
  /** The platform this adapter serves. */
  readonly platform: Platform;

  /**
   * Normalize a raw platform webhook/event into an {@link InboundMessage}.
   *
   * @param raw - the platform-native update (shape is adapter-defined).
   */
  parseInbound(raw: unknown): InboundMessage;

  /**
   * Adapt an {@link OutboundMessage} to this platform's capabilities.
   *
   * MUST include every informational field present in the message regardless of
   * platform (Req 7.6). Platforms lacking quick replies fall back to keyword
   * commands while still preserving all fields.
   */
  render(msg: OutboundMessage): PlatformPayload;

  /**
   * Deliver a rendered payload to a recipient, reporting a {@link DeliveryResult}
   * the delivery service uses for retry/failover decisions (Req 7.7).
   */
  send(recipient: PlatformId, payload: PlatformPayload): Promise<DeliveryResult>;

  /**
   * Whether this platform supports single-tap quick replies / inline buttons
   * for accept/decline (Req 5.1). Adapters returning `false` rely on keyword
   * fallbacks rendered from {@link OutboundMessage.actions}.
   */
  supportsQuickReplies(): boolean;
}
