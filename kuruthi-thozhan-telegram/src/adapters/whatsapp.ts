/**
 * WhatsApp platform adapter for KuruthiThozhan (Phase C Cloud API readiness).
 *
 * Implements the {@link PlatformAdapter} port for WhatsApp Cloud API.
 * Translates between WhatsApp Cloud API webhook wire format and normalized
 * {@link InboundMessage} / {@link OutboundMessage} models (Req 7.1, 7.6).
 *
 * WhatsApp supports:
 * - interactive quick-reply buttons (1–3 actions),
 * - interactive list menus (4–10 actions),
 * - numbered text fallback (>10 actions),
 * - native location request messages (`inputRequest === 'location'`),
 * - media image payloads (`photoFileId`),
 * while preserving every informational field (Req 7.6, Property 36).
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import { renderBloodType } from '../domain/bloodType.js';
import type { MatchTier, Platform, Urgency } from '../domain/types.js';
import type {
  AlertFields,
  DeliveryResult,
  InboundMessage,
  OutboundAction,
  OutboundMessage,
  PlatformAdapter,
  PlatformId,
  PlatformPayload,
} from '../ports/messaging.js';

/* -------------------------------------------------------------------------- */
/* WhatsApp Cloud API Wire Types (subset used by this adapter)               */
/* -------------------------------------------------------------------------- */

export interface WhatsAppTextMessage {
  readonly body: string;
}

export interface WhatsAppLocationMessage {
  readonly latitude: number;
  readonly longitude: number;
  readonly name?: string;
  readonly address?: string;
}

export interface WhatsAppButtonReply {
  readonly id: string;
  readonly title: string;
}

export interface WhatsAppInteractiveMessage {
  readonly type: 'button_reply' | 'list_reply';
  readonly button_reply?: WhatsAppButtonReply;
  readonly list_reply?: { readonly id: string; readonly title: string };
}

export interface WhatsAppContactPhone {
  readonly phone?: string;
  readonly wa_id?: string;
  readonly type?: string;
}

export interface WhatsAppContactItem {
  readonly phones?: readonly WhatsAppContactPhone[];
}

export interface WhatsAppInboundMessage {
  readonly from: string;
  readonly id: string;
  readonly timestamp: string | number;
  readonly type: 'text' | 'location' | 'interactive' | 'image' | 'contacts' | string;
  readonly text?: WhatsAppTextMessage;
  readonly location?: WhatsAppLocationMessage;
  readonly interactive?: WhatsAppInteractiveMessage;
  readonly image?: { readonly id: string; readonly caption?: string };
  readonly contacts?: readonly WhatsAppContactItem[];
}

/** Inbound webhook payload structure from Meta Cloud API. */
export interface WhatsAppWebhookPayload {
  readonly object?: string;
  readonly entry?: readonly {
    readonly id?: string;
    readonly changes?: readonly {
      readonly field?: string;
      readonly value?: {
        readonly messaging_product?: string;
        readonly metadata?: {
          readonly phone_number_id?: string;
          readonly display_phone_number?: string;
        };
        readonly contacts?: readonly {
          readonly profile?: { readonly name?: string };
          readonly wa_id?: string;
        }[];
        readonly messages?: readonly WhatsAppInboundMessage[];
        readonly statuses?: readonly unknown[];
      };
    }[];
  }[];
}

/** Interactive button specification for outbound messages. */
export interface WhatsAppOutboundButton {
  readonly type: 'reply';
  readonly reply: {
    readonly id: string;
    readonly title: string;
  };
}

/** Interactive list row specification for outbound messages. */
export interface WhatsAppOutboundListRow {
  readonly id: string;
  readonly title: string;
}

