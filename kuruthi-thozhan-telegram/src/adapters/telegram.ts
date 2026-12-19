/**
 * Telegram platform adapter for KuruthiThozhan (Phase 1).
 *
 * Implements the {@link PlatformAdapter} port for Telegram — the only platform
 * built in Phase 1 (design "Phased Delivery Strategy"). Telegram offers native
 * inline buttons, so accept / decline / report are rendered as single-tap
 * inline keyboard buttons ({@link TelegramAdapter.supportsQuickReplies} returns
 * `true`, Req 5.1).
 *
 * This module is the ONLY place Telegram's wire format is known. It translates:
 *   - inbound Telegram updates (text / location / callback queries) into the
 *     platform-agnostic {@link InboundMessage} (Req 7.1);
 *   - outbound {@link OutboundMessage}s into Telegram `sendMessage` params,
 *     preserving EVERY informational field in the message text (Req 7.6,
 *     Property 36).
 *
 * To stay testable and avoid a hard Telegram SDK dependency, network delivery
 * is performed through an injectable {@link TelegramSendFn}. Tests pass a fake;
 * production passes a thin Bot-API wrapper (the built-in default).
 */

import { renderBloodType } from '../domain/bloodType.js';
import type { MatchTier, Urgency } from '../domain/types.js';
import { httpsFetch } from './http.js';
import type {
  AlertFields,
  DeliveryResult,
  InboundMessage,
  OutboundAction,
  OutboundMessage,
  PlatformAdapter,
  PlatformId,
  PlatformPayload,
} from './port.js';

/* -------------------------------------------------------------------------- */
/* Telegram wire types (minimal — only the fields this adapter reads/writes).  */
/* -------------------------------------------------------------------------- */

/** A Telegram user/account, as it appears in updates. */
interface TelegramUser {
  readonly id: number | string;
}

/** A Telegram chat, as it appears in updates. */
interface TelegramChat {
  readonly id: number | string;
  readonly type?: 'private' | 'group' | 'supergroup' | 'channel';
}

/** A shared location attached to a Telegram message. */
interface TelegramLocation {
  readonly latitude: number;
  readonly longitude: number;
}

/** A shared contact attached to a Telegram message. */
interface TelegramContact {
  readonly phone_number: string;
  readonly user_id?: number | string;
}

/** A photo size entry attached to a Telegram message. */
interface TelegramPhotoSize {
  readonly file_id: string;
  readonly width?: number;
  readonly height?: number;
}

/** A Telegram message object (subset). */
interface TelegramMessage {
  readonly chat?: TelegramChat;
  readonly from?: TelegramUser;
  readonly date?: number;
  readonly text?: string;
  readonly caption?: string;
  readonly location?: TelegramLocation;
  readonly contact?: TelegramContact;
  readonly photo?: readonly TelegramPhotoSize[];
}

/** A Telegram inline-button callback query (subset). */
interface TelegramCallbackQuery {
  readonly from?: TelegramUser;
  readonly message?: TelegramMessage;
  readonly data?: string;
}

/** A Telegram update envelope (subset). */
interface TelegramUpdate {
  readonly message?: TelegramMessage;
  readonly edited_message?: TelegramMessage;
  readonly callback_query?: TelegramCallbackQuery;
}

/** A single Telegram inline keyboard button. */
interface TelegramInlineButton {
  readonly text: string;
  readonly callback_data?: string;
  readonly url?: string;
}

/** A single Telegram reply keyboard button (for 1-tap contact/location). */
interface TelegramReplyKeyboardButton {
  readonly text: string;
  readonly request_contact?: boolean;
  readonly request_location?: boolean;
}

/**
 * The `sendMessage` / `sendPhoto` params produced by {@link TelegramAdapter.render}.
 *
 * `chat_id` is intentionally absent at render time — it is injected from the
 * recipient during {@link TelegramAdapter.send}, since the same rendered
 * payload may be delivered to different recipients.
 */
