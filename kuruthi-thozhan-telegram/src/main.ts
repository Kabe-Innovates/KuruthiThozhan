/**
 * Composition root and runtime daemon for KuruthiThozhan Telegram Bot.
 *
 * Wires the platform-agnostic {@link ConversationOrchestrator} to:
 *  - SQLite persistence ({@link openSqliteStorage})
 *  - Seed data loader (`seed.json` + env coordinator IDs)
 *  - AES-256-GCM location key provider ({@link InMemoryKeyProvider})
 *  - {@link TelegramAdapter} (long-polling transport)
 *  - Periodic maintenance tick (expiry, tiered/radius expansion, cooldowns, 90d purge)
 */

import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { httpsFetch } from './adapters/http.js';
import type { PlatformAdapter } from './ports/messaging.js';
import type { OutboxRepository } from './ports/storage.js';
import { TelegramAdapter } from './adapters/telegram.js';
import type { Location } from './domain/entities.js';
import type { Platform } from './domain/types.js';
import { ConversationOrchestrator } from './orchestrator/orchestrator.js';
import { OutboxWorker } from './services/outboxWorker.js';
import { InMemoryKeyProvider } from './services/privacy.js';
import type { BotStateRepository } from './storage/repositories.js';
import { loadCoordinatorsFromEnv, loadSeedFile } from './storage/seed.js';
import { openSqliteStorage } from './storage/sqlite.js';

interface TelegramRawUpdate {
  update_id: number;
  message?: Record<string, unknown>;
  callback_query?: { id?: string } & Record<string, unknown>;
}

interface GetUpdatesResponse {
  ok: boolean;
  result?: TelegramRawUpdate[];
  description?: string;
}

class TelegramHttpError extends Error {
  public readonly status: number;

  public constructor(status: number, message: string) {
    super(message);
    this.name = 'TelegramHttpError';
    this.status = status;
  }
}

const MAINTENANCE_INTERVAL_MS = 30_000;
const OUTBOX_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const INITIAL_BACKOFF_MS = 3_000;
const MAX_BACKOFF_MS = 30_000;
const KEY_REF = 'env-primary-v1';
const LAST_UPDATE_ID_KEY = 'telegram:last_update_id';
const PLACEHOLDER_SALT = 'change_me_to_a_random_secret_salt';

/** Redact bot tokens of the form `/bot<token>` from log/error messages. */
function redactBotToken(message: string): string {
  return message.replace(/\/bot[^/\s]+/g, '/bot[REDACTED]');
}

/** Validate and return the 32-byte AES-256 key, failing closed on missing/invalid input. */
function validateLocationEncKey(rawHex: string | undefined): Buffer {
  const trimmed = rawHex?.trim() ?? '';
  if (!/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    throw new Error(
      'LOCATION_ENC_KEY is required and must be exactly 64 hex characters (32 bytes).',
    );
  }
  return Buffer.from(trimmed, 'hex');
}

/** Validate PHONE_HASH_SALT, failing closed if missing, short, or placeholder. */
function validatePhoneHashSalt(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? '';
  if (trimmed.length < 16 || trimmed === PLACEHOLDER_SALT) {
    throw new Error(
      'PHONE_HASH_SALT is required, must be at least 16 characters, and must not use the default placeholder.',
    );
  }
  return trimmed;
}

/** Load a validated 32-byte AES-256 key into an InMemoryKeyProvider. */
function buildKeyProvider(rawHex: string | undefined): InMemoryKeyProvider {
  const provider = new InMemoryKeyProvider();
  provider.register(KEY_REF, validateLocationEncKey(rawHex));
  return provider;
}

/** Interruptible sleep driven by an AbortSignal. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolveSleep) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolveSleep();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolveSleep();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Build a lightweight area/chapter name resolver from seeded chapters & hospitals. */
function makeSeedLocationResolver(
  hospitals: readonly { name: string; location?: Location }[],
  chapters: readonly { id: string; name: string; location?: Location }[],
): (raw: string) => Location | null {
  return (raw: string) => {
    const needle = raw.trim().toLowerCase();
    if (needle.length === 0) return null;

    for (const c of chapters) {
      if (
        c.location !== undefined &&
        (c.id.toLowerCase() === needle || c.name.toLowerCase().includes(needle))
      ) {
        return c.location;
      }
    }
    for (const h of hospitals) {
      if (
        h.location !== undefined &&
        h.name.toLowerCase().includes(needle)
      ) {
        return h.location;
      }
    }
    return null;
  };
}

export class BotRuntime {
  private readonly token: string;
  private readonly adapter: TelegramAdapter;
  private readonly orchestrator: ConversationOrchestrator;
  private readonly outbox: OutboxRepository;
  private readonly outboxWorker: OutboxWorker;
  private readonly botState: BotStateRepository;
  private readonly closeStorage: () => void;
  private isRunning = false;
  private lastUpdateId = 0;
  private maintenanceTimer: NodeJS.Timeout | undefined;
  private tickPromise: Promise<void> | undefined;
  private pollAbortController: AbortController | undefined;
  private shutdownAbortController = new AbortController();

