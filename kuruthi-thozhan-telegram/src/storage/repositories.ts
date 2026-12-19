/**
 * Storage repository interfaces (ports) for KuruthiThozhan.
 *
 * Isolates persistence behind clean contracts so the SQLite adapter used for
 * the Telegram MVP can be swapped for PostgreSQL during WhatsApp scale-out
 * without modifying services, orchestrator, or adapters.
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
import type { AlertState, Platform, RequestStatus } from '../domain/types.js';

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
  /** Targeted update of last_dispatched_at without clobbering concurrent status changes. */
  updateLastDispatchedAt(requestId: RequestId, at: Date): void;
  /** Null out sensitive requester/patient fields after terminal closure if desired. */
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
  runInTransaction<T>(fn: () => T): T;
  close(): void;
}