/** Outbound WhatsApp message payload format. */
export type WhatsAppOutboundPayload =
  | {
      readonly messaging_product: 'whatsapp';
      readonly recipient_type: 'individual';
      readonly to?: string;
      readonly type: 'text';
      readonly text: { readonly body: string };
    }
  | {
      readonly messaging_product: 'whatsapp';
      readonly recipient_type: 'individual';
      readonly to?: string;
      readonly type: 'image';
      readonly image: {
        readonly id: string;
        readonly caption?: string;
      };
    }
  | {
      readonly messaging_product: 'whatsapp';
      readonly recipient_type: 'individual';
      readonly to?: string;
      readonly type: 'interactive';
      readonly interactive: {
        readonly type: 'button';
        readonly header?: { readonly type: 'text'; readonly text: string };
        readonly body: { readonly text: string };
        readonly action: {
          readonly buttons: readonly WhatsAppOutboundButton[];
        };
      };
    }
  | {
      readonly messaging_product: 'whatsapp';
      readonly recipient_type: 'individual';
      readonly to?: string;
      readonly type: 'interactive';
      readonly interactive: {
        readonly type: 'list';
        readonly header?: { readonly type: 'text'; readonly text: string };
        readonly body: { readonly text: string };
        readonly action: {
          readonly button: string;
          readonly sections: readonly {
            readonly title: string;
            readonly rows: readonly WhatsAppOutboundListRow[];
          }[];
        };
      };
    }
  | {
      readonly messaging_product: 'whatsapp';
      readonly recipient_type: 'individual';
      readonly to?: string;
      readonly type: 'interactive';
      readonly interactive: {
        readonly type: 'location_request_message';
        readonly body: { readonly text: string };
        readonly action: { readonly name: 'send_location' };
      };
    };

/**
 * Transport function for WhatsApp Cloud API delivery.
 */
export type WhatsAppSendFn = (
  endpoint: string,
  payload: Record<string, unknown>,
) => Promise<{
  ok: boolean;
  error?: string;
  retryAfterSec?: number;
  permanent?: boolean;
}>;

export interface WhatsAppAdapterOptions {
  /** Meta WhatsApp Cloud API access token. */
  readonly apiToken?: string;
  /** Meta WhatsApp Phone Number ID. */
  readonly phoneNumberId?: string;
  /** Injectable transport function (for unit tests without network). */
  readonly sendFn?: WhatsAppSendFn;
  /** Graph API base URL (defaults to https://graph.facebook.com/v19.0). */
  readonly apiBaseUrl?: string;
}

/* -------------------------------------------------------------------------- */
/* Limits & Helper Functions                                                  */
/* -------------------------------------------------------------------------- */

const MAX_INTERACTIVE_HEADER_LEN = 60;
const MAX_INTERACTIVE_BODY_LEN = 1024;
const MAX_TEXT_BODY_LEN = 4096;
const MAX_IMAGE_CAPTION_LEN = 1024;
const MAX_BUTTON_TITLE_LEN = 20;
const MAX_LIST_ROW_TITLE_LEN = 24;
const MAX_LIST_ROWS = 10;
const MAX_BUTTONS = 3;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) {
    return text;
  }
  if (maxLen <= 3) {
    return text.slice(0, maxLen);
  }
  return `${text.slice(0, maxLen - 3)}...`;
}

function normalizeDigits(phone: string): string {
  return phone.replace(/\D/g, '');
}

function parseRetryAfterSec(header: string | null | undefined): number | undefined {
  if (typeof header !== 'string') {
    return undefined;
  }
  const trimmed = header.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const parsed = Number(trimmed);
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }
  return undefined;
}

/**
 * Verifies Meta's `X-Hub-Signature-256` webhook HMAC-SHA256 signature.
 *
 * Uses constant-time comparison (`timingSafeEqual`) with explicit format and
 * length checks so malformed headers or empty secrets safely return `false`.
 */
export function verifyWebhookSignature(
  rawBody: string | Buffer,
  signatureHeader: string | undefined,
  appSecret: string,
): boolean {
  if (appSecret.length === 0 || typeof signatureHeader !== 'string') {
    return false;
  }
  const prefix = 'sha256=';
  if (!signatureHeader.startsWith(prefix)) {
    return false;
  }
  const providedHex = signatureHeader.slice(prefix.length);
  if (!/^[0-9a-f]{64}$/i.test(providedHex)) {
    return false;
  }

  const expectedDigest = createHmac('sha256', appSecret).update(rawBody).digest();
  const providedDigest = Buffer.from(providedHex.toLowerCase(), 'hex');
  if (expectedDigest.length !== providedDigest.length) {
    return false;
  }
  return timingSafeEqual(expectedDigest, providedDigest);
}

function renderUrgency(urgency: Urgency): string {
  switch (urgency) {
    case 'critical':
      return 'CRITICAL';
    case 'urgent':
      return 'URGENT';
    case 'routine':
      return 'ROUTINE';
  }
}

function renderTier(tier: MatchTier): string {
  return tier === 'EXACT' ? 'Exact match' : 'Compatible match';
}

function renderDistance(distanceKm: number): string {
  const rounded = Math.round(distanceKm * 10) / 10;
  return `${rounded} km`;
}

