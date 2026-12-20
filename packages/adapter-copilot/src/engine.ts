import type { AcpEngine, ClassifiedResumeError, ClassifiedTurnError } from '@wevir/adapter-acp';
import { COPILOT_DEFAULT_MODEL, record } from './models.js';
import { copilotToolDisplay } from './tool-display.js';

export const COPILOT_TESTED_VERSION = '1.0.103';

/**
 * Copilot 的原始会话事件（`initialize` 的 `clientCapabilities._meta`，T3 Code 的 copilotAcp.ts 同样订阅）：回合里每次调模型
 * 后的 `assistant.usage`，它的 `quotaSnapshots` 是账号的额度；另有压缩上下文的几种（`COPILOT_SUBSCRIBED_EVENTS`）。事件经扩展
 * 通知 `github.com/copilot/sessionEvent` 送来。
 */
export const COPILOT_META_KEY = 'github.com/copilot';
export const COPILOT_SESSION_EVENT = 'github.com/copilot/sessionEvent';

/**
 * 订阅的原始会话事件：`assistant.usage` 的额度，压缩上下文的 `session.compaction_start` / `session.compaction_complete` 与截掉
 * 旧消息的 `session.truncation`（1.0.105 不发 ACP 的 `compaction_update`；形状取自它随包的 copilot-sdk 的 session-events.d.ts），
 * 以及前台工作的 `assistant.turn_start` / `assistant.idle`：后台 shell 还在跑时 Copilot 一直挂着 `session/prompt`
 * （github/copilot-cli#5293），回合以 `assistant.idle` 结束（T3 Code 7903b487badeba1e53ba0cc5dc8be76a6c3ae0f4）；`tool.execution_start`
 * 带着 MCP 调用与 glob/grep 的真实身份（T3 Code 73e62fcecc5e07de840e2b03a8efd9c45cbe52cf）。
 */
export const COPILOT_SUBSCRIBED_EVENTS = [
  'assistant.usage',
  'session.compaction_start',
  'session.compaction_complete',
  'session.truncation',
  'assistant.turn_start',
  'assistant.idle',
  'tool.execution_start',
] as const;

function errorInfo(error: unknown) {
  const fields = record(error);
  const data = fields?.data;
  const detail = typeof data === 'string' ? data : (record(data)?.details ?? record(data)?.message);
  const message =
    typeof detail === 'string'
      ? detail
      : typeof fields?.message === 'string'
        ? fields.message
        : String(error);
  return { message, ...(typeof fields?.code === 'number' && { code: fields.code }) };
}

/** 1.0.103：没登录时 `session/new` 回 -32000 “Authentication required”。 */
export function isCopilotAuthRequired(error: unknown): boolean {
  const { message } = errorInfo(error);
  return /authentication required|not (?:logged|signed) in|please (?:log ?in|sign ?in|authenticate)|run `?copilot login/i.test(
    message,
  );
}

export function classifyCopilotTurnError(error: unknown): ClassifiedTurnError {
  const info = errorInfo(error);
  if (isCopilotAuthRequired(error)) return { category: 'missing_credentials', ...info };
  if (
    /\b(?:quota_exceeded|free_quota_exceeded|overage_limit_reached|additional_spend_limit_reached)\b|\b(?:exceeded your premium request allowance|premium request quota exhausted|run out of your included AI credits for the month)\b/i.test(
      info.message,
    )
  ) {
    return { category: 'provider', ...info, usageLimit: {} };
  }
  if (
    /rate.?limit|quota|premium requests?|AI credits?|insufficient|billing|usage limit|overloaded|\b(?:402|429|5\d\d)\b/i.test(
      info.message,
    )
  ) {
    return { category: 'provider', ...info };
  }
  return { category: 'unknown', ...info };
}

/** Copilot 进程里会话丢了或锁住了：之后每条消息都这样失败，直到换掉进程（T3 Code 28bfae00d4a481b83ee587f9c86661a38230afb1）。 */
const COPILOT_LOST_SESSION_MARKERS = [
  'session event delivery failed: session not found: ',
  'session lock unavailable during is_session_generation_current: acquisition timed out',
];

/**
 * `session/prompt` 的 -32603 是会话丢了或锁住了：老版本把原因放在 `data.details`，1.0.105 的原生 ACP 层放在 `message`（T3）。
 * 只用于 `session/prompt` 的失败（`AcpEngine.restartAfterTurnError`）。
 */
export function isCopilotLostSessionError(error: unknown): boolean {
  const fields = record(error);
  if (fields?.code !== -32603) return false;
  return [fields.message, record(fields.data)?.details].some(
    (text) =>
      typeof text === 'string' &&
      COPILOT_LOST_SESSION_MARKERS.some((marker) => text.includes(marker)),
  );
}

/** `session/load` 找不到会话（Copilot 没公开错误码，按原文认）。 */
export function classifyCopilotResumeError(error: unknown): ClassifiedResumeError {
  const info = errorInfo(error);
  if (/session.*not found|unknown session|no such session|resource not found/i.test(info.message)) {
    return { failure: { kind: 'lost', reason: 'not_found' }, ...info };
  }
  if (/already (?:active|loaded|open)|locked/i.test(info.message)) {
    return { failure: { kind: 'already_active' }, ...info };
  }
  return { failure: { kind: 'unknown' }, ...info };
}

export const COPILOT_ENGINE: AcpEngine = {
  name: 'copilot',
  version: 'unknown',
  capabilities: { toolCalls: true, approvals: true, resume: true, concurrentSessions: true },
  route: {
    modelOption: 'model',
    // 选项 ID 没有公开文档：按 ACP 的类别找模型选项。
    modelCategory: 'model',
    encode: (_providerId, modelId) => (modelId === COPILOT_DEFAULT_MODEL ? undefined : modelId),
    decodeModel: (value) => value || undefined,
    // `session/new` 报的是内置的默认模型，不是 Copilot 实际要跑的（github/copilot-cli#5363）：建会话与恢复后总是写一次。
    alwaysSetModel: true,
  },
  tools: {
    display: copilotToolDisplay,
    isPlanTool: (name) => /^(?:update_)?todos?(?:_?write)?$/i.test(name),
  },
  messageChunks: 'streamed',
  images: true,
  // 1.0.103 的 initialize 只声明 loadSession，没有 session/resume：用 session/load，适配器在恢复期间丢掉它回放的历史。
  resumeMethod: 'load',
  clientCapabilitiesMeta: { [COPILOT_META_KEY]: { events: [...COPILOT_SUBSCRIBED_EVENTS] } },
  // 方法名带不带 ACP 扩展的 `_` 前缀没有核对过，两种都收。
  extensions: { notifications: [COPILOT_SESSION_EVENT, `_${COPILOT_SESSION_EVENT}`] },
  classifyTurnError: classifyCopilotTurnError,
  classifyResumeError: classifyCopilotResumeError,
  restartAfterTurnError: isCopilotLostSessionError,
  // 1.0.105 不接客户端给的 stdio MCP 服务（警告 `Rejecting non-http/sse MCP server`），声明了 http 时应用级工具走 HTTP（T3）。
  mcpOverHttp: true,
};
