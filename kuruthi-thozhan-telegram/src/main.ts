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

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { httpsFetch } from './adapters/http.js';
import type { PlatformAdapter } from './adapters/port.js';
import { TelegramAdapter } from './adapters/telegram.js';
import type { Location } from './domain/entities.js';
import type { Platform } from './domain/types.js';
import { ConversationOrchestrator } from './orchestrator/orchestrator.js';
import { InMemoryKeyProvider } from './services/privacy.js';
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

const MAINTENANCE_INTERVAL_MS = 30_000;
const KEY_REF = 'env-primary-v1';

/** Load a 32-byte AES-256 key from hex env var or generate an ephemeral key with warning. */
function buildKeyProvider(rawHex: string | undefined): InMemoryKeyProvider {
  const provider = new InMemoryKeyProvider();
  if (rawHex !== undefined && /^[0-9a-fA-F]{64}$/.test(rawHex.trim())) {
    provider.register(KEY_REF, Buffer.from(rawHex.trim(), 'hex'));
    return provider;
  }
  console.warn(
    '[KuruthiThozhan] WARNING: LOCATION_ENC_KEY is missing or not 64 hex chars. ' +
      'Using an ephemeral key — encrypted donor locations will NOT be decryptable after restart.',
  );
  provider.generate(KEY_REF);
  return provider;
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
  private readonly closeStorage: () => void;
  private isRunning = false;
  private lastUpdateId = 0;
  private maintenanceTimer: NodeJS.Timeout | undefined;

  public constructor(options: {
    token: string;
    dbPath: string;
    seedPath: string;
    phoneHashSalt: string;
    locationEncKeyHex?: string;
    env?: Readonly<Record<string, string | undefined>>;
  }) {
    this.token = options.token.trim();

    if (options.dbPath !== ':memory:') {
      mkdirSync(dirname(resolve(options.dbPath)), { recursive: true });
    }
    const storage = openSqliteStorage(options.dbPath);
    this.closeStorage = () => storage.close();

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

    const keyProvider = buildKeyProvider(options.locationEncKeyHex);
    const hospitals = storage.hospitals.listAll();
    const chapters = storage.chapters.listAll();

    this.orchestrator = new ConversationOrchestrator({
      storage,
      adapters,
      keyProvider,
      keyRef: KEY_REF,
      phoneHashSalt: options.phoneHashSalt,
      resolveLocation: makeSeedLocationResolver(hospitals, chapters),
    });
  }

  public async start(): Promise<void> {
    this.isRunning = true;
    console.log(
      '[KuruthiThozhan] Bot runtime started. Polling for Telegram updates...',
    );

    this.maintenanceTimer = setInterval(() => {
      this.orchestrator.runMaintenanceTick().catch((err) => {
        console.error(
          '[KuruthiThozhan] Maintenance tick error:',
          err instanceof Error ? err.message : String(err),
        );
      });
    }, MAINTENANCE_INTERVAL_MS);

    while (this.isRunning) {
      try {
        await this.pollOnce();
      } catch (err) {
        if (!this.isRunning) break;
        const msg =
          err instanceof Error
            ? err.message || (err as NodeJS.ErrnoException).code || err.name
            : String(err);
        console.error('[KuruthiThozhan] Polling error:', msg);
        await new Promise((r) => setTimeout(r, 3000));
      }
    }

    if (this.maintenanceTimer !== undefined) {
      clearInterval(this.maintenanceTimer);
      this.maintenanceTimer = undefined;
    }
    this.closeStorage();
    console.log('[KuruthiThozhan] Bot runtime stopped gracefully.');
  }

  public stop(): void {
    this.isRunning = false;
  }

  public async handleUpdate(rawUpdate: unknown): Promise<void> {
    const update = rawUpdate as TelegramRawUpdate;
    const inbound = this.adapter.parseInbound(rawUpdate);
    await this.orchestrator.handle(inbound);

    // Dismiss Telegram loading spinner on inline button taps.
    const cbId = update?.callback_query?.id;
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

  private async pollOnce(): Promise<void> {
    const url = `https://api.telegram.org/bot${this.token}/getUpdates?offset=${this.lastUpdateId + 1}&timeout=20`;
    const res = await httpsFetch(url, { timeoutMs: 35000 });
    if (!res.ok) {
      throw new Error(`Telegram getUpdates failed with status ${res.status}`);
    }

    const data = (await res.json()) as GetUpdatesResponse;
    if (!data.ok || !Array.isArray(data.result)) {
      return;
    }

    for (const update of data.result) {
      this.lastUpdateId = Math.max(this.lastUpdateId, update.update_id);
      await this.handleUpdate(update);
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

  const dbPath =
    process.env['DB_PATH']?.trim() ||
    resolve(process.cwd(), 'data/kuruthi-thozhan.db');
  const seedPath = resolveSeedPath();
  const phoneHashSalt =
    process.env['PHONE_HASH_SALT']?.trim() ||
    (() => {
      console.warn(
        '[KuruthiThozhan] WARNING: PHONE_HASH_SALT is not set. Using an ephemeral salt.',
      );
      return randomBytes(16).toString('hex');
    })();

  const bot = new BotRuntime({
    token,
    dbPath,
    seedPath,
    phoneHashSalt,
    ...(process.env['LOCATION_ENC_KEY'] !== undefined
      ? { locationEncKeyHex: process.env['LOCATION_ENC_KEY'] }
      : {}),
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

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('[KuruthiThozhan] Fatal error in main daemon:', err);
    process.exit(1);
  });
}