  public constructor(options: {
    token: string;
    dbPath: string;
    seedPath: string;
    phoneHashSalt: string;
    locationEncKeyHex?: string;
    env?: Readonly<Record<string, string | undefined>>;
  }) {
    this.token = options.token.trim();
    const phoneHashSalt = validatePhoneHashSalt(options.phoneHashSalt);
    const keyProvider = buildKeyProvider(options.locationEncKeyHex);

    if (options.dbPath !== ':memory:') {
      mkdirSync(dirname(resolve(options.dbPath)), { recursive: true });
    }
    const storage = openSqliteStorage(options.dbPath);
    this.botState = storage.botState;
    this.outbox = storage.outbox;
    this.closeStorage = () => storage.close();

    const storedOffset = this.botState.get(LAST_UPDATE_ID_KEY);
    if (storedOffset !== undefined && /^\d+$/.test(storedOffset)) {
      this.lastUpdateId = Number.parseInt(storedOffset, 10);
    }

    if (loadSeedFile(storage, options.seedPath)) {
      console.log(`[KuruthiThozhan] Loaded seed data from ${options.seedPath}`);
    }
    const envCoords = loadCoordinatorsFromEnv(storage, options.env);
    if (envCoords > 0) {
      console.log(
        `[KuruthiThozhan] Ensured ${envCoords} coordinator ID(s) from environment.`,
      );
    }

    this.adapter = new TelegramAdapter({ token: this.token });
    const adapters = new Map<Platform, PlatformAdapter>([
      ['TELEGRAM', this.adapter],
    ]);

    const hospitals = storage.hospitals.listAll();
    const chapters = storage.chapters.listAll();

    this.orchestrator = new ConversationOrchestrator({
      storage,
      adapters,
      keyProvider,
      keyRef: KEY_REF,
      phoneHashSalt,
      resolveLocation: makeSeedLocationResolver(hospitals, chapters),
      useOutbox: true,
    });

    this.outboxWorker = new OutboxWorker({
      outbox: storage.outbox,
      adapters,
      onError: (err) => {
        console.error(
          '[KuruthiThozhan] Outbox worker error:',
          redactBotToken(err instanceof Error ? err.message : String(err)),
        );
      },
    });
  }

  public async start(): Promise<void> {
    this.isRunning = true;
    this.shutdownAbortController = new AbortController();
    let backoffMs = INITIAL_BACKOFF_MS;

    console.log(
      '[KuruthiThozhan] Bot runtime started. Polling for Telegram updates...',
    );

    this.maintenanceTimer = setInterval(() => {
      if (this.tickPromise !== undefined) {
        return;
      }
      this.tickPromise = (async () => {
        await this.orchestrator.runMaintenanceTick();
        this.outbox.purgeCompletedOlderThan(
          new Date(Date.now() - OUTBOX_RETENTION_MS),
        );
      })()
        .catch((err) => {
          console.error(
            '[KuruthiThozhan] Maintenance tick error:',
            redactBotToken(err instanceof Error ? err.message : String(err)),
          );
        })
        .finally(() => {
          this.tickPromise = undefined;
        });
    }, MAINTENANCE_INTERVAL_MS);

    this.outboxWorker.start();

    while (this.isRunning) {
      try {
        await this.pollOnce();
        backoffMs = INITIAL_BACKOFF_MS;
      } catch (err) {
        if (!this.isRunning) break;
        const rawMsg =
          err instanceof Error
            ? err.message || (err as NodeJS.ErrnoException).code || err.name
            : String(err);
        const msg = redactBotToken(rawMsg);
        if (err instanceof TelegramHttpError && err.status === 401) {
          console.error(
            '[KuruthiThozhan] FATAL: Telegram API returned 401 Unauthorized — check TELEGRAM_BOT_TOKEN. Stopping.',
          );
          this.isRunning = false;
          break;
        }
        if (err instanceof TelegramHttpError && err.status === 409) {
          console.error(
            '[KuruthiThozhan] FATAL: Telegram API returned 409 Conflict — another bot instance is polling this token.',
          );
        }
        console.error(
          `[KuruthiThozhan] Polling error (retrying in ${backoffMs / 1000}s):`,
          msg,
        );
        await sleep(backoffMs, this.shutdownAbortController.signal);
        backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
      }
    }

    if (this.maintenanceTimer !== undefined) {
      clearInterval(this.maintenanceTimer);
      this.maintenanceTimer = undefined;
    }
    if (this.tickPromise !== undefined) {
      await this.tickPromise;
    }
    await this.outboxWorker.stop();
    this.closeStorage();
    console.log('[KuruthiThozhan] Bot runtime stopped gracefully.');
  }

