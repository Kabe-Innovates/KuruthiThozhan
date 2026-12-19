/**
 * Hexagonal storage repository interfaces (ports) for KuruthiThozhan.
 *
 * Canonical location under `src/ports/`. Backed by SQLite in v1.x and designed
 * for clean swap to PostgreSQL during Phase 2 scale-out.
 */

import type {
  Alert,
  AlertId,
  BloodRequest,
  Chapter,
  Coordinator,
  DonorId,
  DonorProfile,
  Hospital,
  HospitalId,
  InteractionRecord,
  LegitimacyReport,
  PlatformAccount,
  RequestId,
} from '../domain/entities.js';
import type {
  AlertState,
  BloodType,
  Platform,
  RequestStatus,
} from '../domain/types.js';
import type { OutboundMessage, PlatformId } from './messaging.js';

export interface DonorRepository {
  save(donor: DonorProfile): void;
  findById(id: DonorId): DonorProfile | undefined;
  findByPhoneHash(phoneHash: string): DonorProfile | undefined;
  findByPlatformAccount(
    platform: Platform,
    platformId: string,
  ): DonorProfile | undefined;
  listAll(): DonorProfile[];
  listByChapter(chapterId: string): DonorProfile[];
  /** SQL pre-filter before decrypting locations in dispatchWave(). */
  listEligibleByBloodTypes(
    bloodTypes: readonly BloodType[],
    excludeDonorIds?: readonly DonorId[],
  ): DonorProfile[];
  linkPlatformAccount(account: PlatformAccount): void;
  listPlatformAccounts(donorId: DonorId): PlatformAccount[];
  listAllPlatformAccounts(): PlatformAccount[];
  deleteDonor(donorId: DonorId): boolean;
  /** Targeted status update to avoid full-row lost-update races after async awaits. */
  expireCooldown(donorId: DonorId): boolean;
}

export interface HospitalRepository {
  save(hospital: Hospital): void;
  findById(id: HospitalId): Hospital | undefined;
  listAll(): Hospital[];
}

export interface ChapterRepository {
  save(chapter: Chapter): void;
  findById(id: string): Chapter | undefined;
  listAll(): Chapter[];
}

export interface CoordinatorRepository {
  save(coordinator: Coordinator): void;
  find(platform: Platform, platformId: string): Coordinator | undefined;
  listActive(platform?: Platform): Coordinator[];
}

export interface RequestRepository {
  save(request: BloodRequest): void;
  findById(id: RequestId): BloodRequest | undefined;
  listAll(): BloodRequest[];
  listByStatuses(statuses: readonly RequestStatus[]): BloodRequest[];
  listByRequester(platform: Platform, platformId: string): BloodRequest[];
  listSince(since: Date): BloodRequest[];
  updateLastDispatchedAt(requestId: RequestId, at: Date): void;
  purgeSensitiveFields(requestId: RequestId): void;
}

export interface AlertRepository {
  save(alert: Alert): void;
  findById(id: AlertId): Alert | undefined;
  findByRequestAndDonor(
    requestId: RequestId,
    donorId: DonorId,
  ): Alert | undefined;
  listByRequest(requestId: RequestId): Alert[];
  listByDonor(donorId: DonorId): Alert[];
  listByState(state: AlertState): Alert[];
  /** Single indexed GROUP BY query replacing full-table scans for the 24h cap. */
  countSinceByDonors(
    donorIds: readonly DonorId[],
    since: Date,
  ): Map<DonorId, number>;
}

export interface InteractionRepository {
  save(record: InteractionRecord): void;
  listByDonor(donorId: DonorId): InteractionRecord[];
  listByRequest(requestId: RequestId): InteractionRecord[];
  listAll(): InteractionRecord[];
  deleteOlderThan(cutoff: Date): number;
  deleteByDonor(donorId: DonorId): number;
}

export interface LegitimacyReportRepository {
  save(report: LegitimacyReport): void;
  hasReport(
    hospitalId: HospitalId,
    donorId: DonorId,
    requestId?: RequestId,
  ): boolean;
  listByHospital(hospitalId: HospitalId): LegitimacyReport[];
  listAll(): LegitimacyReport[];
}

export interface BotStateRepository {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
}

export interface StoredSessionRecord {
  readonly key: string;
  readonly valueJson: string;
  readonly lastActivityMs: number;
}

export interface SessionStore {
  get(key: string): StoredSessionRecord | undefined;
  set(record: StoredSessionRecord): void;
  delete(key: string): void;
  listExpired(cutoffMs: number): StoredSessionRecord[];
  count(): number;
  evictOldest(maxEntries: number): number;
}

export interface EscalationStore {
  listLevels(requestId: RequestId): Set<string>;
  markSent(requestId: RequestId, level: string, sentAt: Date): void;
  deleteForRequest(requestId: RequestId): void;
}

export type OutboxStatus = 'PENDING' | 'SENT' | 'FAILED';

export interface OutboxMessage {
  readonly id: string;
  readonly platform: Platform;
  readonly recipient: PlatformId;
  readonly donorId?: DonorId;
  readonly message: OutboundMessage;
  readonly status: OutboxStatus;
  readonly attempts: number;
  readonly nextAttemptAt: Date;
  readonly lastError?: string;
  readonly createdAt: Date;
}

export interface OutboxRepository {
  enqueue(msg: {
    readonly id: string;
    readonly platform: Platform;
    readonly recipient: PlatformId;
    readonly donorId?: DonorId;
    readonly message: OutboundMessage;
    readonly nextAttemptAt: Date;
    readonly createdAt: Date;
  }): void;
  listDue(now: Date, limit?: number): OutboxMessage[];
  markSent(id: string): void;
  markRetry(
    id: string,
    attempts: number,
    nextAttemptAt: Date,
    error: string,
  ): void;
  markFailed(id: string, attempts: number, error: string): void;
  countPending(): number;
  purgeCompletedOlderThan(cutoff: Date): number;
}

export interface StorageRepositories {
  readonly donors: DonorRepository;
  readonly hospitals: HospitalRepository;
  readonly chapters: ChapterRepository;
  readonly coordinators: CoordinatorRepository;
  readonly requests: RequestRepository;
  readonly alerts: AlertRepository;
  readonly interactions: InteractionRepository;
  readonly reports: LegitimacyReportRepository;
  readonly botState: BotStateRepository;
  readonly sessions: SessionStore;
  readonly escalations: EscalationStore;
  readonly outbox: OutboxRepository;
  runInTransaction<T>(fn: () => T): T;
  close(): void;
}
