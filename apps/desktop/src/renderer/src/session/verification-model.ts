// 回合后验证（0.65.0，Host 功能 `verification`）的显示逻辑：验收状态、记录与修复链的文案，以及最近一轮。
// 数据是投影里的 `transcript.verification`（client-sdk 的 projection.ts）。

import type {
  AcceptanceStatus,
  RepairChain,
  SessionVerification,
  TurnId,
  VerificationRun,
  VerificationStatus,
} from '@wevir/protocol';
import type { PlainMessageKey } from '@/i18n';
import { readinessReasonLabel } from '@/layout/readiness-model';

export const ACCEPTANCE_LABELS: Record<AcceptanceStatus, PlainMessageKey> = {
  unverified: 'verification.acceptance.unverified',
  verifying: 'verification.acceptance.verifying',
  accepted: 'verification.acceptance.accepted',
  failed: 'verification.acceptance.failed',
  environment_unavailable: 'verification.acceptance.environment_unavailable',
};

export const RUN_LABELS: Record<VerificationStatus, PlainMessageKey> = {
  not_run: 'verification.status.not_run',
  running: 'verification.status.running',
  passed: 'verification.status.passed',
  failed: 'verification.status.failed',
  timed_out: 'verification.status.timed_out',
  cancelled: 'verification.status.cancelled',
  environment_unavailable: 'verification.status.environment_unavailable',
  stale: 'verification.status.stale',
};

/** 记录与验收的原因（Host 写的机器可读字符串）；不认识的不显示。 */
const REASON_LABELS: Record<string, PlainMessageKey> = {
  code_changed: 'verification.reason.code_changed',
  no_tests: 'verification.reason.no_tests',
  tests_unconfirmed: 'verification.reason.tests_unconfirmed',
  expect_unmatched: 'verification.reason.expect_unmatched',
  approval_required: 'verification.reason.approval_required',
  changes_unknown: 'verification.reason.changes_unknown',
  dependencies_missing: 'verification.reason.dependencies_missing',
  command_not_found: 'verification.reason.command_not_found',
  cwd_missing: 'verification.reason.cwd_missing',
  spawn_failed: 'verification.reason.spawn_failed',
  turn_started: 'verification.reason.turn_started',
  host_restarted: 'verification.reason.host_restarted',
  host_shutdown: 'verification.reason.host_restarted',
  no_checks: 'verification.reason.no_checks',
  environment_not_ready: 'verification.reason.environment_not_ready',
};

/** 修复链停下的原因。 */
const STOP_LABELS: Record<string, PlainMessageKey> = {
  limit: 'verification.stop.limit',
  repeated_failure: 'verification.stop.repeated_failure',
  budget: 'verification.stop.budget',
  environment_unavailable: 'verification.stop.environment_unavailable',
  permission_denied: 'verification.stop.permission_denied',
  user_cancelled: 'verification.stop.user_cancelled',
  user_message: 'verification.stop.user_message',
  host_restarted: 'verification.stop.host_restarted',
  not_repairable: 'verification.stop.not_repairable',
  turn_failed: 'verification.stop.turn_failed',
  disabled: 'verification.stop.disabled',
  session_unavailable: 'verification.stop.session_unavailable',
  goal_active: 'verification.stop.goal_active',
  code_changed: 'verification.reason.code_changed',
};

/** 环境不可用的记录带的是预检那一项的原因（0.70.0），用“依赖”卡片的文案。 */
export function reasonLabel(reason: string | undefined): PlainMessageKey | undefined {
  return reason === undefined ? undefined : (REASON_LABELS[reason] ?? readinessReasonLabel(reason));
}

export function stopLabel(reason: string | undefined): PlainMessageKey | undefined {
  return reason === undefined ? undefined : STOP_LABELS[reason];
}

/** 记录排着队（`running` 但还没开始）。 */
export function isQueued(run: VerificationRun): boolean {
  return run.status === 'running' && run.startedAt === undefined;
}

/** 最近一轮的记录（按出现的顺序）。 */
export function latestRound(verification: SessionVerification | undefined): VerificationRun[] {
  const runs = verification?.runs ?? [];
  const roundId = verification?.acceptance.roundId ?? runs.at(-1)?.roundId;
  if (roundId === undefined) return [];
  return runs.filter((run) => run.roundId === roundId);
}

export interface TurnChecks {
  runs: VerificationRun[];
  status: VerificationStatus | 'unverified';
}

/** 同一回合可复验多次。记录按最后更新排序，旧轮次晚到的结果不能覆盖新一轮。 */
export function checksByTurn(verification: SessionVerification | undefined) {
  const turns = new Map<TurnId, TurnChecks>();
  if (!verification) return turns;
  const { runs, acceptance } = verification;
  for (const run of runs) {
    if (!run.turnId) continue;
    const current = turns.get(run.turnId);
    const first = current?.runs[0];
    if (current && first && first.roundId === run.roundId) current.runs.push(run);
    else if (!first || run.queuedAt >= first.queuedAt)
      turns.set(run.turnId, { runs: [run], status: run.status });
  }
  for (const checks of turns.values()) {
    const { runs } = checks;
    const first = runs[0];
    const invalidated =
      acceptance.status === 'unverified' &&
      (acceptance.roundId === first?.roundId ||
        (!acceptance.roundId && first?.roundId === verification.runs.at(-1)?.roundId));
    const issue = (
      ['failed', 'timed_out', 'running', 'environment_unavailable', 'stale'] as const
    ).find((status) => runs.some((run) => run.status === status));
    if (issue) checks.status = issue;
    else if (invalidated && acceptance.reason === 'code_changed') checks.status = 'stale';
    else
      checks.status =
        invalidated || runs.some((run) => run.status !== 'passed') ? 'unverified' : 'passed';
  }
  return turns;
}

/** 这条修复链属于这一轮（链开始的一轮或它复验的一轮），或者还在进行；之后手动运行的一轮不显示旧的链。 */
export function repairForRound(
  repair: RepairChain | undefined,
  roundId: string | undefined,
): RepairChain | undefined {
  if (repair === undefined) return undefined;
  if (repair.status === 'running') return repair;
  return roundId !== undefined && (repair.roundId === roundId || repair.lastRoundId === roundId)
    ? repair
    : undefined;
}

/** 修复链在进行（检查或修复回合还在跑）。 */
export function repairActive(repair: RepairChain | undefined): boolean {
  return repair?.status === 'running';
}

/** 测试计数的“通过 / 总数”（没有计数时 undefined）。 */
export function testCount(run: VerificationRun): { passed: number; total: number } | undefined {
  const { tests } = run;
  if (tests === undefined) return undefined;
  return { passed: tests.passed, total: tests.passed + tests.failed };
}