  public stop(): void {
    this.isRunning = false;
    this.pollAbortController?.abort();
    this.shutdownAbortController.abort();
  }

  public async handleUpdate(rawUpdate: unknown): Promise<void> {
    const update = rawUpdate as TelegramRawUpdate;
    const cbId = update?.callback_query?.id;
    try {
      const inbound = this.adapter.parseInbound(rawUpdate);
      await this.orchestrator.handle(inbound);
    } finally {
      // Always dismiss Telegram loading spinner on inline button taps.
      if (typeof cbId === 'string' && cbId.length > 0 && this.token.length > 0) {
        try {
          await httpsFetch(
            `https://api.telegram.org/bot${this.token}/answerCallbackQuery`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ callback_query_id: cbId }),
              timeoutMs: 5000,
            },
          );
        } catch {
          // Non-critical UI acknowledgement; ignore transient failures.
        }
      }
    }
  }

  private async pollOnce(): Promise<void> {
    const controller = new AbortController();
    this.pollAbortController = controller;
    try {
      const url = `https://api.telegram.org/bot${this.token}/getUpdates?offset=${this.lastUpdateId + 1}&timeout=20`;
      const res = await httpsFetch(url, {
        timeoutMs: 35000,
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new TelegramHttpError(
          res.status,
          `Telegram getUpdates failed with status ${res.status}`,
        );
      }

      const data = (await res.json()) as GetUpdatesResponse;
      if (!data.ok || !Array.isArray(data.result)) {
        return;
      }

      for (const update of data.result) {
        try {
          await this.handleUpdate(update);
        } catch (err) {
          const msg = redactBotToken(
            err instanceof Error ? err.message || err.name : String(err),
          );
          console.error(
            `[KuruthiThozhan] Error handling update ${update.update_id}:`,
            msg,
          );
        } finally {
          if (update.update_id > this.lastUpdateId) {
            this.lastUpdateId = update.update_id;
            this.botState.set(LAST_UPDATE_ID_KEY, String(this.lastUpdateId));
          }
        }
      }
    } finally {
      if (this.pollAbortController === controller) {
        this.pollAbortController = undefined;
      }
    }
  }
}

function loadEnvIfPresent(): void {
  try {
    const proc = process as unknown as { loadEnvFile?: (path?: string) => void };
    if (typeof proc.loadEnvFile === 'function') {
      const candidates = [
        resolve(process.cwd(), '.env'),
        resolve(process.cwd(), 'kuruthi-thozhan-telegram/.env'),
      ];
      for (const p of candidates) {
        if (existsSync(p)) {
          proc.loadEnvFile(p);
          break;
        }
      }
    }
  } catch {
    // Ignore if already loaded or file missing
  }
}

function resolveSeedPath(): string {
  const fromEnv = process.env['SEED_FILE'];
  if (fromEnv !== undefined && fromEnv.trim().length > 0) {
    return resolve(fromEnv.trim());
  }
  const candidates = [
    resolve(process.cwd(), 'seed.json'),
    resolve(process.cwd(), 'kuruthi-thozhan-telegram/seed.json'),
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return candidates[0]!;
}

async function main(): Promise<void> {
  loadEnvIfPresent();

  const token = process.env['TELEGRAM_BOT_TOKEN'];
  if (!token || token.trim().length === 0) {
    console.log(
      'TELEGRAM_BOT_TOKEN is not set. Copy .env.example to .env and configure your BotFather token.',
    );
    process.exit(0);
  }

  const phoneHashSalt = validatePhoneHashSalt(process.env['PHONE_HASH_SALT']);
  const locationEncKeyHex = process.env['LOCATION_ENC_KEY']?.trim();
  validateLocationEncKey(locationEncKeyHex);

  const dbPath =
    process.env['DB_PATH']?.trim() ||
    resolve(process.cwd(), 'data/kuruthi-thozhan.db');
  const seedPath = resolveSeedPath();

  const bot = new BotRuntime({
    token,
    dbPath,
    seedPath,
    phoneHashSalt,
    ...(locationEncKeyHex !== undefined ? { locationEncKeyHex } : {}),
    env: process.env,
  });

  process.on('SIGINT', () => {
    console.log('\n[KuruthiThozhan] Received SIGINT. Shutting down...');
    bot.stop();
  });
  process.on('SIGTERM', () => {
    console.log('\n[KuruthiThozhan] Received SIGTERM. Shutting down...');
    bot.stop();
  });

  await bot.start();
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  main().catch((err) => {
    console.error(
      '[KuruthiThozhan] Fatal error in main daemon:',
      redactBotToken(err instanceof Error ? err.message : String(err)),
    );
    process.exit(1);
  });
}