function buildAlertText(alert: AlertFields): string {
  const lines: string[] = [
    `Hospital: ${alert.hospitalName}`,
    `Blood Type: ${renderBloodType(alert.bloodType)}`,
    `Urgency: ${renderUrgency(alert.urgency)}`,
    `Distance: ${renderDistance(alert.distanceKm)}`,
    `Match Type: ${renderTier(alert.tier)}`,
  ];
  return lines.join('\n');
}

function buildFullBodyText(
  msg: OutboundMessage,
  urlActions: readonly OutboundAction[],
): string {
  const parts: string[] = [];
  if (msg.title !== undefined && msg.title.trim().length > 0) {
    parts.push(msg.title.trim());
  }
  if (msg.body.trim().length > 0) {
    parts.push(msg.body.trim());
  }
  if (msg.alert !== undefined) {
    parts.push(buildAlertText(msg.alert));
  }
  if (urlActions.length > 0) {
    const urlLines = urlActions.map((act) => `${act.label}: ${act.url}`);
    parts.push(urlLines.join('\n'));
  }
  return parts.join('\n\n');
}

function redactWhatsAppError(message: string, token: string): string {
  let redacted = message.replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]');
  if (token.length > 0) {
    redacted = redacted.split(token).join('[REDACTED]');
  }
  return redacted;
}

function normalizeWhatsAppMessage(msgObj: WhatsAppInboundMessage): InboundMessage {
  const defaultDate = new Date();
  const senderId = msgObj.from ?? '';
  const tsSec =
    typeof msgObj.timestamp === 'number'
      ? msgObj.timestamp
      : parseInt(String(msgObj.timestamp), 10);
  const timestamp = Number.isFinite(tsSec) && tsSec > 0 ? new Date(tsSec * 1000) : defaultDate;

  // Interactive button or list reply
  if (msgObj.type === 'interactive' && msgObj.interactive !== undefined) {
    const reply = msgObj.interactive.button_reply ?? msgObj.interactive.list_reply;
    const actionPayload = reply?.id ?? '';
    return {
      platform: 'WHATSAPP',
      senderId,
      kind: 'action',
      actionPayload,
      text: reply?.title ?? actionPayload,
      timestamp,
    };
  }

  // Shared GPS location
  if (msgObj.type === 'location' && msgObj.location !== undefined) {
    return {
      platform: 'WHATSAPP',
      senderId,
      kind: 'location',
      location: {
        lat: msgObj.location.latitude,
        lng: msgObj.location.longitude,
        ...(msgObj.location.name !== undefined ? { name: msgObj.location.name } : {}),
      },
      timestamp,
    };
  }

  // Uploaded image (e.g. requisition slip photo)
  if (msgObj.type === 'image' && msgObj.image !== undefined) {
    return {
      platform: 'WHATSAPP',
      senderId,
      kind: 'photo',
      photoFileId: msgObj.image.id,
      ...(msgObj.image.caption !== undefined ? { text: msgObj.image.caption } : {}),
      timestamp,
    };
  }

  // Shared contact card
  if (msgObj.type === 'contacts' && Array.isArray(msgObj.contacts)) {
    const phone = msgObj.contacts[0]?.phones?.[0]?.phone;
    const hasPhone = typeof phone === 'string' && phone.trim().length > 0;
    const normalizedPhone = hasPhone ? normalizeDigits(phone) : '';
    const normalizedFrom = normalizeDigits(senderId);
    const contactSelfVerified =
      normalizedPhone.length > 0 && normalizedPhone === normalizedFrom;

    return {
      platform: 'WHATSAPP',
      senderId,
      kind: 'contact',
      ...(hasPhone ? { contactPhone: phone } : {}),
      contactSelfVerified,
      timestamp,
    };
  }

  // Free text message
  return {
    platform: 'WHATSAPP',
    senderId,
    kind: 'text',
    text: msgObj.text?.body ?? '',
    timestamp,
  };
}

/**
 * Parses ALL inbound messages from a Meta Cloud API webhook payload (or direct
 * message object). Ignores delivery receipt `statuses` webhooks by returning `[]`.
 */
