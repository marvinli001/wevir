import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createAccountResetCreditRepository } from './account-reset-credits.js';
import {
  createSubscriptionAccountRepository,
  type SubscriptionAccountRepository,
} from './accounts.js';
import { type ApprovalRuleRepository, createApprovalRuleRepository } from './approval-rules.js';
import { type ApprovalRepository, createApprovalRepository } from './approvals.js';
import { type ChannelRepository, createChannelRepository } from './channels.js';
import { type ContextIndexRepository, createContextIndexRepository } from './context-index.js';
import { type ContextLedgerRepository, createContextLedgerRepository } from './context-ledger.js';
import { createDeviceRepository, type DeviceRepository } from './devices.js';
import { openDatabase, type SqliteDatabase } from './driver.js';
import { createEnvironmentRepository, type EnvironmentRepository } from './environments.js';
import { createEpisodeRepository, type EpisodeRepository } from './episodes.js';
import { createEventRepository, type EventRepository } from './events.js';
import { createInboxRepository, type InboxRepository } from './inbox.js';
import { migrate } from './migrate.js';
import {
  createProfileVersionRepository,
  type ProfileVersionRepository,
} from './profile-versions.js';
import { createProjectionRepository, type ProjectionRepository } from './projections.js';
import { createProviderProfileRepository, type ProviderProfileRepository } from './providers.js';
import { createRetroRepository, type RetroRepository } from './retros.js';
import { createReviewCommentRepository, type ReviewCommentRepository } from './review-comments.js';
import { createSearchRepository, type SearchRepository } from './search.js';
import { createSendReceiptRepository, type SendReceiptRepository } from './send-receipts.js';
import {
  createSessionContextRepository,
  type SessionContextRepository,
} from './session-contexts.js';
import { createSessionReportRepository } from './session-reports.js';
import { createSessionRepository, type SessionRepository } from './sessions.js';
import { createSyncRepository, type SyncRepository } from './sync.js';
import { transaction } from './transaction.js';
import {
  createTuningProposalRepository,
  type TuningProposalRepository,
} from './tuning-proposals.js';
import { createTuningRunRepository, type TuningRunRepository } from './tuning-runs.js';
import { createUsageRepository, type UsageRepository } from './usage.js';
import { createWorkGroupSummaryRepository } from './work-group-summaries.js';
import { createWorkspaceRepository, type WorkspaceRepository } from './workspaces.js';

/** 数据库文件名，位于数据目录下（另有 `-wal`、`-shm` 两个伴随文件）。 */
export const DATABASE_FILE = 'wevir.db';

export interface Storage {
  /** 数据库文件的路径。 */
  readonly path: string;
  readonly db: SqliteDatabase;
  /** 见 `transaction()`：`fn` 必须同步，不支持嵌套。 */
  transaction<T>(fn: () => T): T;
  readonly workspaces: WorkspaceRepository;
  /** 保存的环境（0004_environments）。 */
  readonly environments: EnvironmentRepository;
  readonly providers: ProviderProfileRepository;
  readonly sessions: SessionRepository;
  readonly sessionReports: ReturnType<typeof createSessionReportRepository>;
  readonly sync: SyncRepository;
  readonly events: EventRepository;
  readonly workGroupSummaries: ReturnType<typeof createWorkGroupSummaryRepository>;
  /** 会话投影的检查点：派生数据，不走迁移，打开库时建表（projections.ts）。 */
  readonly projections: ProjectionRepository;
  readonly approvals: ApprovalRepository;
  /** 可持久的审批规则（0017_approval_rules）。 */
  readonly approvalRules: ApprovalRuleRepository;
  readonly sendReceipts: SendReceiptRepository;
  /** 用量统计（0011_usage_records）。 */
  readonly usage: UsageRepository;
  readonly contextLedger: ContextLedgerRepository;
  readonly contextIndex: ContextIndexRepository;
  readonly sessionContexts: SessionContextRepository;
  /** 订阅的多个账号（0013_subscription_accounts）。 */
  readonly accounts: SubscriptionAccountRepository;
  readonly accountResetCredits: ReturnType<typeof createAccountResetCreditRepository>;
  /** diff 上的行级批注（0015_review_comments）。 */
  readonly reviewComments: ReviewCommentRepository;
  /** 任务回顾的投影与模型摘要（0016_session_retros）。 */
  readonly retros: RetroRepository;
  readonly episodes: EpisodeRepository;
  /** 调优的档案版本（0019_profile_versions）。 */
  readonly profileVersions: ProfileVersionRepository;
  /** 调优的建议（0020_tuning_proposals）。 */
  readonly tuningProposals: TuningProposalRepository;
  /** 调优的生成记录与试用指标用的查询（0024_tuning_auto）。 */
  readonly tuningRuns: TuningRunRepository;
  /** 收件箱的收起记录与重建用的查询（0022_inbox_dismissals）。 */
  readonly inbox: InboxRepository;
  /** 配对过的远程设备（0023_devices）。 */
  readonly devices: DeviceRepository;
  /** 频道与助理：频道、帖子、线程、读过到哪与预算（0026_channels）。 */
  readonly channels: ChannelRepository;
  /** 会话全文搜索的派生索引（协议 0.77.0）：不走迁移，打开库时按索引版本建表，可以整体重建。 */
  readonly search: SearchRepository;
  /** 库文件里空闲页的字节数（0.43.0）：删掉行之后文件不会自己变小。 */
  freeBytes(): number;
  /** Host 启动时整理空闲页 ≥ 64 MiB 且占比 ≥ 25% 的库；返回是否整理。不能在事务里调用。 */
  vacuum(): boolean;
  close(): void;
}

