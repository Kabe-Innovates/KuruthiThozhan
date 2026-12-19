/**
 * Durable background outbox delivery worker.
 *
 * Drains persisted outbound messages from {@link OutboxRepository} without
 * overlapping polls or blocking caller loops with retry sleeps. Retry delays
 * are persisted via `nextAttemptAt` so restarts preserve backoff state.
 */

import type { Platform } from '../domain/types.js';
import type { PlatformAdapter } from '../ports/messaging.js';
import type { OutboxRepository } from '../ports/storage.js';

export const DEFAULT_MAX_OUTBOX_ATTEMPTS = 5;
export const DEFAULT_BATCH_SIZE = 20;
export const DEFAULT_POLL_INTERVAL_MS = 1000;

const BASE_BACKOFF_MS = 5_000;
const MAX_BACKOFF_MS = 300_000;

/** Redact bot tokens of the form `/bot<token>` from persisted/logged error strings. */
function redactBotToken(message: string): string {
  return message.replace(/\/bot[^/\s]+/g, '/bot[REDACTED]');
}

/**
 * Exponential retry backoff: `5_000 * 3^(attempts - 1)` ms, clamped to 5 minutes.
 */
export function computeBackoffMs(attempts: number): number {
  const exponent = Math.max(0, attempts - 1);
  return Math.min(BASE_BACKOFF_MS * Math.pow(3, exponent), MAX_BACKOFF_MS);
}

export interface OutboxWorkerOptions {
  readonly outbox: OutboxRepository;
  readonly adapters: ReadonlyMap<Platform, PlatformAdapter>;
  readonly now?: () => Date;
  readonly batchSize?: number;
  readonly maxAttempts?: number;
  readonly pollIntervalMs?: number;
  readonly onError?: (err: unknown) => void;
}

export interface DrainResult {
  readonly sent: number;
  readonly retried: number;
  readonly failed: number;
}

export class OutboxWorker {
  private readonly outbox: OutboxRepository;
  private readonly adapters: ReadonlyMap<Platform, PlatformAdapter>;
  private readonly now: () => Date;
  private readonly batchSize: number;
  private readonly maxAttempts: number;
  private readonly pollIntervalMs: number;
  private readonly onError: ((err: unknown) => void) | undefined;

  private running = false;
  private pollTimer: NodeJS.Timeout | undefined;
  private inFlightDrain: Promise<DrainResult> | undefined;

  public constructor(options: OutboxWorkerOptions) {
    this.outbox = options.outbox;
    this.adapters = options.adapters;
    this.now = options.now ?? (() => new Date());
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_OUTBOX_ATTEMPTS;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.onError = options.onError;
  }

  /**
   * Process up to `batchSize` due outbox messages once.
   *
   * Guarded against overlapping invocations: if a drain is already running,
   * returns zero counts immediately.
   */
  public drainOnce(now?: Date): Promise<DrainResult> {
    if (this.inFlightDrain !== undefined) {
      return Promise.resolve({ sent: 0, retried: 0, failed: 0 });
    }

    const drainPromise = this.runDrain(now ?? this.now()).finally(() => {
      this.inFlightDrain = undefined;
    });
    this.inFlightDrain = drainPromise;
    return drainPromise;
  }

  /** Begin background polling via self-rescheduling `setTimeout`. */
  public start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.scheduleNext();
  }

  /** Stop polling and wait for any in-flight drain to finish. */
  public async stop(): Promise<void> {
    this.running = false;
    if (this.pollTimer !== undefined) {
      clearTimeout(this.pollTimer);
      this.pollTimer = undefined;
    }
    if (this.inFlightDrain !== undefined) {
      await this.inFlightDrain.catch(() => undefined);
    }
  }

  private scheduleNext(): void {
    if (!this.running || this.pollTimer !== undefined) {
      return;
    }
    this.pollTimer = setTimeout(() => {
      this.pollTimer = undefined;
      if (!this.running) {
        return;
      }
      this.drainOnce()
        .catch((err) => {
          this.onError?.(err);
        })
        .finally(() => {
          if (this.running) {
            this.scheduleNext();
          }
        });
    }, this.pollIntervalMs);
  }

  private async runDrain(ts: Date): Promise<DrainResult> {
    const due = this.outbox.listDue(ts, this.batchSize);
    let sent = 0;
    let retried = 0;
    let failed = 0;

    for (const item of due) {
      const attempts = item.attempts + 1;
      const adapter = this.adapters.get(item.platform);

      if (adapter === undefined) {
        this.outbox.markFailed(
          item.id,
          attempts,
          redactBotToken(`No adapter registered for platform ${item.platform}`),
        );
        failed += 1;
        continue;
      }

      let ok = false;
      let permanent = false;
      let retryAfterSec: number | undefined;
      let rawError = 'Unknown delivery error';

      try {
        const payload = adapter.render(item.message);
        const result = await adapter.send(item.recipient, payload);
        ok = result.ok;
        permanent = result.permanent === true;
        retryAfterSec = result.retryAfterSec;
        if (result.error !== undefined && result.error.length > 0) {
          rawError = result.error;
        }
      } catch (err) {
        ok = false;
        permanent = false;
        rawError = err instanceof Error ? err.message || err.name : String(err);
      }

      if (ok) {
        this.outbox.markSent(item.id);
        sent += 1;
        continue;
      }

      const sanitizedError = redactBotToken(rawError);
      if (permanent || attempts >= this.maxAttempts) {
        this.outbox.markFailed(item.id, attempts, sanitizedError);
        failed += 1;
        continue;
      }

      const delayMs =
        retryAfterSec !== undefined &&
        Number.isFinite(retryAfterSec) &&
        retryAfterSec > 0
          ? retryAfterSec * 1000
          : computeBackoffMs(attempts);
      const nextAttemptAt = new Date(ts.getTime() + delayMs);
      this.outbox.markRetry(item.id, attempts, nextAttemptAt, sanitizedError);
      retried += 1;
    }

    return { sent, retried, failed };
  }
}
