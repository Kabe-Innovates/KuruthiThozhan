/**
 * Hexagonal messaging port and normalized message models for KuruthiThozhan.
 *
 * Canonical location under `src/ports/` so domain services and orchestration
 * depend only on ports — never on `src/adapters/`.
 */

import type {
  BloodType,
  MatchTier,
  Platform,
  Urgency,
} from '../domain/types.js';

export type PlatformId = string;

export type InboundKind = 'text' | 'location' | 'action' | 'contact' | 'photo';

export interface InboundMessage {
  readonly platform: Platform;
  readonly senderId: PlatformId;
  readonly kind: InboundKind;
  readonly text?: string;
  readonly location?: {
    readonly lat: number;
    readonly lng: number;
    readonly name?: string;
  };
  readonly actionPayload?: string;
  readonly contactPhone?: string;
  readonly contactSelfVerified?: boolean;
  readonly chatType?: 'private' | 'group' | 'supergroup' | 'channel';
  readonly photoFileId?: string;
  readonly timestamp: Date;
}

export type OutboundActionKind = 'accept' | 'decline' | 'report' | 'generic';

export interface OutboundAction {
  readonly kind: OutboundActionKind;
  readonly label: string;
  readonly payload: string;
  readonly url?: string;
}

export interface AlertFields {
  readonly hospitalName: string;
  readonly bloodType: BloodType;
  readonly urgency: Urgency;
  readonly distanceKm: number;
  readonly tier: MatchTier;
}

export interface OutboundMessage {
  readonly title?: string;
  readonly body: string;
  readonly alert?: AlertFields;
  readonly actions?: readonly OutboundAction[];
  readonly inputRequest?: 'contact' | 'location' | 'contact_or_skip';
  readonly photoFileId?: string;
  readonly clearKeyboard?: boolean;
}

export interface PlatformPayload {
  readonly platform: Platform;
  readonly payload: unknown;
  readonly source: OutboundMessage;
}

export interface DeliveryResult {
  readonly ok: boolean;
  readonly platform: Platform;
  readonly recipient: PlatformId;
  readonly error?: string;
  readonly attempts?: number;
  readonly retryAfterSec?: number;
  readonly permanent?: boolean;
}

export interface PlatformAdapter {
  readonly platform: Platform;
  parseInbound(raw: unknown): InboundMessage;
  render(msg: OutboundMessage): PlatformPayload;
  send(recipient: PlatformId, payload: PlatformPayload): Promise<DeliveryResult>;
  supportsQuickReplies(): boolean;
}