export function parseInboundBatch(raw: unknown): InboundMessage[] {
  if (typeof raw !== 'object' || raw === null) {
    return [];
  }

  const payload = raw as Record<string, unknown>;

  // Case 1: Full Meta Cloud API Webhook wrapper (may batch multiple entries/changes/messages)
  if (Array.isArray(payload['entry'])) {
    const webhook = raw as WhatsAppWebhookPayload;
    const results: InboundMessage[] = [];
    for (const entry of webhook.entry ?? []) {
      for (const change of entry?.changes ?? []) {
        const messages = change?.value?.messages;
        if (!Array.isArray(messages)) {
          continue;
        }
        for (const msgObj of messages) {
          if (msgObj !== undefined && msgObj !== null) {
            results.push(normalizeWhatsAppMessage(msgObj));
          }
        }
      }
    }
    return results;
  }

  // Case 2: Direct message object
  if (typeof payload['from'] === 'string') {
    return [normalizeWhatsAppMessage(raw as WhatsAppInboundMessage)];
  }

  return [];
}

/* -------------------------------------------------------------------------- */
/* WhatsAppAdapter Implementation                                             */
/* -------------------------------------------------------------------------- */

export class WhatsAppAdapter implements PlatformAdapter {
  public readonly platform: Platform = 'WHATSAPP';
  private readonly sendFn: WhatsAppSendFn;
  private readonly phoneNumberId: string;
  private readonly apiBaseUrl: string;
  private readonly apiToken: string;

