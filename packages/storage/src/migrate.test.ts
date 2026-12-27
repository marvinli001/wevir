import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDatabase } from './driver.js';
import { createEventRepository } from './events.js';
import { loadMigrations, MIGRATIONS_DIR, migrate, schemaVersion } from './migrate.js';
import { createSessionRepository } from './sessions.js';
import { openStorage } from './storage.js';
import { createSyncRepository } from './sync.js';
import { session, useTempDir, workspace } from './test-utils.js';
import { createWorkspaceRepository } from './workspaces.js';

const TABLES = [
  'account_reset_credit_attempts',
  'account_reset_credit_legacy_keys',
  'approval_rules',
  'approvals',
  'channel_posts',
  'channel_reads',
  'channel_threads',
  'channel_usage',
  'channels',
  'devices',
  'environments',
  'episodes',
  'event_image_refs',
  'event_session_metrics',
  'events',
  'inbox_dismissals',
  'profile_versions',
  'provider_profiles',
  'review_comments',
  'schema_version',
  'send_receipts',
  'session_contexts',
  'session_create_requests',
  'session_reports',
  'session_retro_summaries',
  'session_retros',
  'sessions',
  'sqlite_sequence',
  'subscription_accounts',
  'sync_blobs',
  'sync_bootstrap_applications',
  'sync_bootstrap_entries',
  'sync_bootstrap_jobs',
  'sync_bundle_applications',
  'sync_bundle_bindings',
  'sync_bundle_sources',
  'sync_commits',
  'sync_content_refs',
  'sync_draft_dependencies',
  'sync_drafts',
  'sync_entities',
  'sync_event_captures',
  'sync_executions',
  'sync_file_journal',
  'sync_heads',
  'sync_local_writes',
  'sync_material_journal',
  'sync_operations',
  'sync_outbox_recoveries',
  'sync_pages',
  'sync_projects',
  'sync_reset_drafts',
  'sync_resource_owners',
  'sync_session_deletions',
  'sync_snapshot_proofs',
  'sync_snapshot_roots',
  'sync_source_events',
  'sync_sources',
  'sync_vaults',
  'tool_calls_ledger',
  'tool_supply',
  'tuning_proposals',
  'tuning_runs',
  'usage_records',
  'usage_session_relations',
  'user_attachment_refs',
  'work_group_summaries',
  'workspaces',
];

