import { describe, expect, it } from 'vitest';
import { WhatsAppAdapter } from './whatsapp.js';
import type { OutboundMessage } from './port.js';

describe('WhatsAppAdapter', () => {
  const adapter = new WhatsAppAdapter({
    phoneNumberId: 'test_phone_id',
    apiToken: 'test_token',
    sendFn: async () => ({ ok: true }),
  });

  describe('supportsQuickReplies', () => {
    it('returns true', () => {
      expect(adapter.supportsQuickReplies()).toBe(true);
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
          action: { buttons: { reply: { id: string; title: string } }[] };
          body: { text: string };
        };
      };

      expect(payload.type).toBe('interactive');
      expect(payload.interactive?.action.buttons).toHaveLength(2);
      expect(payload.interactive?.action.buttons[0]?.reply.id).toBe('accept:123');

      const bodyText = payload.interactive?.body.text ?? '';
      expect(bodyText).toContain('Apollo Hospital');
      expect(bodyText).toContain('O-');
      expect(bodyText).toContain('CRITICAL');
      expect(bodyText).toContain('3.4 km');
      expect(bodyText).toContain('Exact match');
    });

    it('falls back to text list when actions exceed 3 buttons', () => {
      const multiActionMsg: OutboundMessage = {
        body: 'Please choose an option:',
        actions: [
          { kind: 'generic', label: 'Option 1', payload: '1' },
          { kind: 'generic', label: 'Option 2', payload: '2' },
          { kind: 'generic', label: 'Option 3', payload: '3' },
          { kind: 'generic', label: 'Option 4', payload: '4' },
        ],
      };

      const rendered = adapter.render(multiActionMsg);
      const payload = rendered.payload as { type: string; text?: { body: string } };

      expect(payload.type).toBe('text');
      expect(payload.text?.body).toContain('[1] Option 1');
      expect(payload.text?.body).toContain('[4] Option 4');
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
  });
});
