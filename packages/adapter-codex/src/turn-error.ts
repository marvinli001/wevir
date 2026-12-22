import type { TurnFailedEvent } from '@wevir/runtime-adapter';
import type { TurnError } from './protocol.js';

// 回合失败的归类（R3，docs/architecture/codex-event-mapping.md §6.7）。`turn/completed` 的 `turn.error` 带
// `codexErrorInfo`（v2/CodexErrorInfo.ts：字符串或带 `httpStatusCode` 的对象）与原文。所有 Provider 都经网关
// （ADR-0005 决策 2.2），网关把上游的状态码原样转给 Codex，自己拒绝的请求（缺 Key、连不上上游）带
// `wevir gateway:` 前缀的原文。规则自上而下第一条匹配的生效；`message` 始终是完整原文。样本在
// test-fixtures/app-server/errors/turn-*.json（真实 codex-app-server + 网关 + mock 上游录制）。

/** 网关在 Provider 没有 Key 时的拒绝（model-gateway 的 gateway.ts，401）。 */
const MISSING_KEY = /wevir gateway: Provider .+ 没有(?: API Key|服务账号 JSON)/;

/**
 * 上游以 `response.incomplete` 结束且原因不是 `content_filter`（输出达到上限：Chat 转换的 `finish_reason: length`
 * 也报成 `max_output_tokens`）。rust-v0.163.0 起 Codex 不再当作流断开重试，直接以 `other` 和这句原文结束回合。
 */
const INCOMPLETE_RESPONSE = /^Incomplete response returned, reason: /;

/** 带上游状态码的变体：连接或流的失败、重试用完。 */
const HTTP_VARIANTS = [
  'httpConnectionFailed',
  'responseStreamConnectionFailed',
  'responseStreamDisconnected',
  'responseTooManyFailedAttempts',
] as const;

/**
 * 上游（模型服务）报的错误：鉴权、限流与额度、服务端出错与容量不足、请求不合规、模型不存在、上下文超长、内容策略。
 * rust-v0.165.0 起 `modelNotFound`（上游错误码 `model_not_found`，Codex 不重试、原文是上游的说明）单独报出；
 * `policyCapacityUnavailable`（受策略限制的线路容量不足，与 `serverOverloaded` 同样处理）是 rust-v0.166.0 才有的，
 * 0.167.1 继续按已有容量错误处理。
 */
const PROVIDER_ERRORS = new Set([
  'unauthorized',
  'badRequest',
  'modelNotFound',
  'internalServerError',
  'serverOverloaded',
  'policyCapacityUnavailable',
  'rateLimitExceeded',
  'usageLimitExceeded',
  'contextWindowExceeded',
  'flexUnavailable',
  'apiKeySpendLimitExceeded',
  'projectSpendLimitExceeded',
  'organizationSpendLimitExceeded',
  'gatewaySpendLimitExceeded',
  'bioPolicy',
  'cyberPolicy',
  'misalignmentPolicyViolation',
]);

export interface ClassifiedTurnError {
  category: TurnFailedEvent['category'];
  /** 上游的 HTTP 状态码（`codexErrorInfo` 带的 `httpStatusCode`），没有时省略。 */
  httpStatus?: number;
}

/**
 * - `missing_credentials`：网关说这个 Provider 没有 Key（401，`wevir gateway: Provider … 没有 API Key`）；
 * - `provider`：`codexErrorInfo` 带上游状态码（网关连不上上游时是 502），或是上游报的那几类，或是 `other` 而原文
 *   是上游的 JSON 错误体（Codex 对 400 等直接给出响应体）或不完整响应的说明；
 * - `unknown`：其余（沙箱错误、回滚失败、`other` 的其他原因等）。
 * 401 是 Key 无效，归 `provider`，与 dsh 相同（acp-event-mapping.md §3）。
 */
