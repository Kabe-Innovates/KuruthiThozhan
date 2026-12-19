/**
 * WhatsApp platform adapter for KuruthiThozhan (Phase 2).
 *
 * Implements the {@link PlatformAdapter} port for WhatsApp Cloud API.
 * Translates between WhatsApp Cloud API webhook wire format and normalized
 * {@link InboundMessage} / {@link OutboundMessage} models (Req 7.1, 7.6).
 *
 * WhatsApp supports interactive quick-reply buttons (up to 3 buttons per message).
 * When more than 3 actions are present, it falls back to a numbered text prompt
 * while preserving every informational field (Req 7.6).
 */

import { renderBloodType } from '../domain/bloodType.js';
import type { MatchTier, Platform, Urgency } from '../domain/types.js';
import type {
  AlertFields,
  DeliveryResult,
  InboundMessage,
  OutboundMessage,
  PlatformAdapter,
  PlatformId,
  PlatformPayload,
} from './port.js';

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

export interface WhatsAppInboundMessage {
  readonly from: string;
  readonly id: string;
  readonly timestamp: string | number;
  readonly type: 'text' | 'location' | 'interactive' | 'image' | string;
  readonly text?: WhatsAppTextMessage;
  readonly location?: WhatsAppLocationMessage;
  readonly interactive?: WhatsAppInteractiveMessage;
  readonly image?: { readonly id: string; readonly caption?: string };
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
      readonly type: 'interactive';
      readonly interactive: {
        readonly type: 'button';
        readonly header?: { readonly type: 'text'; readonly text: string };
        readonly body: { readonly text: string };
        readonly action: {
          readonly buttons: readonly WhatsAppOutboundButton[];
        };
      };
    };

/**
 * Transport function for WhatsApp Cloud API delivery.
 */
export type WhatsAppSendFn = (
  endpoint: string,
  payload: Record<string, unknown>,
) => Promise<{ ok: boolean; error?: string }>;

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
/* Helper Functions                                                           */
/* -------------------------------------------------------------------------- */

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

function buildFullBodyText(msg: OutboundMessage): string {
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
  return parts.join('\n\n');
}

/* -------------------------------------------------------------------------- */
/* WhatsAppAdapter Implementation                                             */
/* -------------------------------------------------------------------------- */

const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

function redactWhatsAppError(message: string, token: string): string {
  let redacted = message.replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]');
  if (token.length > 0) {
    redacted = redacted.split(token).join('[REDACTED]');
  }
  return redacted;
}

export class WhatsAppAdapter implements PlatformAdapter {
  public readonly platform: Platform = 'WHATSAPP';
  private readonly sendFn: WhatsAppSendFn;
  private readonly phoneNumberId: string;
  private readonly apiBaseUrl: string;

