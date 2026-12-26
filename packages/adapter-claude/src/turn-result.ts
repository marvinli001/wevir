// SPDX-License-Identifier: MIT
// 移植自 pingdotgg/t3code apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts（`resultUserFacingError`、`terminalResultError`、`isOverloadedResult`、`terminalStatusFromResult`、`providerFailureFromResult`）
// 与 packages/provider-core/src/server/failure.ts（`redactUrl`、`replaceUnsafeControlCharacters`、`redactProviderFailureText`、`boundedText`）
// 来源提交 ec1313c8f8333292506f05a355bb72d308a455d8；上下文满与用量上限的区分取自 fb9af9e57dcfcf2a8cf74ba0a52031a65eb02dc9，
// `API Error:` 原文与脱敏取自 55a8fe9a938c61ef6e6bce718c58647ebdb4c88d；按字素簇截断照 cc8599f901b4e3d6a22c9931a6b15b4f12a08ea7
// 积分与额度、失败原因参考 apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts
// 881b9db1bc961f44e2296fa63542463f21fa3fa5、9d81bf5a91054b4425b8004e2b949f9acf72f560。
// Copyright (c) 2026 T3 Tools Inc.
// 修改：输出 Wevir 的 `turn.settled` / `turn.failed`（错误归成 missing_credentials / provider / unknown），去掉 T3 的失败对象与网关限流的特判。
//
// 回合结果（SDK 的 `result` 消息）→ 回合的终结事件（claude-event-mapping.md §5.6）。SDK 把 API 层的失败（401、429、529…）也
// 报成 `subtype: "success"` 加 `is_error`，`terminal_reason` 比外层的成功标记更可信。

import { isoTime, type TurnFailedEvent, type TurnRetryingEvent } from '@wevir/runtime-adapter';
import type { SDKAPIRetryMessage, SDKRateLimitInfo, SDKResultMessage } from './sdk.js';

/** 用量上限挡下回合时的说明（T3 的 `failureHint`）。 */
export const USAGE_LIMIT_ERROR =
  'Claude usage limit reached. Send the message again once the limit resets.';

/** 上下文窗口满了（T3 fb9af9e）：`prompt_too_long`，以及没有用量上限证据的 `blocking_limit`。 */
export const CONTEXT_WINDOW_FULL_ERROR =
  "Claude stopped: the prompt exceeds the model's context window. Run /compact or start a new session.";

/** API 错误与限额原因原文的长度上限（T3 55a8fe9）。 */
const API_ERROR_TEXT_MAX = 500;
const CREDITS_REQUIRED =
  /^(?:API Error:\s*)?(?:Usage credits required for 1M context|(?:Request rejected \(429\) · )?Usage credits are required for long context requests)\b/i;

function redactUrl(match: string): string {
  const trailing = /[),.;!?]+$/u.exec(match)?.[0] ?? '';
  const candidate = trailing.length === 0 ? match : match.slice(0, -trailing.length);
  try {
    const url = new URL(candidate);
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return `${url.toString()}${trailing}`;
  } catch {
    return '[REDACTED_URL]';
  }
}

function replaceUnsafeControlCharacters(value: string): string {
  const sanitized: string[] = [];
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    sanitized.push(
      codePoint <= 0x08 ||
        (codePoint >= 0x0b && codePoint <= 0x0c) ||
        (codePoint >= 0x0e && codePoint <= 0x1f) ||
        codePoint === 0x7f
        ? ' '
        : character,
    );
  }
  return sanitized.join('');
}

