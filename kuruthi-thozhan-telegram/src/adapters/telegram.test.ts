import { describe, expect, it, vi } from 'vitest';

import { renderBloodType } from '../domain/bloodType.js';
import type { OutboundMessage, PlatformPayload } from './port.js';
import {
  TelegramAdapter,
  type TelegramSendFn,
  type TelegramSendMessageParams,
} from './telegram.js';

const adapter = new TelegramAdapter();

describe('TelegramAdapter.parseInbound', () => {
  it('normalizes a text message and derives senderId from from id', () => {
    const inbound = adapter.parseInbound({
      message: { chat: { id: 12345 }, from: { id: 999 }, date: 1700000000, text: 'A+' },
    });
    expect(inbound).toMatchObject({
      platform: 'TELEGRAM',
      senderId: '999',
      kind: 'text',
      text: 'A+',
    });
    expect(inbound.timestamp).toEqual(new Date(1700000000 * 1000));
  });

  it('normalizes a location message', () => {
    const inbound = adapter.parseInbound({
      message: { chat: { id: 7 }, location: { latitude: 13.08, longitude: 80.27 } },
    });
    expect(inbound.kind).toBe('location');
    expect(inbound.location).toEqual({ lat: 13.08, lng: 80.27 });
    expect(inbound.senderId).toBe('7');
  });

  it('normalizes a callback query into an action with senderId from from id', () => {
    const inbound = adapter.parseInbound({
      callback_query: {
        from: { id: 42 },
        message: { chat: { id: 555 } },
        data: 'accept:alert-1',
      },
    });
    expect(inbound.kind).toBe('action');
    expect(inbound.actionPayload).toBe('accept:alert-1');
    expect(inbound.senderId).toBe('42');
  });

  it('falls back to from id when chat id is absent', () => {
    const inbound = adapter.parseInbound({ message: { from: { id: 88 }, text: 'hi' } });
    expect(inbound.senderId).toBe('88');
  });

  it('degrades malformed input to an empty text message rather than throwing', () => {
    const inbound = adapter.parseInbound(null);
    expect(inbound.kind).toBe('text');
    expect(inbound.text).toBe('');
    expect(inbound.senderId).toBe('');
  });
});

describe('TelegramAdapter.render', () => {
  const alertMsg: OutboundMessage = {
    title: '🩸 Urgent blood request',
    body: 'A donor match is needed.',
    alert: {
      hospitalName: 'Apollo Hospital',
      bloodType: 'O_NEG',
      urgency: 'critical',
      distanceKm: 3.25,
      tier: 'COMPATIBLE',
    },
    actions: [
      { kind: 'accept', label: 'Accept', payload: 'accept:a1' },
      { kind: 'decline', label: 'Decline', payload: 'decline:a1' },
      { kind: 'report', label: 'Report', payload: 'report:a1' },
    ],
  };

  it('includes every informational field in the rendered text (Req 7.6)', () => {
    const payload = adapter.render(alertMsg);
    const params = payload.payload as TelegramSendMessageParams;
    const text = params.text;

    expect(text).toContain('🩸 Urgent blood request');
    expect(text).toContain('A donor match is needed.');
    expect(text).toContain('Apollo Hospital');
    expect(text).toContain(renderBloodType('O_NEG'));
    expect(text).toContain('Critical');
    expect(text).toContain('3.3 km');
    expect(text).toContain('Compatible match');
  });

  it('renders one inline button per action carrying callback_data = payload', () => {
    const payload = adapter.render(alertMsg);
    const params = payload.payload as TelegramSendMessageParams;
    expect(params.reply_markup?.inline_keyboard).toEqual([
      [{ text: 'Accept', callback_data: 'accept:a1' }],
      [{ text: 'Decline', callback_data: 'decline:a1' }],
      [{ text: 'Report', callback_data: 'report:a1' }],
    ]);
  });

  it('keeps a back-reference to the source message', () => {
    const payload = adapter.render(alertMsg);
    expect(payload.source).toBe(alertMsg);
    expect(payload.platform).toBe('TELEGRAM');
  });

  it('omits reply_markup when there are no actions', () => {
    const payload = adapter.render({ body: 'plain notification' });
    const params = payload.payload as TelegramSendMessageParams;
    expect(params.reply_markup).toBeUndefined();
    expect(params.text).toBe('plain notification');
  });
});

describe('TelegramAdapter.send', () => {
  const payload: PlatformPayload = adapter.render({
    body: 'hello',
    actions: [{ kind: 'accept', label: 'Accept', payload: 'accept:x' }],
  });

  it('delivers via the injected transport and reports success', async () => {
    const sendFn: TelegramSendFn = vi.fn().mockResolvedValue({ ok: true });
    const tg = new TelegramAdapter({ sendFn });

    const result = await tg.send('chat-1', payload);

    expect(result).toEqual({
      ok: true,
      platform: 'TELEGRAM',
      recipient: 'chat-1',
      attempts: 1,
    });
    expect(sendFn).toHaveBeenCalledWith(
      'sendMessage',
      expect.objectContaining({ chat_id: 'chat-1', text: 'hello' }),
    );
  });

  it('reports failure when the transport returns ok=false', async () => {
    const sendFn: TelegramSendFn = vi
      .fn()
      .mockResolvedValue({ ok: false, error: 'chat not found' });
    const tg = new TelegramAdapter({ sendFn });

    const result = await tg.send('bad', payload);

    expect(result.ok).toBe(false);
    expect(result.error).toBe('chat not found');
    expect(result.attempts).toBe(1);
  });

  it('reports failure when the transport throws', async () => {
    const sendFn: TelegramSendFn = vi.fn().mockRejectedValue(new Error('network down'));
    const tg = new TelegramAdapter({ sendFn });

    const result = await tg.send('chat-1', payload);

    expect(result.ok).toBe(false);
    expect(result.error).toBe('network down');
  });
});

describe('TelegramAdapter.supportsQuickReplies', () => {
  it('returns true (Telegram has inline buttons, Req 5.1)', () => {
    expect(adapter.supportsQuickReplies()).toBe(true);
  });
});