export interface TelegramSendMessageParams {
  readonly text: string;
  readonly photo?: string;
  readonly reply_markup?: {
    readonly inline_keyboard?: readonly (readonly TelegramInlineButton[])[];
    readonly keyboard?: readonly (readonly TelegramReplyKeyboardButton[])[];
    readonly resize_keyboard?: boolean;
    readonly one_time_keyboard?: boolean;
    readonly is_persistent?: boolean;
    readonly input_field_placeholder?: string;
    readonly remove_keyboard?: boolean;
  };
}

/**
 * Injectable transport used by {@link TelegramAdapter.send}.
 *
 * Resolves to `{ ok: true }` on success or `{ ok: false, error }` on a
 * platform/transport failure. Implementations MUST NOT throw for ordinary
 * delivery failures; rejecting the promise is treated as a failed attempt.
 *
 * @param method - the Bot API method (e.g. `"sendMessage"`).
 * @param params - the method params, including the resolved `chat_id`.
 */
export type TelegramSendFn = (
  method: string,
  params: Record<string, unknown>,
) => Promise<{
  ok: boolean;
  error?: string;
  retryAfterSec?: number;
  permanent?: boolean;
}>;

/** Construction options for {@link TelegramAdapter}. */
export interface TelegramAdapterOptions {
  /** Bot token used by the default transport (ignored when `sendFn` is set). */
  readonly token?: string;
  /** Custom transport; tests pass a fake to avoid real network calls. */
  readonly sendFn?: TelegramSendFn;
  /** Base URL for the Bot API (default `https://api.telegram.org`). */
  readonly apiBaseUrl?: string;
}

/* -------------------------------------------------------------------------- */
/* Small safe-access helpers (raw inbound is `unknown`).                       */
/* -------------------------------------------------------------------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Coerce a Telegram numeric/string id into a {@link PlatformId} string. */
function idToPlatformId(id: number | string | undefined): string | undefined {
  if (typeof id === 'number') {
    return String(id);
  }
  if (typeof id === 'string' && id.length > 0) {
    return id;
  }
  return undefined;
}

/** Redact bot tokens of the form `/bot<token>` from error strings. */
function redactBotToken(message: string): string {
  return message.replace(/\/bot[^/\s]+/g, '/bot[REDACTED]');
}

/** Validate a Telegram chat type string against the normalized union. */
function parseChatType(
  raw: unknown,
): 'private' | 'group' | 'supergroup' | 'channel' | undefined {
  if (
    raw === 'private' ||
    raw === 'group' ||
    raw === 'supergroup' ||
    raw === 'channel'
  ) {
    return raw;
  }
  return undefined;
}

/** Convert a Telegram unix-second timestamp into a `Date`, defaulting to now. */
function toTimestamp(date: number | undefined): Date {
  return typeof date === 'number' && Number.isFinite(date)
    ? new Date(date * 1000)
    : new Date();
}

/* -------------------------------------------------------------------------- */
/* Render helpers — human-readable labels for informational fields.            */
/* -------------------------------------------------------------------------- */

/** Human-readable label for an urgency level. */
function renderUrgency(urgency: Urgency): string {
  switch (urgency) {
    case 'critical':
      return 'Critical';
    case 'urgent':
      return 'Urgent';
    case 'routine':
      return 'Routine';
  }
}

/** Human-readable label for a match tier (Req 10.3). */
function renderTier(tier: MatchTier): string {
  return tier === 'EXACT' ? 'Exact match' : 'Compatible match';
}

/** Format a distance in kilometres for display. */
function renderDistance(distanceKm: number): string {
  // One decimal place keeps the text compact while staying informative.
  const rounded = Math.round(distanceKm * 10) / 10;
  return `${rounded} km`;
}

/**
 * Build the message text, guaranteeing every informational field appears.
 *
 * Order: optional title, body, then each {@link AlertFields} field on its own
 * labelled line. This is what makes Telegram rendering satisfy Property 36 even
 * though the structured fields also drive the inline keyboard.
 */