  public constructor(options: WhatsAppAdapterOptions = {}) {
    this.phoneNumberId = options.phoneNumberId ?? process.env['WHATSAPP_PHONE_NUMBER_ID'] ?? '';
    const rawBaseUrl = (options.apiBaseUrl ?? 'https://graph.facebook.com/v19.0').replace(/\/+$/, '');
    const parsedUrl = new URL(rawBaseUrl);
    if (parsedUrl.protocol !== 'https:') {
      throw new Error(`WhatsApp apiBaseUrl must use https: protocol, got ${parsedUrl.protocol}`);
    }
    this.apiBaseUrl = rawBaseUrl;

    if (options.sendFn !== undefined) {
      this.sendFn = options.sendFn;
    } else {
      const token = options.apiToken ?? process.env['WHATSAPP_API_TOKEN'] ?? '';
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
            return {
              ok: false,
              error: redactWhatsAppError(`WhatsApp API error (${res.status}): ${errText}`, token),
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
   * Normalizes an inbound WhatsApp webhook or message payload into an {@link InboundMessage}.
   */
  public parseInbound(raw: unknown): InboundMessage {
    const defaultDate = new Date();

    if (typeof raw !== 'object' || raw === null) {
      return {
        platform: this.platform,
        senderId: '',
        kind: 'text',
        text: '',
        timestamp: defaultDate,
      };
    }

    const payload = raw as Record<string, unknown>;

    // Case 1: Full Meta Cloud API Webhook wrapper
    let msgObj: WhatsAppInboundMessage | undefined;
    if (Array.isArray(payload['entry'])) {
      const webhook = raw as WhatsAppWebhookPayload;
      const changes = webhook.entry?.[0]?.changes;
      const value = changes?.[0]?.value;
      msgObj = value?.messages?.[0];
      if (msgObj === undefined) {
        return {
          platform: this.platform,
          senderId: '',
          kind: 'text',
          text: '',
          timestamp: defaultDate,
        };
      }
    } else if (typeof payload['from'] === 'string') {
      // Case 2: Direct message object
      msgObj = raw as WhatsAppInboundMessage;
    }

    if (msgObj === undefined) {
      return {
        platform: this.platform,
        senderId: '',
        kind: 'text',
        text: typeof payload['text'] === 'string' ? (payload['text'] as string) : '',
        timestamp: defaultDate,
      };
    }

    const senderId = msgObj.from ?? '';
    const tsSec = typeof msgObj.timestamp === 'number' ? msgObj.timestamp : parseInt(String(msgObj.timestamp), 10);
    const timestamp = Number.isFinite(tsSec) && tsSec > 0 ? new Date(tsSec * 1000) : defaultDate;

    // Interactive button reply
    if (msgObj.type === 'interactive' && msgObj.interactive !== undefined) {
      const reply = msgObj.interactive.button_reply ?? msgObj.interactive.list_reply;
      const actionPayload = reply?.id ?? '';
      return {
        platform: this.platform,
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
        platform: this.platform,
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
        platform: this.platform,
        senderId,
        kind: 'photo',
        photoFileId: msgObj.image.id,
        ...(msgObj.image.caption !== undefined ? { text: msgObj.image.caption } : {}),
        timestamp,
      };
    }

    // Free text message
    return {
      platform: this.platform,
      senderId,
      kind: 'text',
      text: msgObj.text?.body ?? '',
      timestamp,
    };
  }

  /**
   * Adapts an {@link OutboundMessage} to WhatsApp Cloud API format.
   * Preserves all informational fields. Uses interactive buttons if actions <= 3.
   */
  public render(msg: OutboundMessage): PlatformPayload {
    const fullBody = buildFullBodyText(msg);
    const actions = msg.actions ?? [];

    let payload: WhatsAppOutboundPayload;

    // WhatsApp supports up to 3 interactive reply buttons per message
    if (actions.length > 0 && actions.length <= 3) {
      const buttons: WhatsAppOutboundButton[] = actions.map((act) => ({
        type: 'reply',
        reply: {
          id: act.payload,
          // WhatsApp button title max length is 20 characters
          title: act.label.length > 20 ? act.label.slice(0, 17) + '...' : act.label,
        },
      }));

      payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        type: 'interactive',
        interactive: {
          type: 'button',
          ...(msg.title !== undefined ? { header: { type: 'text', text: msg.title } } : {}),
          body: { text: fullBody },
          action: { buttons },
        },
      };
    } else if (actions.length > 3) {
      // Fallback: append numbered action list for commands exceeding 3 buttons
      const actionLines = actions.map((act, i) => `[${i + 1}] ${act.label}`);
      const textWithActions = `${fullBody}\n\nOptions:\n${actionLines.join('\n')}`;
      payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        type: 'text',
        text: { body: textWithActions },
      };
    } else {
      payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        type: 'text',
        text: { body: fullBody },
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
            error: redactWhatsAppError(result.error ?? 'WhatsApp delivery failed', ''),
            attempts: 1,
          };
    } catch (err) {
      return {
        ok: false,
        platform: this.platform,
        recipient,
        error: redactWhatsAppError(err instanceof Error ? err.message : String(err), ''),
        attempts: 1,
      };
    }
  }

  /** WhatsApp supports single-tap quick-reply buttons (up to 3). */
  public supportsQuickReplies(): boolean {
    return true;
  }
}