/** API 报错的原文可能带令牌、密钥或带凭据的地址：先脱敏再给人看（T3 的 `redactProviderFailureText`）。 */
function redactFailureText(value: string): string {
  return replaceUnsafeControlCharacters(value)
    .replace(/\bhttps?:\/\/[^\s<>"']+/giu, redactUrl)
    .replace(/\b(Bearer|Basic)\s+[^\s,;]+/giu, '$1 [REDACTED]')
    .replace(
      /(["'](?:access[_-]?token|api[_-]?key|authorization|credential|password|secret|token)["']\s*:\s*["'])[^"']*(["'])/giu,
      '$1[REDACTED]$2',
    )
    .replace(
      /(\b(?:access[_-]?token|api[_-]?key|authorization|credential|password|secret|token)\b\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/giu,
      '$1[REDACTED]',
    )
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/gu, '[REDACTED]')
    .trim();
}

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** 脱敏后截到 `maxLength`（截断处加省略号，不切开字素簇；T3 的 `boundedText`）。 */
function boundedFailureText(value: string, maxLength: number): string {
  const redacted = redactFailureText(value);
  if (redacted.length <= maxLength) return redacted;
  const limit = Math.max(0, maxLength - 1);
  let prefix = '';
  for (const { segment } of graphemeSegmenter.segment(redacted)) {
    if (prefix.length + segment.length > limit) break;
    prefix += segment;
  }
  return `${prefix}…`;
}

/** 给人看的第一条错误（T3：`[ede_diagnostic]` 是 CLI 内部的遥测，不当错误显示）。 */
export function resultUserFacingError(result: SDKResultMessage): string | undefined {
  if (result.subtype === 'success' && !result.is_error) return undefined;
  const errors = 'errors' in result && Array.isArray(result.errors) ? result.errors : [];
  return errors.find(
    (error): error is string => typeof error === 'string' && !error.startsWith('[ede_diagnostic]'),
  );
}

/** `terminal_reason` 的说明（T3 的 `terminalResultError`）；不是失败的原因返回 undefined。 */
export function terminalReasonError(
  reason: SDKResultMessage['terminal_reason'],
  hint?: string,
): string | undefined {
  switch (reason) {
    case 'api_error':
      return hint ?? 'Claude gave up after repeated API errors.';
    case 'malformed_tool_use_exhausted':
      return 'Claude gave up after repeated malformed tool calls.';
    case 'budget_exhausted':
      return "Claude stopped: the turn's token budget was exhausted.";
    case 'structured_output_retry_exhausted':
      return 'Claude could not produce the requested structured output.';
    case 'tool_deferred_unavailable':
      return 'Claude could not resume a deferred tool call: the tool is no longer available.';
    case 'turn_setup_failed':
      return 'Claude could not start the turn.';
    case 'blocking_limit':
      // 上下文窗口满了（“Prompt is too long”）CLI 也以 blocking_limit 结束回合；只有用量上限的证据才给 hint（T3 fb9af9e）。
      return hint ?? CONTEXT_WINDOW_FULL_ERROR;
    case 'rapid_refill_breaker':
      return 'Claude stopped: the context refilled too quickly after compaction.';
    case 'prompt_too_long':
      return CONTEXT_WINDOW_FULL_ERROR;
    case 'image_error':
      return 'Claude stopped: an image in the conversation could not be processed.';
    case 'model_error':
      return 'Claude stopped: the model returned an error.';
    default:
      return undefined;
  }
}

/** 结果是不是一次中断（T3：CLI 会把中断标成 success、`is_error: false`，以 `terminal_reason` 为准）。 */
export function isAbortedResult(result: SDKResultMessage): boolean {
  if (
    result.terminal_reason === 'aborted_tools' ||
    result.terminal_reason === 'aborted_streaming'
  ) {
    return true;
  }
  if (result.subtype === 'success') return false;
  const text = result.errors.join('\n').toLowerCase();
  return text.includes('interrupt') || text.includes('cancel');
}

/** 用量窗口的长度（分钟）：5 小时与按周的几种（总量、Opus、Sonnet）；按量的 `overage` 没有固定长度。 */
const LIMIT_WINDOW_MINUTES: Partial<
  Record<NonNullable<SDKRateLimitInfo['rateLimitType']>, number>
> = {
  five_hour: 5 * 60,
  seven_day: 7 * 24 * 60,
  seven_day_opus: 7 * 24 * 60,
  seven_day_sonnet: 7 * 24 * 60,
  seven_day_overage_included: 7 * 24 * 60,
};

/**
 * 订阅额度窗口是否阻塞。CLI 会节流 `rate_limit_event`，被挡下的助手消息也可能带相同的 payload。
 */
export function usageLimitChange(
  value: unknown,
): { type: string; limit?: NonNullable<TurnFailedEvent['usageLimit']> } | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const info = value as SDKRateLimitInfo & { overageInUse?: unknown; errorCode?: unknown };
  const type = typeof info.rateLimitType === 'string' ? info.rateLimitType : 'unknown';
  if (
    info.errorCode === 'credits_required' ||
    (type === 'overage' &&
      typeof info.overageDisabledReason === 'string' &&
      /^(?:overage_not_provisioned|no_limits_configured|.*(?:_disabled|_zero_credit_limit))$/.test(
        info.overageDisabledReason,
      )) ||
    info.status === 'allowed' ||
    info.status === 'allowed_warning' ||
    info.overageStatus === 'allowed' ||
    info.overageStatus === 'allowed_warning' ||
    info.isUsingOverage === true ||
    info.overageInUse === true
  )
    return { type };
  if (
    info.status !== 'rejected' ||
    (info.rateLimitType === undefined && info.overageStatus === undefined)
  )
    return undefined;
  const minutes =
    info.rateLimitType === undefined ? undefined : LIMIT_WINDOW_MINUTES[info.rateLimitType];
  const resetsAt =
    typeof info.resetsAt === 'number' && info.resetsAt > 0
      ? isoTime(info.resetsAt * 1000)
      : undefined;
  return {
    type,
    limit: {
      ...(resetsAt !== undefined && { resetsAt }),
      ...(minutes !== undefined && { windowMinutes: minutes }),
    },
  };
}

/**
 * `api_retry`（0.119.0）→ `turn.retrying`：第几次、最多几次，原因是错误种类与 HTTP 状态码（SDK 不给原文）。没收到响应头时
 * `max_retries` 是这种原因单独的上限。
 */
export function retryingOf(
  message: Pick<SDKAPIRetryMessage, 'attempt' | 'max_retries' | 'error' | 'error_status'> &
    Partial<Pick<SDKAPIRetryMessage, 'retry_delay_ms'>>,
): Omit<TurnRetryingEvent, 'engineSessionId'> {
  const valid = (value: number) => Number.isInteger(value) && value >= 1;
  return {
    type: 'turn.retrying',
    ...(message.retry_delay_ms !== undefined &&
      valid(message.retry_delay_ms) && { delayMs: message.retry_delay_ms }),
    ...(valid(message.attempt) && { attempt: message.attempt }),
    ...(valid(message.max_retries) && { maxAttempts: message.max_retries }),
    reason:
      message.error_status === null
        ? message.error
        : `${message.error} (HTTP ${message.error_status})`,
  };
}

/**
 * 失败的回合 → `turn.failed` 的字段；正常完成时 undefined。`authFailed`：回合里的助手消息报过 `authentication_failed`
 * （没登录或登录过期），归为 `missing_credentials`。`usageLimit`：回合里被拒的 `rate_limit_event`（0.119.0），只有它算用量上限：
 * `blocking_limit` 本身也可能是上下文窗口满了（T3 fb9af9e）。`api_error` 标为错误或以 `API Error:` 开头时，说明用这段原文（脱敏、截断，
 * T3 55a8fe9）。
 */
export function resultFailure(
  result: SDKResultMessage,
  authFailed: boolean,
  usageLimit?: NonNullable<TurnFailedEvent['usageLimit']>,
): Pick<TurnFailedEvent, 'category' | 'message' | 'code' | 'usageLimit'> | undefined {
  const status = result.subtype === 'success' ? result.api_error_status : undefined;
  const reason = resultUserFacingError(result);
  const listed = reason ? boundedFailureText(reason, API_ERROR_TEXT_MAX) || undefined : undefined;
  const creditsRequired =
    result.subtype === 'success'
      ? result.is_error &&
        (('api_error' in result && result.api_error === 'model_requires_usage_credits') ||
          CREDITS_REQUIRED.test(result.result.trim()))
      : result.errors.some((error) => CREDITS_REQUIRED.test(error.trim()));
  if (creditsRequired && !authFailed && status !== 401) {
    const text =
      result.subtype === 'success'
        ? boundedFailureText(result.result, API_ERROR_TEXT_MAX)
        : undefined;
    return {
      category: 'provider',
      message: listed || text || 'Claude requires usage credits for this request.',
      ...(typeof status === 'number' && { code: status }),
    };
  }
  if (result.subtype !== 'success') {
    return {
      category: authFailed ? 'missing_credentials' : 'unknown',
      message: listed || result.subtype,
      ...(usageLimit !== undefined && !authFailed && { usageLimit }),
    };
  }
  const apiError =
    result.terminal_reason === 'api_error' &&
    (result.is_error ? result.result.trim() !== '' : result.result.trim().startsWith('API Error:'))
      ? boundedFailureText(result.result, API_ERROR_TEXT_MAX)
      : undefined;
  const structured =
    status === 529
      ? 'Claude API is overloaded (529). Try again shortly.'
      : status === 429
        ? boundedFailureText(result.result, API_ERROR_TEXT_MAX) ||
          (usageLimit !== undefined
            ? USAGE_LIMIT_ERROR
            : 'Claude rate limit reached. Try again later.')
        : terminalReasonError(
            result.terminal_reason,
            usageLimit !== undefined ? USAGE_LIMIT_ERROR : apiError,
          );
  if (!result.is_error && structured === undefined) return undefined;
  const category =
    authFailed || status === 401
      ? 'missing_credentials'
      : status !== undefined && status !== null
        ? 'provider'
        : result.terminal_reason === 'api_error' || result.terminal_reason === 'blocking_limit'
          ? 'provider'
          : 'unknown';
  return {
    category,
    message:
      listed ??
      structured ??
      (boundedFailureText(result.result, API_ERROR_TEXT_MAX) || 'Claude reported an error.'),
    ...(typeof status === 'number' && { code: status }),
    ...(usageLimit !== undefined && category !== 'missing_credentials' && { usageLimit }),
  };
}