function buildText(msg: OutboundMessage): string {
  const lines: string[] = [];

  if (msg.title !== undefined && msg.title.length > 0) {
    lines.push(msg.title);
  }
  lines.push(msg.body);

  const alert: AlertFields | undefined = msg.alert;
  if (alert !== undefined) {
    lines.push(`Hospital: ${alert.hospitalName}`);
    lines.push(`Blood type: ${renderBloodType(alert.bloodType)}`);
    lines.push(`Urgency: ${renderUrgency(alert.urgency)}`);
    lines.push(`Distance: ${renderDistance(alert.distanceKm)}`);
    lines.push(`Match: ${renderTier(alert.tier)}`);
  }

  return lines.join('\n');
}

/**
 * Map outbound actions onto a Telegram inline keyboard. Each action becomes a
 * single-tap button whose `callback_data` is the action's opaque payload, which
 * Telegram echoes back via `callback_query.data` on tap (Req 5.1).
 */
function buildInlineKeyboard(
  actions: readonly OutboundAction[],
): readonly (readonly TelegramInlineButton[])[] {
  // One button per row keeps long labels readable on narrow mobile screens.
  return actions.map((action) => {
    if (action.url !== undefined) {
      return [{ text: action.label, url: action.url }];
    }
    const byteLen = Buffer.byteLength(action.payload, 'utf8');
    if (byteLen > 64) {
      console.warn(
        `[TelegramAdapter] callback_data exceeds 64 UTF-8 bytes (${byteLen}): "${action.payload.slice(0, 32)}..."`,
      );
    }
    return [{ text: action.label, callback_data: action.payload }];
  });
}

/* -------------------------------------------------------------------------- */
/* Default transport.                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Default Bot-API transport using global `fetch`. Used only when no `sendFn` is
 * injected; never exercised by tests (which inject a fake).
 */
function makeDefaultSendFn(
  token: string | undefined,
  apiBaseUrl: string,
): TelegramSendFn {
  return async (method, params) => {
    if (token === undefined || token.length === 0) {
      return { ok: false, error: 'Telegram bot token is not configured' };
    }
    const url = `${apiBaseUrl}/bot${token}/${method}`;
    let response;
    try {
      response = await httpsFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message || err.name : String(err);
      return { ok: false, error: redactBotToken(msg) };
    }
    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      const error = redactBotToken(
        `Telegram API ${response.status}${errBody ? `: ${errBody}` : ''}`,
      );
      if (response.status === 429) {
        try {
          const parsed: unknown = JSON.parse(errBody);
          if (isRecord(parsed) && isRecord(parsed['parameters'])) {
            const retryAfter = parsed['parameters']['retry_after'];
            if (
              typeof retryAfter === 'number' &&
              Number.isFinite(retryAfter) &&
              retryAfter > 0
            ) {
              return { ok: false, error, retryAfterSec: retryAfter };
            }
          }
        } catch {
          // Ignore malformed JSON body on 429
        }
        return { ok: false, error };
      }
      if (response.status === 400 || response.status === 403) {
        return { ok: false, error, permanent: true };
      }
      return { ok: false, error };
    }
    const json: unknown = await response.json();
    if (isRecord(json) && json['ok'] === true) {
      return { ok: true };
    }
    const description = redactBotToken(
      isRecord(json) && typeof json['description'] === 'string'
        ? json['description']
        : 'Telegram API returned ok=false',
    );
    if (isRecord(json)) {
      const errorCode = json['error_code'];
      if (errorCode === 429 && isRecord(json['parameters'])) {
        const retryAfter = json['parameters']['retry_after'];
        if (
          typeof retryAfter === 'number' &&
          Number.isFinite(retryAfter) &&
          retryAfter > 0
        ) {
          return { ok: false, error: description, retryAfterSec: retryAfter };
        }
      }
      if (errorCode === 400 || errorCode === 403) {
        return { ok: false, error: description, permanent: true };
      }
    }
    return { ok: false, error: description };
  };
}

/* -------------------------------------------------------------------------- */
/* Adapter.                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Telegram implementation of the {@link PlatformAdapter} port.
 */
export class TelegramAdapter implements PlatformAdapter {
  public readonly platform = 'TELEGRAM' as const;

  private readonly sendFn: TelegramSendFn;