  public constructor(options: WhatsAppAdapterOptions = {}) {
    this.phoneNumberId = options.phoneNumberId ?? process.env['WHATSAPP_PHONE_NUMBER_ID'] ?? '';
    this.apiToken = options.apiToken ?? process.env['WHATSAPP_API_TOKEN'] ?? '';
    const rawBaseUrl = (options.apiBaseUrl ?? 'https://graph.facebook.com/v19.0').replace(/\/+$/, '');
    const parsedUrl = new URL(rawBaseUrl);
    if (parsedUrl.protocol !== 'https:') {
      throw new Error(`WhatsApp apiBaseUrl must use https: protocol, got ${parsedUrl.protocol}`);
    }
    this.apiBaseUrl = rawBaseUrl;

    if (options.sendFn !== undefined) {
      this.sendFn = options.sendFn;
    } else {
      const token = this.apiToken;
      this.sendFn = async (endpoint, payload) => {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), DEFAULT_REQUEST_TIMEOUT_MS);
        try {
          const res = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify(payload),
            signal: controller.signal,
          });
          if (!res.ok) {
            const errText = await res.text().catch(() => '');
            const retryAfterSec =
              res.status === 429 ? parseRetryAfterSec(res.headers.get('retry-after')) : undefined;
            const permanent =
              res.status === 400 || res.status === 401 || res.status === 403;
            return {
              ok: false,
              error: redactWhatsAppError(`WhatsApp API error (${res.status}): ${errText}`, token),
              ...(retryAfterSec !== undefined ? { retryAfterSec } : {}),
              ...(permanent ? { permanent: true } : {}),
            };
          }
          return { ok: true };
        } catch (err) {
          const rawMsg = err instanceof Error ? err.message : String(err);
          return {
            ok: false,
            error: redactWhatsAppError(rawMsg, token),
          };
        } finally {
          clearTimeout(timeoutId);
        }
      };
    }
  }

  /**
   * Normalizes the first inbound WhatsApp message from a webhook or direct
   * message payload into an {@link InboundMessage}. Prefer {@link parseInboundBatch}
   * for batched Meta webhooks.
   */
  public parseInbound(raw: unknown): InboundMessage {
    const batch = parseInboundBatch(raw);
    if (batch.length > 0) {
      return batch[0]!;
    }

    const fallbackText =
      typeof raw === 'object' &&
      raw !== null &&
      typeof (raw as Record<string, unknown>)['text'] === 'string'
        ? ((raw as Record<string, unknown>)['text'] as string)
        : '';

    return {
      platform: this.platform,
      senderId: '',
      kind: 'text',
      text: fallbackText,
      timestamp: new Date(),
    };
  }

  /**
   * Adapts an {@link OutboundMessage} to WhatsApp Cloud API format.
   * Preserves all informational fields across text, image, button, list,
   * and location request payloads.
   */
  public render(msg: OutboundMessage): PlatformPayload {
    const actions = msg.actions ?? [];
    const urlActions = actions.filter((act) => typeof act.url === 'string' && act.url.length > 0);
    const replyActions = actions.filter((act) => typeof act.url !== 'string' || act.url.length === 0);

    const fullBody = buildFullBodyText(msg, urlActions);
    const header =
      msg.title !== undefined && msg.title.trim().length > 0
        ? { type: 'text' as const, text: truncateText(msg.title.trim(), MAX_INTERACTIVE_HEADER_LEN) }
        : undefined;

    let payload: WhatsAppOutboundPayload;

    if (msg.photoFileId !== undefined && msg.photoFileId.length > 0) {
      const captionBase =
        replyActions.length > 0
          ? `${fullBody}\n\nOptions:\n${replyActions.map((act, i) => `[${i + 1}] ${act.label}`).join('\n')}`
          : fullBody;
      const caption = truncateText(captionBase, MAX_IMAGE_CAPTION_LEN);
      payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        type: 'image',
        image: {
          id: msg.photoFileId,
          ...(caption.length > 0 ? { caption } : {}),
        },
      };
    } else if (replyActions.length > 0 && replyActions.length <= MAX_BUTTONS) {
      const buttons: WhatsAppOutboundButton[] = replyActions.map((act) => ({
        type: 'reply',
        reply: {
          id: act.payload,
          title: truncateText(act.label, MAX_BUTTON_TITLE_LEN),
        },
      }));

      payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        type: 'interactive',
        interactive: {
          type: 'button',
          ...(header !== undefined ? { header } : {}),
          body: { text: truncateText(fullBody, MAX_INTERACTIVE_BODY_LEN) },
          action: { buttons },
        },
      };
    } else if (replyActions.length > MAX_BUTTONS && replyActions.length <= MAX_LIST_ROWS) {
      const rows: WhatsAppOutboundListRow[] = replyActions.map((act) => ({
        id: act.payload,
        title: truncateText(act.label, MAX_LIST_ROW_TITLE_LEN),
      }));

      payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        type: 'interactive',
        interactive: {
          type: 'list',
          ...(header !== undefined ? { header } : {}),
          body: { text: truncateText(fullBody, MAX_INTERACTIVE_BODY_LEN) },
          action: {
            button: 'Choose option',
            sections: [
              {
                title: 'Options',
                rows,
              },
            ],
          },
        },
      };
    } else if (replyActions.length > MAX_LIST_ROWS) {
      const actionLines = replyActions.map((act, i) => `[${i + 1}] ${act.label}`);
      const textWithActions = `${fullBody}\n\nOptions:\n${actionLines.join('\n')}`;
      payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        type: 'text',
        text: { body: truncateText(textWithActions, MAX_TEXT_BODY_LEN) },
      };
    } else if (actions.length === 0 && msg.inputRequest === 'location') {
      payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        type: 'interactive',
        interactive: {
          type: 'location_request_message',
          body: { text: truncateText(fullBody, MAX_INTERACTIVE_BODY_LEN) },
          action: { name: 'send_location' },
        },
      };
    } else {
      payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        type: 'text',
        text: { body: truncateText(fullBody, MAX_TEXT_BODY_LEN) },
      };
    }

    return {
      platform: this.platform,
      payload,
      source: msg,
    };
  }

  /**
   * Sends rendered payload to the recipient's WhatsApp phone number.
   */
  public async send(recipient: PlatformId, payload: PlatformPayload): Promise<DeliveryResult> {
    const rawPayload = payload.payload as Record<string, unknown>;
    const bodyToSend: Record<string, unknown> = {
      ...rawPayload,
      to: recipient,
    };

    const endpoint = `${this.apiBaseUrl}/${this.phoneNumberId}/messages`;

    try {
      const result = await this.sendFn(endpoint, bodyToSend);
      return result.ok
        ? { ok: true, platform: this.platform, recipient, attempts: 1 }
        : {
            ok: false,
            platform: this.platform,
            recipient,
            error: redactWhatsAppError(result.error ?? 'WhatsApp delivery failed', this.apiToken),
            attempts: 1,
            ...(result.retryAfterSec !== undefined
              ? { retryAfterSec: result.retryAfterSec }
              : {}),
            ...(result.permanent !== undefined ? { permanent: result.permanent } : {}),
          };
    } catch (err) {
      return {
        ok: false,
        platform: this.platform,
        recipient,
        error: redactWhatsAppError(
          err instanceof Error ? err.message : String(err),
          this.apiToken,
        ),
        attempts: 1,
      };
    }
  }

  /** WhatsApp supports single-tap quick-reply buttons (up to 3) and list menus (4–10). */
  public supportsQuickReplies(): boolean {
    return true;
  }
}