export function classifyTurnError(error: TurnError | null | undefined): ClassifiedTurnError {
  if (error === null || error === undefined) return { category: 'unknown' };
  const info = error.codexErrorInfo;
  const httpStatus = httpStatusOf(info);
  const withStatus = httpStatus === undefined ? {} : { httpStatus };
  if (MISSING_KEY.test(error.message)) return { category: 'missing_credentials', ...withStatus };
  if (httpStatus !== undefined) return { category: 'provider', httpStatus };
  if (typeof info === 'string') {
    if (PROVIDER_ERRORS.has(info)) return { category: 'provider' };
    if (info === 'other' && isUpstreamErrorBody(error.message)) return { category: 'provider' };
    if (info === 'other' && INCOMPLETE_RESPONSE.test(error.message))
      return { category: 'provider' };
  } else if (isRecord(info) && HTTP_VARIANTS.some((key) => key in info)) {
    return { category: 'provider' };
  }
  return { category: 'unknown' };
}

/**
 * 回合是不是因订阅账号的额度失败（0.119.0 的 `usageLimit`）：`usageLimitExceeded` 总是；ChatGPT 登录的进程（`subscription`）
 * 还有 `rateLimitExceeded` 与对 429 重试用完的 `responseTooManyFailedAttempts`——上游只用最后一次的状态码说明原因，
 * 订阅账号的 429 就是额度到了。经网关的 Provider 的 429 是限流，不算。
 */
export function isUsageLimit(error: TurnError | null | undefined, subscription: boolean): boolean {
  const info = error?.codexErrorInfo;
  if (info === 'usageLimitExceeded') return true;
  if (!subscription) return false;
  if (info === 'rateLimitExceeded') return true;
  const exhausted = isRecord(info) ? info.responseTooManyFailedAttempts : undefined;
  return isRecord(exhausted) && exhausted.httpStatusCode === 429;
}

const RESET_TIME =
  /\btry again at (?:(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2})(?:st|nd|rd|th), (\d{4}) )?(\d{1,2}):(\d{2}) (AM|PM)\./iu;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAY_MS = 86_400_000;

/** Codex rounds down to the minute in its own time zone. Wait through that minute. */
export function codexMessageResetAt(
  message: string,
  failedAt: number,
  timeZone?: string,
): string | undefined {
  const match = RESET_TIME.exec(message);
  if (match === null) return undefined;
  const [, month, day, year, rawHour, rawMinute, meridiem] = match;
  const hour = Number(rawHour);
  const minute = Number(rawMinute);
  if (hour < 1 || hour > 12 || minute > 59) return undefined;
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-GB', {
      ...(timeZone && { timeZone: timeZone.replace(/^:/u, '') }),
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      hourCycle: 'h23',
    });
  } catch {
    return undefined;
  }
  const localAt = (instant: number) => {
    const parts = formatter.formatToParts(instant);
    const value = (key: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find(({ type }) => type === key)?.value);
    return Date.UTC(
      value('year'),
      value('month') - 1,
      value('day'),
      value('hour'),
      value('minute'),
      value('second'),
    );
  };
  const today = new Date(localAt(failedAt));
  const targetDay = day === undefined ? today.getUTCDate() : Number(day);
  const target = Date.UTC(
    year === undefined ? today.getUTCFullYear() : Number(year),
    month === undefined ? today.getUTCMonth() : MONTHS.indexOf(month.toLowerCase()),
    targetDay,
    (hour % 12) + (meridiem?.toUpperCase() === 'PM' ? 12 : 0),
    minute,
  );
  if (new Date(target).getUTCDate() !== targetDay) return undefined;
  // Offsets on either side of a clock change can give two matches. Use the later one.
  const candidates = [target - DAY_MS, target, target + DAY_MS]
    .map((instant) => target - (localAt(instant) - instant))
    .filter((instant) => localAt(instant) === target);
  const reset = Math.max(...candidates) + 60_000;
  return reset > failedAt ? new Date(reset).toISOString() : undefined;
}

function httpStatusOf(info: unknown): number | undefined {
  if (!isRecord(info)) return undefined;
  for (const key of HTTP_VARIANTS) {
    const variant = info[key];
    if (isRecord(variant) && typeof variant.httpStatusCode === 'number') {
      return variant.httpStatusCode;
    }
  }
  return undefined;
}

/** `{"error": {...}}` 或 `{"error": "..."}`：上游（或网关整理过的）错误体。 */
function isUpstreamErrorBody(message: string): boolean {
  const text = message.trim();
  if (!text.startsWith('{')) return false;
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) && (isRecord(parsed.error) || typeof parsed.error === 'string');
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
