import { describe, expect, it } from 'vitest';
import type { DonorId } from '../domain/entities.js';
import type { Platform } from '../domain/types.js';
import type {
  DeliveryResult,
  InboundMessage,
  OutboundMessage,
  PlatformAdapter,
  PlatformPayload,
} from '../ports/messaging.js';
import type { OutboxMessage, OutboxRepository } from '../ports/storage.js';
import {
  DEFAULT_BATCH_SIZE,
  DEFAULT_MAX_OUTBOX_ATTEMPTS,
  DEFAULT_POLL_INTERVAL_MS,
  OutboxWorker,
  computeBackoffMs,
} from './outboxWorker.js';

class InMemoryOutboxRepository implements OutboxRepository {
  public readonly rows = new Map<string, OutboxMessage>();

  public enqueue(msg: {
    readonly id: string;
    readonly platform: Platform;
    readonly recipient: string;
    readonly donorId?: DonorId;
    readonly message: OutboundMessage;
    readonly nextAttemptAt: Date;
    readonly createdAt: Date;
  }): void {
    this.rows.set(msg.id, {
      id: msg.id,
      platform: msg.platform,
      recipient: msg.recipient,
      ...(msg.donorId !== undefined ? { donorId: msg.donorId } : {}),
      message: msg.message,
      status: 'PENDING',
      attempts: 0,
      nextAttemptAt: msg.nextAttemptAt,
      createdAt: msg.createdAt,
    });
  }

  public listDue(now: Date, limit = DEFAULT_BATCH_SIZE): OutboxMessage[] {
    return [...this.rows.values()]
      .filter(
        (m) =>
          m.status === 'PENDING' && m.nextAttemptAt.getTime() <= now.getTime(),
      )
      .sort((a, b) => a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime())
      .slice(0, limit);
  }

  public markSent(id: string): void {
    const cur = this.rows.get(id);
    if (cur === undefined) return;
    this.rows.set(id, { ...cur, status: 'SENT' });
  }

  public markRetry(
    id: string,
    attempts: number,
    nextAttemptAt: Date,
    error: string,
  ): void {
    const cur = this.rows.get(id);
    if (cur === undefined) return;
    this.rows.set(id, {
      ...cur,
      status: 'PENDING',
      attempts,
      nextAttemptAt,
      lastError: error,
    });
  }

  public markFailed(id: string, attempts: number, error: string): void {
    const cur = this.rows.get(id);
    if (cur === undefined) return;
    this.rows.set(id, {
      ...cur,
      status: 'FAILED',
      attempts,
      lastError: error,
    });
  }

  public countPending(): number {
    return [...this.rows.values()].filter((m) => m.status === 'PENDING').length;
  }

  public purgeCompletedOlderThan(cutoff: Date): number {
    let removed = 0;
    for (const [id, row] of this.rows.entries()) {
      if (
        row.status !== 'PENDING' &&
        row.createdAt.getTime() < cutoff.getTime()
      ) {
        this.rows.delete(id);
        removed += 1;
      }
    }
    return removed;
  }
}

class FakeAdapter implements PlatformAdapter {
  public readonly platform: Platform;
  public calls: Array<{ recipient: string; message: OutboundMessage }> = [];
  private readonly handler: (
    recipient: string,
    payload: PlatformPayload,
  ) => Promise<DeliveryResult>;

  public constructor(
    platform: Platform,
    handler: (
      recipient: string,
      payload: PlatformPayload,
    ) => Promise<DeliveryResult>,
  ) {
    this.platform = platform;
    this.handler = handler;
  }

  public parseInbound(_raw: unknown): InboundMessage {
    throw new Error('Not used in OutboxWorker tests');
  }

  public render(msg: OutboundMessage): PlatformPayload {
    return { platform: this.platform, payload: { text: msg.body }, source: msg };
  }

  public async send(
    recipient: string,
    payload: PlatformPayload,
  ): Promise<DeliveryResult> {
    this.calls.push({ recipient, message: payload.source });
    return this.handler(recipient, payload);
  }

  public supportsQuickReplies(): boolean {
    return true;
  }
}

const BASE_NOW = new Date('2026-01-01T12:00:00.000Z');

describe('computeBackoffMs', () => {
  it('computes exponential 5s * 3^(attempts-1) clamped to 5 minutes', () => {
    expect(DEFAULT_MAX_OUTBOX_ATTEMPTS).toBe(5);
    expect(DEFAULT_BATCH_SIZE).toBe(20);
    expect(DEFAULT_POLL_INTERVAL_MS).toBe(1000);

    expect(computeBackoffMs(1)).toBe(5_000);
    expect(computeBackoffMs(2)).toBe(15_000);
    expect(computeBackoffMs(3)).toBe(45_000);
    expect(computeBackoffMs(4)).toBe(135_000);
    expect(computeBackoffMs(5)).toBe(300_000);
    expect(computeBackoffMs(10)).toBe(300_000);
  });
});