  public constructor(options: TelegramAdapterOptions = {}) {
    const apiBaseUrl = options.apiBaseUrl ?? 'https://api.telegram.org';
    this.sendFn =
      options.sendFn ?? makeDefaultSendFn(options.token, apiBaseUrl);
  }

  /**
   * Normalize a raw Telegram update into an {@link InboundMessage}.
   *
   * Handles inline-button taps (callback queries), shared locations, and text
   * messages, in that order of precedence. Defensive against malformed input:
   * unknown shapes degrade to an empty `text` message rather than throwing.
   */
  public parseInbound(raw: unknown): InboundMessage {
    const update: TelegramUpdate = isRecord(raw)
      ? (raw as TelegramUpdate)
      : {};

    // 1. Inline-button tap → action.
    const callback = update.callback_query;
    if (callback !== undefined) {
      const senderId =
        idToPlatformId(callback.from?.id) ??
        idToPlatformId(callback.message?.chat?.id) ??
        '';
      const chatType = parseChatType(callback.message?.chat?.type);
      const base = {
        platform: this.platform,
        senderId,
        kind: 'action' as const,
        timestamp: toTimestamp(callback.message?.date),
        ...(chatType !== undefined ? { chatType } : {}),
      };
      return typeof callback.data === 'string'
        ? { ...base, actionPayload: callback.data }
        : base;
    }

    // Ignore edited_message updates — only process new messages and callbacks.
    const message = update.message;
    if (message === undefined) {
      return {
        platform: this.platform,
        senderId: '',
        kind: 'text',
        text: '',
        timestamp: new Date(),
      };
    }
    const senderId =
      idToPlatformId(message.from?.id) ??
      idToPlatformId(message.chat?.id) ??
      '';
    const chatType = parseChatType(message.chat?.type);
    const chatTypeProp = chatType !== undefined ? { chatType } : {};
    const timestamp = toTimestamp(message.date);

    // 2. Shared contact → contact.
    const contact = message.contact;
    if (contact !== undefined && typeof contact.phone_number === 'string') {
      const contactSelfVerified =
        contact.user_id !== undefined &&
        message.from?.id !== undefined &&
        String(contact.user_id) === String(message.from.id);
      return {
        platform: this.platform,
        senderId,
        kind: 'contact',
        contactPhone: contact.phone_number,
        contactSelfVerified,
        timestamp,
        ...chatTypeProp,
      };
    }

    // 3. Shared photo → photo (pick largest resolution, last entry).
    const photos = message.photo;
    if (Array.isArray(photos) && photos.length > 0) {
      const largest = photos[photos.length - 1];
      if (largest !== undefined && typeof largest.file_id === 'string') {
        const base = {
          platform: this.platform,
          senderId,
          kind: 'photo' as const,
          photoFileId: largest.file_id,
          timestamp,
          ...chatTypeProp,
        };
        return typeof message.caption === 'string'
          ? { ...base, text: message.caption }
          : base;
      }
    }

    // 4. Shared location → location.
    const location = message.location;
    if (
      location !== undefined &&
      typeof location.latitude === 'number' &&
      typeof location.longitude === 'number'
    ) {
      return {
        platform: this.platform,
        senderId,
        kind: 'location',
        location: { lat: location.latitude, lng: location.longitude },
        timestamp,
        ...chatTypeProp,
      };
    }

    // 5. Anything else → text (empty string when no text present).
    return {
      platform: this.platform,
      senderId,
      kind: 'text',
      text: typeof message.text === 'string' ? message.text : '',
      timestamp,
      ...chatTypeProp,
    };
  }