describe('migrate', () => {
  const dataDir = useTempDir();

  it('0049 backfills draft dependencies and maintains them through rollback and deletion', () => {
    const db = openDatabase(join(dataDir(), 'wevir.db'));
    try {
      migrate(db, loadMigrations().slice(0, 48));
      const sync = createSyncRepository(db);
      db.exec('BEGIN');
      sync.bindVault({
        vaultId: 'vault_fixture',
        accountId: 'account_fixture',
        deviceId: 'device_fixture',
        originHostId: 'device_fixture',
        appliedCursor: '',
      });
      sync.putEntity({
        vaultId: 'vault_fixture',
        entityId: 'entity_fixture',
        entityType: 'workspace-snapshot',
        localKey: 'fixture',
        materialized: true,
      });
      sync.putDraft({
        vaultId: 'vault_fixture',
        opId: 'op_fixture',
        entityId: 'entity_fixture',
        kind: 'put',
        parents: ['parent_fixture'],
        createdAt: '2026-11-15T00:00:00.000Z',
        content: {
          body: {
            schema: 'wevir-bundle/1',
            files: [{ parts: [{ opId: 'chunk_fixture' }] }],
            metadata: { ruleVersions: [{ opId: 'rule_fixture' }] },
          },
        },
      });
      db.exec('COMMIT');
      migrate(db);
      const dependencies = () =>
        db
          .prepare('SELECT dependency FROM sync_draft_dependencies ORDER BY dependency')
          .all()
          .map((row) => row.dependency);
      expect(dependencies()).toEqual(['chunk_fixture', 'parent_fixture', 'rule_fixture']);
      db.exec('BEGIN');
      db.prepare("UPDATE sync_drafts SET parents='[]',content='{}'").run();
      expect(dependencies()).toEqual([]);
      db.exec('ROLLBACK');
      expect(dependencies()).toEqual(['chunk_fixture', 'parent_fixture', 'rule_fixture']);
      db.exec('BEGIN');
      sync.removeDraft('vault_fixture', 'op_fixture');
      db.exec('COMMIT');
      expect(dependencies()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('0035从旧事件回填字节与图片引用，此后插入继续增量维护', () => {
    const db = openDatabase(join(dataDir(), 'wevir.db'));
    try {
      migrate(db, loadMigrations().slice(0, 34));
      createWorkspaceRepository(db).insert(workspace());
      createSessionRepository(db).insert(session());
      const payload = JSON.stringify({
        text: '图片🙂',
        content: [{ imageId: 'img_old' }, { imageId: 'img_old' }],
      });
      db.prepare(
        'INSERT INTO events (session_id, seq, ts, type, source, payload) VALUES (?, ?, ?, ?, ?, ?)',
      ).run('ses_01', 1, '2026-11-07T00:00:00.000Z', 'user.message', 'host', payload);
      expect(migrate(db)).toEqual({
        from: 34,
        to: 57,
        applied: [
          35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56,
          57,
        ],
      });
      const events = createEventRepository(db);
      expect(events.payloadBytes()).toEqual(new Map([['ses_01', Buffer.byteLength(payload)]]));
      expect(events.imageRefs()).toEqual(new Map([['img_old', new Set(['ses_01'])]]));
      events.insert({
        sessionId: 'ses_01',
        seq: 2,
        ts: '2026-11-07T00:00:00.000Z',
        type: 'user.message',
        source: 'host',
        payload: { imageId: 'img_new' },
      });
      expect(events.imageRefs().has('img_new')).toBe(true);
      expect(events.payloadBytes().get('ses_01')).toBe(
        Buffer.byteLength(payload) + Buffer.byteLength(JSON.stringify({ imageId: 'img_new' })),
      );
    } finally {
      db.close();
    }
  });

  /** 复制正式迁移到临时目录，再追加测试用的迁移文件。 */
  function migrationsWith(extra: Record<string, string>): string {
    const dir = join(dataDir(), 'migrations');
    mkdirSync(dir);
    cpSync(MIGRATIONS_DIR, dir, { recursive: true });
    for (const [file, sql] of Object.entries(extra)) writeFileSync(join(dir, file), sql);
    return dir;
  }

  it('新库迁移到最新版本，建出全部表', () => {
    const db = openDatabase(join(dataDir(), 'wevir.db'));
    try {
      expect(schemaVersion(db)).toBe(0);
      expect(migrate(db)).toEqual({
        from: 0,
        to: 57,
        applied: [
          1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25,
          26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47,
          48, 49, 50, 51, 52, 53, 54, 55, 56, 57,
        ],
      });
      expect(schemaVersion(db)).toBe(57);
      const tables = db
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
        .all()
        .map((row) => row.name);
      expect(tables).toEqual(TABLES);
      const version = db.prepare('SELECT version, name FROM schema_version').all();
      expect(version).toEqual([
        { version: 1, name: 'init' },
        { version: 2, name: 'subagents' },
        { version: 3, name: 'permission_mode' },
        { version: 4, name: 'environments' },
        { version: 5, name: 'session_origin' },
        { version: 6, name: 'side_sessions' },
        { version: 7, name: 'provider_enabled' },
        { version: 8, name: 'vertex' },
        { version: 9, name: 'session_archive' },
        { version: 10, name: 'tool_preset' },
        { version: 11, name: 'usage_records' },
        { version: 12, name: 'usage_by_provider' },
        { version: 13, name: 'subscription_accounts' },
        { version: 14, name: 'workspace_folders' },
        { version: 15, name: 'review_comments' },
        { version: 16, name: 'session_retros' },
        { version: 17, name: 'approval_rules' },
        { version: 18, name: 'review_findings' },
        { version: 19, name: 'profile_versions' },
        { version: 20, name: 'tuning_proposals' },
        { version: 21, name: 'transcription_models' },
        { version: 22, name: 'inbox_dismissals' },
        { version: 23, name: 'devices' },
        { version: 24, name: 'tuning_auto' },
        { version: 25, name: 'device_push' },
        { version: 26, name: 'channels' },
        { version: 27, name: 'channel_groups' },
        { version: 28, name: 'image_models' },
        { version: 29, name: 'session_fast' },
        { version: 30, name: 'context_ledger' },
        { version: 31, name: 'tool_ledger' },
        { version: 32, name: 'episodes' },
        { version: 33, name: 'session_contexts' },
        { version: 34, name: 'event_queries' },
        { version: 35, name: 'event_metrics' },
        { version: 36, name: 'sync' },
        { version: 37, name: 'sync_queue' },
        { version: 38, name: 'sync_materials' },
        { version: 39, name: 'sync_references' },
        { version: 40, name: 'sync_resolutions' },
        { version: 41, name: 'sync_snapshot_roots' },
        { version: 42, name: 'sync_bootstrap_apply' },
        { version: 43, name: 'sync_bundle_apply' },
        { version: 44, name: 'sync_bundle_sources' },
        { version: 45, name: 'sync_execution_recovery' },
        { version: 46, name: 'sync_retry' },
        { version: 47, name: 'sync_replica_visibility' },
        { version: 48, name: 'sync_capture_consent' },
        { version: 49, name: 'sync_draft_dependencies' },
        { version: 50, name: 'channel_chat' },
        { version: 51, name: 'device_channel_push' },
        { version: 52, name: 'user_attachment_refs' },
        { version: 53, name: 'usage_session_relations' },
        { version: 54, name: 'usage_cache_write_ttl' },
        { version: 55, name: 'account_reset_credits' },
        { version: 56, name: 'work_group_summaries' },
        { version: 57, name: 'session_reports' },
      ]);
    } finally {
      db.close();
    }
  });

  it('可重复执行：已是最新时什么都不做', () => {
    const db = openDatabase(join(dataDir(), 'wevir.db'));
    try {
      migrate(db);
      expect(migrate(db)).toEqual({ from: 57, to: 57, applied: [] });
      expect(migrate(db)).toEqual({ from: 57, to: 57, applied: [] });
      expect(db.prepare('SELECT COUNT(*) AS n FROM schema_version').get()?.n).toBe(57);
    } finally {
      db.close();
    }
  });

  it('重新打开 Storage 不重复迁移，数据保留', () => {
    const first = openStorage({ dataDir: dataDir() });
    first.workspaces.insert(workspace());
    first.close();
    const second = openStorage({ dataDir: dataDir() });
    try {
      expect(schemaVersion(second.db)).toBe(57);
      expect(second.workspaces.get('ws_01')).toEqual(workspace());
    } finally {
      second.close();
    }
  });

  it('只执行比当前版本新的迁移', () => {
    const db = openDatabase(join(dataDir(), 'wevir.db'));
    try {
      migrate(db);
      const dir = migrationsWith({ '0058_add_notes.sql': 'CREATE TABLE notes (id TEXT) STRICT;' });
      expect(migrate(db, loadMigrations(dir))).toEqual({ from: 57, to: 58, applied: [58] });
      expect(migrate(db, loadMigrations(dir))).toEqual({ from: 58, to: 58, applied: [] });
    } finally {
      db.close();
    }
  });

  it('0030 保留旧用量及毫秒时间，不猜测旧回合', () => {
    const db = openDatabase(join(dataDir(), 'wevir.db'));
    try {
      const migrations = loadMigrations();
      migrate(db, migrations.slice(0, 29));
      db.prepare(`INSERT INTO usage_records (session_id, request_id, at, source, provider_id,
        provider_name, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens)
        VALUES ('ses_old', 'r', 1793692800123, 'codex', 'p', 'P', 'm', 10, 2, 3, 4, 0)`).run();
      expect(migrate(db)).toEqual({
        from: 29,
        to: 57,
        applied: [
          30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51,
          52, 53, 54, 55, 56, 57,
        ],
      });
      expect(
        db.prepare('SELECT at, input_tokens, turn_id, origin FROM usage_records').get(),
      ).toEqual({
        at: 1793692800123,
        input_tokens: 10,
        turn_id: null,
        origin: null,
      });
    } finally {
      db.close();
    }
  });

  it('0012 清掉已删除 Provider 留下的用量记录', () => {
    const db = openDatabase(join(dataDir(), 'wevir.db'));
    try {
      const migrations = loadMigrations();
      migrate(db, migrations.slice(0, 11));
      db.prepare(
        `INSERT INTO provider_profiles (id, kind, display_name, models, default_model_id, created_at, updated_at)
         VALUES ('prv_kept', 'openai-compatible', 'Kept', '[]', 'm', 't', 't')`,
      ).run();
      const insert = db.prepare(
        `INSERT INTO usage_records (session_id, request_id, at, source, provider_id, provider_name, model,
           input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens)
         VALUES ('ses_01', ?, 1, 'openai-compatible', ?, 'x', 'm', 0, 0, 0, 0, 0)`,
      );
      insert.run('r1', 'prv_kept');
      insert.run('r2', 'prv_gone');
      expect(migrate(db, migrations.slice(0, 12))).toEqual({ from: 11, to: 12, applied: [12] });
      expect(db.prepare('SELECT provider_id FROM usage_records').all()).toEqual([
        { provider_id: 'prv_kept' },
      ]);
    } finally {
      db.close();
    }
  });

  it('迁移失败时整批回滚，版本不变', () => {
    const db = openDatabase(join(dataDir(), 'wevir.db'));
    try {
      const dir = migrationsWith({
        '0058_ok.sql': 'CREATE TABLE notes (id TEXT) STRICT;',
        '0059_broken.sql': 'CREATE TABLE tags (id TEXT) STRICT;\nTHIS IS NOT SQL;',
      });
      expect(() => migrate(db, loadMigrations(dir))).toThrow(/syntax error/);
      expect(db.isTransaction).toBe(false);
      // 全部迁移与失败语句之前的 DDL 一起回滚。
      expect(schemaVersion(db)).toBe(0);
      const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all();
      expect(tables).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('数据库版本高于程序已知的最新版本时拒绝运行', () => {
    const db = openDatabase(join(dataDir(), 'wevir.db'));
    try {
      migrate(db, loadMigrations(migrationsWith({ '0058_x.sql': 'SELECT 1;' })));
      expect(() => migrate(db)).toThrow(/schema 版本 58 高于本程序支持的 57/);
    } finally {
      db.close();
    }
  });

  it('迁移文件名不合规或版本号不连续时报错', () => {
    expect(() => loadMigrations(migrationsWith({ '0059_gap.sql': 'SELECT 1;' }))).toThrow(
      /从 1 开始连续/,
    );
  });

  it('迁移文件名必须是 NNNN_name.sql', () => {
    expect(() => loadMigrations(migrationsWith({ '2_Bad-Name.sql': 'SELECT 1;' }))).toThrow(
      /文件名不合规/,
    );
  });
});