describe('OutboxWorker', () => {
  it('marks sent on successful delivery', async () => {
    const outbox = new InMemoryOutboxRepository();
    outbox.enqueue({
      id: 'm1',
      platform: 'TELEGRAM',
      recipient: '1001',
      message: { body: 'Blood needed' },
      nextAttemptAt: BASE_NOW,
      createdAt: BASE_NOW,
    });

    const adapter = new FakeAdapter('TELEGRAM', async () => ({
      ok: true,
      platform: 'TELEGRAM',
      recipient: '1001',
    }));

    const worker = new OutboxWorker({
      outbox,
      adapters: new Map([['TELEGRAM', adapter]]),
    });

    const result = await worker.drainOnce(BASE_NOW);
    expect(result).toEqual({ sent: 1, retried: 0, failed: 0 });
    expect(adapter.calls).toHaveLength(1);
    expect(outbox.rows.get('m1')?.status).toBe('SENT');
  });

  it('marks failed immediately on permanent 400/403 error on attempt 1', async () => {
    const outbox = new InMemoryOutboxRepository();
    outbox.enqueue({
      id: 'm-403',
      platform: 'TELEGRAM',
      recipient: '1002',
      message: { body: 'Blocked user' },
      nextAttemptAt: BASE_NOW,
      createdAt: BASE_NOW,
    });

    const adapter = new FakeAdapter('TELEGRAM', async () => ({
      ok: false,
      platform: 'TELEGRAM',
      recipient: '1002',
      permanent: true,
      error: 'Telegram sendMessage failed: 403 Forbidden: bot was blocked',
    }));

    const worker = new OutboxWorker({
      outbox,
      adapters: new Map([['TELEGRAM', adapter]]),
    });

    const result = await worker.drainOnce(BASE_NOW);
    expect(result).toEqual({ sent: 0, retried: 0, failed: 1 });
    const row = outbox.rows.get('m-403');
    expect(row?.status).toBe('FAILED');
    expect(row?.attempts).toBe(1);
    expect(row?.lastError).toContain('403 Forbidden');
  });

  it('marks failed without crashing when adapter is missing', async () => {
    const outbox = new InMemoryOutboxRepository();
    outbox.enqueue({
      id: 'm-missing',
      platform: 'WHATSAPP',
      recipient: '+919876543210',
      message: { body: 'Missing adapter' },
      nextAttemptAt: BASE_NOW,
      createdAt: BASE_NOW,
    });

    const worker = new OutboxWorker({
      outbox,
      adapters: new Map(),
    });

    const result = await worker.drainOnce(BASE_NOW);
    expect(result).toEqual({ sent: 0, retried: 0, failed: 1 });
    const row = outbox.rows.get('m-missing');
    expect(row?.status).toBe('FAILED');
    expect(row?.attempts).toBe(1);
    expect(row?.lastError).toContain('WHATSAPP');
  });

  it('schedules exact delay for HTTP 429 retryAfterSec', async () => {
    const outbox = new InMemoryOutboxRepository();
    outbox.enqueue({
      id: 'm-429',
      platform: 'TELEGRAM',
      recipient: '1003',
      message: { body: 'Rate limited' },
      nextAttemptAt: BASE_NOW,
      createdAt: BASE_NOW,
    });

    const adapter = new FakeAdapter('TELEGRAM', async () => ({
      ok: false,
      platform: 'TELEGRAM',
      recipient: '1003',
      retryAfterSec: 42,
      error: '429 Too Many Requests',
    }));

    const worker = new OutboxWorker({
      outbox,
      adapters: new Map([['TELEGRAM', adapter]]),
    });

    const result = await worker.drainOnce(BASE_NOW);
    expect(result).toEqual({ sent: 0, retried: 1, failed: 0 });
    const row = outbox.rows.get('m-429');
    expect(row?.status).toBe('PENDING');
    expect(row?.attempts).toBe(1);
    expect(row?.nextAttemptAt.getTime()).toBe(BASE_NOW.getTime() + 42_000);
  });

  it('retries transient failures with exponential backoff and fails after maxAttempts', async () => {
    const outbox = new InMemoryOutboxRepository();
    outbox.enqueue({
      id: 'm-transient',
      platform: 'TELEGRAM',
      recipient: '1004',
      message: { body: 'Retry me' },
      nextAttemptAt: BASE_NOW,
      createdAt: BASE_NOW,
    });

    const adapter = new FakeAdapter('TELEGRAM', async () => {
      throw new Error('network timeout');
    });

    const worker = new OutboxWorker({
      outbox,
      adapters: new Map([['TELEGRAM', adapter]]),
      maxAttempts: 5,
    });

    const expectedDelays = [5_000, 15_000, 45_000, 135_000];
    let currentTime = BASE_NOW;

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const res = await worker.drainOnce(currentTime);
      expect(res).toEqual({ sent: 0, retried: 1, failed: 0 });
      const row = outbox.rows.get('m-transient')!;
      expect(row.status).toBe('PENDING');
      expect(row.attempts).toBe(attempt);
      expect(row.nextAttemptAt.getTime()).toBe(
        currentTime.getTime() + expectedDelays[attempt - 1]!,
      );
      currentTime = row.nextAttemptAt;
    }

    const finalRes = await worker.drainOnce(currentTime);
    expect(finalRes).toEqual({ sent: 0, retried: 0, failed: 1 });
    const finalRow = outbox.rows.get('m-transient')!;
    expect(finalRow.status).toBe('FAILED');
    expect(finalRow.attempts).toBe(5);
    expect(finalRow.lastError).toBe('network timeout');
  });

  it('redacts bot token substrings from stored lastError', async () => {
    const outbox = new InMemoryOutboxRepository();
    outbox.enqueue({
      id: 'm-secret',
      platform: 'TELEGRAM',
      recipient: '1005',
      message: { body: 'Secret test' },
      nextAttemptAt: BASE_NOW,
      createdAt: BASE_NOW,
    });

    const adapter = new FakeAdapter('TELEGRAM', async () => ({
      ok: false,
      platform: 'TELEGRAM',
      recipient: '1005',
      permanent: true,
      error:
        'POST https://api.telegram.org/bot12345:SECRET/sendMessage failed with 400',
    }));

    const worker = new OutboxWorker({
      outbox,
      adapters: new Map([['TELEGRAM', adapter]]),
    });

    await worker.drainOnce(BASE_NOW);
    const row = outbox.rows.get('m-secret');
    expect(row?.lastError).not.toContain('12345:SECRET');
    expect(row?.lastError).toContain('/bot[REDACTED]/sendMessage');
  });

  it('prevents overlapping drainOnce() calls from double-sending', async () => {
    const outbox = new InMemoryOutboxRepository();
    outbox.enqueue({
      id: 'm-overlap',
      platform: 'TELEGRAM',
      recipient: '1006',
      message: { body: 'Send once' },
      nextAttemptAt: BASE_NOW,
      createdAt: BASE_NOW,
    });

    let releaseSend!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    let enteredSend!: () => void;
    const started = new Promise<void>((resolve) => {
      enteredSend = resolve;
    });

    const adapter = new FakeAdapter('TELEGRAM', async () => {
      enteredSend();
      await gate;
      return { ok: true, platform: 'TELEGRAM', recipient: '1006' };
    });

    const worker = new OutboxWorker({
      outbox,
      adapters: new Map([['TELEGRAM', adapter]]),
    });

    const firstDrain = worker.drainOnce(BASE_NOW);
    await started;

    const secondDrain = await worker.drainOnce(BASE_NOW);
    expect(secondDrain).toEqual({ sent: 0, retried: 0, failed: 0 });

    releaseSend();
    const firstResult = await firstDrain;
    expect(firstResult).toEqual({ sent: 1, retried: 0, failed: 0 });
    expect(adapter.calls).toHaveLength(1);
  });

  it('awaits in-flight drain inside stop() before resolving', async () => {
    const outbox = new InMemoryOutboxRepository();
    outbox.enqueue({
      id: 'm-stop',
      platform: 'TELEGRAM',
      recipient: '1007',
      message: { body: 'Finish before stop' },
      nextAttemptAt: BASE_NOW,
      createdAt: BASE_NOW,
    });

    let releaseSend!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    let enteredSend!: () => void;
    const started = new Promise<void>((resolve) => {
      enteredSend = resolve;
    });

    const adapter = new FakeAdapter('TELEGRAM', async () => {
      enteredSend();
      await gate;
      return { ok: true, platform: 'TELEGRAM', recipient: '1007' };
    });

    const worker = new OutboxWorker({
      outbox,
      adapters: new Map([['TELEGRAM', adapter]]),
      pollIntervalMs: 10,
    });

    worker.start();
    await started;

    let stopResolved = false;
    const stopPromise = worker.stop().then(() => {
      stopResolved = true;
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(stopResolved).toBe(false);

    releaseSend();
    await stopPromise;
    expect(stopResolved).toBe(true);
    expect(outbox.rows.get('m-stop')?.status).toBe('SENT');
  });
});