  /**
   * Render an {@link OutboundMessage} into Telegram `sendMessage` params.
   *
   * Every informational field is included in the message text (Req 7.6,
   * Property 36); actions additionally become inline keyboard buttons. The
   * source message is kept on the {@link PlatformPayload} for traceability.
   */
  public render(msg: OutboundMessage): PlatformPayload {
    const text = buildText(msg);
    const actions = msg.actions ?? [];

    let replyMarkup: TelegramSendMessageParams['reply_markup'] | undefined;
    if (actions.length > 0) {
      replyMarkup = { inline_keyboard: buildInlineKeyboard(actions) };
    } else if (msg.inputRequest === 'contact') {
      replyMarkup = {
        keyboard: [[{ text: '📱 Share phone number', request_contact: true }]],
        resize_keyboard: true,
        one_time_keyboard: true,
        input_field_placeholder: 'Tap Share phone number',
      };
    } else if (msg.inputRequest === 'contact_or_skip') {
      replyMarkup = {
        keyboard: [
          [{ text: '📱 Share my phone number', request_contact: true }],
          [{ text: '🔒 Keep private' }],
        ],
        resize_keyboard: true,
        one_time_keyboard: true,
        input_field_placeholder: 'Share phone or tap Keep private',
      };
    } else if (msg.inputRequest === 'location') {
      replyMarkup = {
        keyboard: [[{ text: '📍 Share GPS location', request_location: true }]],
        resize_keyboard: true,
        one_time_keyboard: true,
        input_field_placeholder: 'Tap Share GPS location',
      };
    } else if (msg.clearKeyboard === true) {
      replyMarkup = { remove_keyboard: true };
    }

    const params: TelegramSendMessageParams = {
      text,
      ...(msg.photoFileId !== undefined ? { photo: msg.photoFileId } : {}),
      ...(replyMarkup !== undefined ? { reply_markup: replyMarkup } : {}),
    };

    return {
      platform: this.platform,
      payload: params,
      source: msg,
    };
  }

  /**
   * Deliver a rendered payload via the injected transport.
   *
   * Performs a single attempt; the delivery service owns the ≤ 3 retry /
   * failover policy (Req 7.7). The recipient becomes the Telegram `chat_id`.
   */
  public async send(
    recipient: PlatformId,
    payload: PlatformPayload,
  ): Promise<DeliveryResult> {
    const params = payload.payload as TelegramSendMessageParams;
    const isPhoto = typeof params.photo === 'string' && params.photo.length > 0;
    const caption =
      params.text.length > 1024 ? `${params.text.slice(0, 1021)}...` : params.text;
    const textParams: Record<string, unknown> = {
      chat_id: recipient,
      text: params.text,
    };
    const photoParams: Record<string, unknown> = {
      chat_id: recipient,
      photo: params.photo,
      caption,
    };
    if (params.reply_markup !== undefined) {
      textParams['reply_markup'] = params.reply_markup;
      photoParams['reply_markup'] = params.reply_markup;
    }

    const toFailure = (res: {
      error?: string;
      retryAfterSec?: number;
      permanent?: boolean;
    }): DeliveryResult => ({
      ok: false,
      platform: this.platform,
      recipient,
      error: redactBotToken(res.error ?? 'Telegram delivery failed'),
      attempts: 1,
      ...(res.retryAfterSec !== undefined
        ? { retryAfterSec: res.retryAfterSec }
        : {}),
      ...(res.permanent !== undefined ? { permanent: res.permanent } : {}),
    });

    try {
      const result = await this.sendFn(
        isPhoto ? 'sendPhoto' : 'sendMessage',
        isPhoto ? photoParams : textParams,
      );
      if (result.ok) {
        return {
          ok: true,
          platform: this.platform,
          recipient,
          attempts: 1,
        };
      }
      // Fall back to sendMessage with full text if sendPhoto failed (non-429).
      if (isPhoto && result.retryAfterSec === undefined) {
        const fallback = await this.sendFn('sendMessage', textParams);
        if (fallback.ok) {
          return {
            ok: true,
            platform: this.platform,
            recipient,
            attempts: 1,
          };
        }
        return toFailure(fallback);
      }
      return toFailure(result);
    } catch (err) {
      const message = redactBotToken(
        err instanceof Error ? err.message || err.name : String(err),
      );
      return {
        ok: false,
        platform: this.platform,
        recipient,
        error: message,
        attempts: 1,
      };
    }
  }

  /** Telegram supports single-tap inline buttons (Req 5.1). */
  public supportsQuickReplies(): boolean {
    return true;
  }
}