/**
 * 打开 `<dataDir>/wevir.db`（不存在则创建，数据目录也一并创建），在事务里把 schema 迁移到最新版本，
 * 返回各表的仓储。只有 Host 进程打开数据库，一个数据目录同时只有一个 Host（ADR-0003 背景）。
 */
export function openStorage(options: { dataDir: string }): Storage {
  mkdirSync(options.dataDir, { recursive: true, mode: 0o700 });
  const path = join(options.dataDir, DATABASE_FILE);
  const db = openDatabase(path);
  try {
    migrate(db);
    return {
      path,
      db,
      transaction: (fn) => transaction(db, fn),
      workspaces: createWorkspaceRepository(db),
      environments: createEnvironmentRepository(db),
      providers: createProviderProfileRepository(db),
      sessions: createSessionRepository(db),
      sessionReports: createSessionReportRepository(db),
      sync: createSyncRepository(db),
      events: createEventRepository(db),
      workGroupSummaries: createWorkGroupSummaryRepository(db),
      projections: createProjectionRepository(db),
      approvals: createApprovalRepository(db),
      approvalRules: createApprovalRuleRepository(db),
      sendReceipts: createSendReceiptRepository(db),
      usage: createUsageRepository(db),
      contextLedger: createContextLedgerRepository(db),
      contextIndex: createContextIndexRepository(db),
      sessionContexts: createSessionContextRepository(db),
      accounts: createSubscriptionAccountRepository(db),
      accountResetCredits: createAccountResetCreditRepository(db),
      reviewComments: createReviewCommentRepository(db),
      retros: createRetroRepository(db),
      episodes: createEpisodeRepository(db),
      profileVersions: createProfileVersionRepository(db),
      tuningProposals: createTuningProposalRepository(db),
      tuningRuns: createTuningRunRepository(db),
      inbox: createInboxRepository(db),
      devices: createDeviceRepository(db),
      channels: createChannelRepository(db),
      search: createSearchRepository(db),
      freeBytes: () => {
        const free = db.prepare('PRAGMA freelist_count').get() as { freelist_count: number };
        const size = db.prepare('PRAGMA page_size').get() as { page_size: number };
        return Number(free.freelist_count) * Number(size.page_size);
      },
      vacuum: () => {
        const free = Number(db.prepare('PRAGMA freelist_count').get()?.freelist_count);
        const size = Number(db.prepare('PRAGMA page_size').get()?.page_size);
        const pages = Number(db.prepare('PRAGMA page_count').get()?.page_count);
        if (free * size < 64 * 1024 * 1024 || free < pages / 4) return false;
        db.exec('VACUUM');
        db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        return true;
      },
      close: () => {
        try {
          db.exec('PRAGMA optimize');
        } finally {
          db.close();
        }
      },
    };
  } catch (err) {
    db.close();
    throw err;
  }
}
