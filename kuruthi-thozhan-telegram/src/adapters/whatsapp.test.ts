import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  WhatsAppAdapter,
  parseInboundBatch,
  verifyWebhookSignature,
} from './whatsapp.js';
import type { OutboundMessage } from '../ports/messaging.js';

describe('WhatsAppAdapter', () => {
  const adapter = new WhatsAppAdapter({
    phoneNumberId: 'test_phone_id',
    apiToken: 'test_token',
    sendFn: async () => ({ ok: true }),
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('supportsQuickReplies', () => {
    it('returns true', () => {
      expect(adapter.supportsQuickReplies()).toBe(true);
    });
  });

  describe('verifyWebhookSignature', () => {
    const secret = 'meta_app_secret_123';
    const body = JSON.stringify({ object: 'whatsapp_business_account' });
    const validSig = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

    it('accepts valid HMAC-SHA256 signatures for string and Buffer bodies', () => {
      expect(verifyWebhookSignature(body, validSig, secret)).toBe(true);
      expect(verifyWebhookSignature(Buffer.from(body, 'utf8'), validSig.toUpperCase().replace('SHA256=', 'sha256='), secret)).toBe(true);
    });

    it('rejects wrong secret', () => {
      expect(verifyWebhookSignature(body, validSig, 'different_secret')).toBe(false);
    });

    it('rejects empty secret, missing header, and malformed headers', () => {
      expect(verifyWebhookSignature(body, validSig, '')).toBe(false);
      expect(verifyWebhookSignature(body, undefined, secret)).toBe(false);
      expect(verifyWebhookSignature(body, '', secret)).toBe(false);
      expect(verifyWebhookSignature(body, 'sha1=' + 'a'.repeat(40), secret)).toBe(false);
      expect(verifyWebhookSignature(body, 'sha256=deadbeef', secret)).toBe(false);
      expect(verifyWebhookSignature(body, 'sha256=' + 'z'.repeat(64), secret)).toBe(false);
    });
  });

  describe('parseInboundBatch', () => {
    it('parses all messages across multiple entries and changes', () => {
      const webhook = {
        object: 'whatsapp_business_account',
        entry: [
          {
            id: 'biz_1',
            changes: [
              {
                value: {
                  messages: [
                    {
                      from: '919876543210',
                      id: 'wamid_1',
                      timestamp: '1711000000',
                      type: 'text',
                      text: { body: 'first' },
                    },
                    {
                      from: '919876543211',
                      id: 'wamid_2',
                      timestamp: '1711000001',
                      type: 'interactive',
                      interactive: {
                        type: 'list_reply',
                        list_reply: { id: 'blood:O_NEG', title: 'O-' },
                      },
                    },
                  ],
                },
              },
              {
                value: {
                  messages: [
                    {
                      from: '919876543212',
                      id: 'wamid_3',
                      timestamp: '1711000002',
                      type: 'text',
                      text: { body: 'third' },
                    },
                  ],
                },
              },
            ],
          },
          {
            id: 'biz_2',
            changes: [
              {
                value: {
                  messages: [
                    {
                      from: '919876543213',
                      id: 'wamid_4',
                      timestamp: '1711000003',
                      type: 'text',
                      text: { body: 'fourth' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      };

      const batch = parseInboundBatch(webhook);
      expect(batch).toHaveLength(4);
      expect(batch.map((m) => m.senderId)).toEqual([
        '919876543210',
        '919876543211',
        '919876543212',
        '919876543213',
      ]);
      expect(batch[0]?.text).toBe('first');
      expect(batch[1]).toMatchObject({
        kind: 'action',
        actionPayload: 'blood:O_NEG',
        text: 'O-',
      });
      expect(batch[2]?.text).toBe('third');
      expect(batch[3]?.text).toBe('fourth');
    });

    it('ignores statuses-only delivery receipt webhooks', () => {
      const receiptWebhook = {
        object: 'whatsapp_business_account',
        entry: [
          {
            id: 'biz_1',
            changes: [
              {
                field: 'messages',
                value: {
                  messaging_product: 'whatsapp',
                  statuses: [
                    {
                      id: 'wamid_sent_1',
                      status: 'delivered',
                      timestamp: '1711000010',
                      recipient_id: '919876543210',
                    },
                  ],
                },
              },
            ],
          },
        ],
      };

      expect(parseInboundBatch(receiptWebhook)).toEqual([]);
      const single = adapter.parseInbound(receiptWebhook);
      expect(single.senderId).toBe('');
      expect(single.kind).toBe('text');
    });

    it('parses contacts message and checks self-verification by normalized digits', () => {
      const selfContactWebhook = {
        from: '919876543210',
        id: 'wamid_c1',
        timestamp: 1711000000,
        type: 'contacts',
        contacts: [{ phones: [{ phone: '+91 98765-43210' }] }],
      };

      const selfParsed = parseInboundBatch(selfContactWebhook);
      expect(selfParsed).toHaveLength(1);
      expect(selfParsed[0]).toMatchObject({
        platform: 'WHATSAPP',
        senderId: '919876543210',
        kind: 'contact',
        contactPhone: '+91 98765-43210',
        contactSelfVerified: true,
      });

      const otherContactWebhook = {
        from: '919876543210',
        id: 'wamid_c2',
        timestamp: 1711000000,
        type: 'contacts',
        contacts: [{ phones: [{ phone: '+91 99999 00000' }] }],
      };

      const otherParsed = parseInboundBatch(otherContactWebhook);
      expect(otherParsed[0]).toMatchObject({
        kind: 'contact',
        contactPhone: '+91 99999 00000',
        contactSelfVerified: false,
      });
    });
  });

  describe('parseInbound', () => {
    it('parses incoming text message from Meta webhook format', () => {
      const webhook = {
        object: 'whatsapp_business_account',
        entry: [
          {
            id: 'biz_1',
            changes: [
              {
                value: {
                  messages: [
                    {
                      from: '+919876543210',
                      id: 'wamid_1',
                      timestamp: 1711000000,
                      type: 'text',
                      text: { body: 'O+' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      };

      const parsed = adapter.parseInbound(webhook);
      expect(parsed.platform).toBe('WHATSAPP');
      expect(parsed.senderId).toBe('+919876543210');
      expect(parsed.kind).toBe('text');
      expect(parsed.text).toBe('O+');
      expect(parsed.timestamp.getTime()).toBe(1711000000 * 1000);
    });

    it('parses incoming interactive button reply', () => {
      const webhook = {
        from: '+919876543210',
        id: 'wamid_2',
        timestamp: 1711000000,
        type: 'interactive',
        interactive: {
          type: 'button_reply',
          button_reply: {
            id: 'accept:alert_99',
            title: 'Accept',
          },
        },
      };

      const parsed = adapter.parseInbound(webhook);
      expect(parsed.platform).toBe('WHATSAPP');
      expect(parsed.senderId).toBe('+919876543210');
      expect(parsed.kind).toBe('action');
      expect(parsed.actionPayload).toBe('accept:alert_99');
    });

    it('parses incoming shared GPS location', () => {
      const webhook = {
        from: '+919876543210',
        id: 'wamid_3',
        timestamp: 1711000000,
        type: 'location',
        location: {
          latitude: 13.0827,
          longitude: 80.2707,
          name: 'Chennai',
        },
      };

      const parsed = adapter.parseInbound(webhook);
      expect(parsed.platform).toBe('WHATSAPP');
      expect(parsed.kind).toBe('location');
      expect(parsed.location).toEqual({
        lat: 13.0827,
        lng: 80.2707,
        name: 'Chennai',
      });
    });
  });

  describe('render', () => {
    it('renders an emergency alert with interactive quick-reply buttons and all fields', () => {
      const alertMsg: OutboundMessage = {
        title: 'Emergency Blood Need',
        body: 'Urgent replacement needed for ICU patient.',
        alert: {
          hospitalName: 'Apollo Hospital',
          bloodType: 'O_NEG',
          urgency: 'critical',
          distanceKm: 3.42,
          tier: 'EXACT',
        },
        actions: [
          { kind: 'accept', label: 'Accept', payload: 'accept:123' },
          { kind: 'decline', label: 'Decline', payload: 'decline:123' },
        ],
      };

      const rendered = adapter.render(alertMsg);
      expect(rendered.platform).toBe('WHATSAPP');

      const payload = rendered.payload as {
        type: string;
        interactive?: {
          type: string;
          action: { buttons: { reply: { id: string; title: string } }[] };
          body: { text: string };
        };
      };

      expect(payload.type).toBe('interactive');
      expect(payload.interactive?.type).toBe('button');
      expect(payload.interactive?.action.buttons).toHaveLength(2);
      expect(payload.interactive?.action.buttons[0]?.reply.id).toBe('accept:123');

      const bodyText = payload.interactive?.body.text ?? '';
      expect(bodyText).toContain('Apollo Hospital');
      expect(bodyText).toContain('O-');
      expect(bodyText).toContain('CRITICAL');
      expect(bodyText).toContain('3.4 km');
      expect(bodyText).toContain('Exact match');
    });

    it('renders 4-action alert as interactive list menu preserving all AlertFields', () => {
      const listAlertMsg: OutboundMessage = {
        title: 'Emergency Blood Alert - Very Long Header Title Exceeding Sixty Characters Limit',
        body: 'Please respond below.',
        alert: {
          hospitalName: 'GH Chennai',
          bloodType: 'AB_POS',
          urgency: 'urgent',
          distanceKm: 5.16,
          tier: 'COMPATIBLE',
        },
        actions: [
          { kind: 'accept', label: 'Accept and head over right now', payload: 'accept:42' },
          { kind: 'decline', label: 'Decline', payload: 'decline:42' },
          { kind: 'report', label: 'Report suspicious', payload: 'report:42' },
          { kind: 'generic', label: 'Snooze 24h', payload: 'snooze:42' },
        ],
      };

      const rendered = adapter.render(listAlertMsg);
      const payload = rendered.payload as {
        type: string;
        interactive?: {
          type: string;
          header?: { type: string; text: string };
          body: { text: string };
          action: {
            button: string;
            sections: { title: string; rows: { id: string; title: string }[] }[];
          };
        };
      };

      expect(payload.type).toBe('interactive');
      expect(payload.interactive?.type).toBe('list');
      expect(payload.interactive?.header?.text.length).toBeLessThanOrEqual(60);
      expect(payload.interactive?.action.button).toBe('Choose option');
      expect(payload.interactive?.action.sections[0]?.title).toBe('Options');
      const rows = payload.interactive?.action.sections[0]?.rows ?? [];
      expect(rows).toHaveLength(4);
      expect(rows[0]?.id).toBe('accept:42');
      expect(rows[0]?.title.length).toBeLessThanOrEqual(24);
      expect(rows[3]?.id).toBe('snooze:42');

      const bodyText = payload.interactive?.body.text ?? '';
      expect(bodyText).toContain('GH Chennai');
      expect(bodyText).toContain('AB+');
      expect(bodyText).toContain('URGENT');
      expect(bodyText).toContain('5.2 km');
      expect(bodyText).toContain('Compatible match');
    });

    it('falls back to numbered text list when actions exceed 10 items', () => {
      const multiActionMsg: OutboundMessage = {
        body: 'Please choose an option:',
        actions: Array.from({ length: 11 }, (_, idx) => ({
          kind: 'generic' as const,
          label: `Option ${idx + 1}`,
          payload: String(idx + 1),
        })),
      };

      const rendered = adapter.render(multiActionMsg);
      const payload = rendered.payload as { type: string; text?: { body: string } };

      expect(payload.type).toBe('text');
      expect(payload.text?.body).toContain('[1] Option 1');
      expect(payload.text?.body).toContain('[11] Option 11');
    });

    it('renders location_request_message when actions are empty and inputRequest is location', () => {
      const locMsg: OutboundMessage = {
        body: 'Please share your current GPS location.',
        inputRequest: 'location',
      };

      const rendered = adapter.render(locMsg);
      const payload = rendered.payload as {
        type: string;
        interactive?: {
          type: string;
          body: { text: string };
          action: { name: string };
        };
      };

      expect(payload.type).toBe('interactive');
      expect(payload.interactive?.type).toBe('location_request_message');
      expect(payload.interactive?.body.text).toBe('Please share your current GPS location.');
      expect(payload.interactive?.action.name).toBe('send_location');
    });

    it('renders image payload with truncated caption preserving AlertFields', () => {
      const imageMsg: OutboundMessage = {
        title: 'Requisition Slip',
        body: 'A'.repeat(1200),
        photoFileId: 'media_img_999',
        alert: {
          hospitalName: 'Stanley Hospital',
          bloodType: 'B_NEG',
          urgency: 'routine',
          distanceKm: 2.0,
          tier: 'EXACT',
        },
      };

      const rendered = adapter.render(imageMsg);
      const payload = rendered.payload as {
        type: string;
        image?: { id: string; caption?: string };
      };

      expect(payload.type).toBe('image');
      expect(payload.image?.id).toBe('media_img_999');
      expect((payload.image?.caption ?? '').length).toBeLessThanOrEqual(1024);
      expect(payload.image?.caption).toContain('Requisition Slip');

      // Short image caption keeps all AlertFields intact
      const shortRendered = adapter.render({
        ...imageMsg,
        body: 'Verify slip.',
      });
      const shortPayload = shortRendered.payload as { image?: { caption?: string } };
      expect(shortPayload.image?.caption).toContain('Stanley Hospital');
      expect(shortPayload.image?.caption).toContain('B-');
      expect(shortPayload.image?.caption).toContain('ROUTINE');
      expect(shortPayload.image?.caption).toContain('2 km');
      expect(shortPayload.image?.caption).toContain('Exact match');
    });

    it('surfaces url actions cleanly inside body text while keeping reply buttons', () => {
      const coordMsg: OutboundMessage = {
        title: 'Approval Needed',
        body: 'Review request #123.',
        actions: [
          {
            kind: 'generic',
            label: 'Call / WhatsApp +919876543210',
            payload: '',
            url: 'https://wa.me/919876543210',
          },
          { kind: 'generic', label: 'Approve', payload: 'coord:approve:123' },
          { kind: 'generic', label: 'Reject', payload: 'coord:reject:123' },
        ],
      };

      const rendered = adapter.render(coordMsg);
      const payload = rendered.payload as {
        type: string;
        interactive?: {
          type: string;
          body: { text: string };
          action: { buttons: { reply: { id: string; title: string } }[] };
        };
      };

      expect(payload.type).toBe('interactive');
      expect(payload.interactive?.type).toBe('button');
      expect(payload.interactive?.action.buttons).toHaveLength(2);
      expect(payload.interactive?.body.text).toContain('https://wa.me/919876543210');
    });

    it('truncates interactive body to <=1024 and plain text body to <=4096', () => {
      const longInteractive = adapter.render({
        body: 'X'.repeat(1500),
        actions: [{ kind: 'accept', label: 'OK', payload: 'ok' }],
      }).payload as { interactive: { body: { text: string } } };
      expect(longInteractive.interactive.body.text.length).toBeLessThanOrEqual(1024);

      const longText = adapter.render({
        body: 'Y'.repeat(5000),
      }).payload as { text: { body: string } };
      expect(longText.text.body.length).toBeLessThanOrEqual(4096);
    });
  });

  describe('send', () => {
    it('dispatches to recipient using injected transport', async () => {
      let dispatchedPayload: Record<string, unknown> | null = null;
      let targetEndpoint = '';

      const testAdapter = new WhatsAppAdapter({
        phoneNumberId: 'phone_123',
        sendFn: async (endpoint, payload) => {
          targetEndpoint = endpoint;
          dispatchedPayload = payload;
          return { ok: true };
        },
      });

      const rendered = testAdapter.render({ body: 'Hello from KuruthiThozhan' });
      const result = await testAdapter.send('+919876543210', rendered);

      expect(result.ok).toBe(true);
      expect(targetEndpoint).toContain('phone_123/messages');
      expect(dispatchedPayload).toMatchObject({
        to: '+919876543210',
      });
    });

    it('parses HTTP 429 Retry-After header into retryAfterSec without permanent flag', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          new Response('Too many requests Bearer secret_tok_999', {
            status: 429,
            headers: { 'Retry-After': '42' },
          }),
        ),
      );

      const liveAdapter = new WhatsAppAdapter({
        phoneNumberId: 'phone_123',
        apiToken: 'secret_tok_999',
      });

      const res = await liveAdapter.send('+919876543210', liveAdapter.render({ body: 'Ping' }));
      expect(res.ok).toBe(false);
      expect(res.retryAfterSec).toBe(42);
      expect(res.permanent).toBeUndefined();
      expect(res.error).not.toContain('secret_tok_999');
      expect(res.error).toContain('[REDACTED]');
    });

    it('marks HTTP 400 and 403 responses as permanent: true', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response('Bad Request', { status: 400 }))
        .mockResolvedValueOnce(new Response('Forbidden', { status: 403 }));
      vi.stubGlobal('fetch', fetchMock);

      const liveAdapter = new WhatsAppAdapter({
        phoneNumberId: 'phone_123',
        apiToken: 'secret_tok_abc',
      });
      const payload = liveAdapter.render({ body: 'Test' });

      const r400 = await liveAdapter.send('+919876543210', payload);
      expect(r400.ok).toBe(false);
      expect(r400.permanent).toBe(true);

      const r403 = await liveAdapter.send('+919876543210', payload);
      expect(r403.ok).toBe(false);
      expect(r403.permanent).toBe(true);
    });
  });
});
