// SPDX-License-Identifier: MIT
// 移植自 pingdotgg/t3code apps/server/src/provider/antigravityUsageLimits.ts（`makeAntigravityUsageProbe`、
// `antigravityUsageOutputToLimits`、`summaryWindows`、`modelWindows`、`quotaWindow`）
// 来源提交 ec1313c8f8333292506f05a355bb72d308a455d8；双端点合并照 340ee237bf6f691634b91e21c1211570377ba678，计量端点优先照
// 047d492736ef7ad6c46250b52afafbd0b731f32f；Carbon 额度照 e8d3075e4862c5d7909816821221efe57e217cf7；原生 `agy usage --json`
// 隔离临时 HOME 读额度与邮箱照 78289b253a1248d57201ef14d4927acb95bb7f76
// 托管账号无额度读数照 5d2e69c174195d07530317899de7db0fa9b7650f。
// Copyright (c) 2026 T3 Tools Inc.
// 修改：改写成不依赖 `effect` 的普通 TS，输出 Wevir 的 `rateLimits`（0.45.0 的额度名 `scope`，窗口名由界面按长度说）；原生
// `agy` CLI（1.5.22+）复制当前生效的 `antigravity-oauth-token*` 到临时 `HOME` 跑 `agy --log-file <file> usage --json`，旧版
// 1.4.5 仍读 `antigravity-acp/acp_token.json` 调 Cloud Code 接口；只有个人 Google 账号这一种登录（Wevir 只做这种）。
//
// Antigravity 的用量（antigravity-event-mapping.md §2、§6）：
// - 原生 `agy` CLI（1.5.22+）：`antigravity-oauth-token*` 不含 OAuth client_secret，且 `agy usage` 忽略 `GEMINI_HOME`、只读
//   `$HOME/.gemini/antigravity-cli/`，因此每次在 Wevir 临时目录下建一次性 `usage-*` 作为 `HOME` 调 `agy usage --json`。
// - 旧版 1.4.5：Wevir 私有 profile 里的登录文件（`antigravity-acp/acp_token.json`）带 OAuth 的 client 与 refresh token。这里只读它、
//   不写：用 refresh token 换一个只在内存里的 access token（快过期时再换），再调 Cloud Code 的 `retrieveUserQuotaSummary`，没有时退回
//   `fetchAvailableModels`。
//
// 2026-10-20 补 Gemini 4 Argon：付费 AI Pro 的 Argon 有单独的每周额度（`gemini-argon-…` 桶，组名 “Gemini 4 Argon”），只在
// `retrieveUserQuotaSummary` 里有，Cloud Code 只给 2.16 以上的客户端版本，所以 User-Agent 报 `ANTIGRAVITY_HUB_VERSION`；
// Ultra 的 Argon 算在 Gemini 那份里，不另报。2026-11 补 Gemini 4 Carbon：同样有单独的额度（`gemini-carbon-…` 桶）。

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fsp from 'node:fs/promises';
import path from 'node:path';
import { type AccountRateLimitWindow, accountRateLimits, isoTime } from '@wevir/runtime-adapter';
import type { AntigravityExecutable } from './installation.js';
import {
  ANTIGRAVITY_UNIFIED_SESSION_FILE,
  antigravityUsageEnvironment,
  resolveAntigravityNativeToken,
} from './profile.js';
import { compareAntigravityVersions } from './release.js';

/** 运行体给个人账号计量用的是 daily 端点，所以它排第一、它读到的窗口优先；prod 只补 daily 没有的额度。 */
const ENDPOINTS = [
  'https://daily-cloudcode-pa.googleapis.com',
  'https://cloudcode-pa.googleapis.com',
];
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
/** 第一个提供 `agy usage` 子命令的原生 CLI 版本。 */
export const ANTIGRAVITY_USAGE_MIN_VERSION = '1.5.22';
/** 每个请求的时限（T3：10 s），整次读取 30 s。 */
export const REQUEST_TIMEOUT_MS = 10_000;
export const PROBE_TIMEOUT_MS = 30_000;
const MAX_USAGE_STDOUT_BYTES = 256 * 1024;
const MAX_USAGE_STDERR_BYTES = 16 * 1024;
/** access token 剩不到这么久就重新换（T3：60 s）。 */
const TOKEN_MARGIN_MS = 60_000;
/** User-Agent 里报的 Antigravity 版本：低于 2.16 时 Cloud Code 不给 Argon 那组额度（2026-10-20 核对本机 2.24.0）。 */
export const ANTIGRAVITY_HUB_VERSION = '2.24.0';
/** Argon 的额度名。 */
export const ARGON_SCOPE = 'Gemini 4 Argon';
/** Carbon 的额度名。 */
export const CARBON_SCOPE = 'Gemini 4 Carbon';
const FIVE_HOURS = 5 * 60;
const ONE_WEEK = 7 * 24 * 60;

interface TokenFile {
  client_id: string;
  client_secret: string;
  refresh_token: string;
  project_id?: string;
}

interface Quota {
  remainingFraction?: unknown;
  resetTime?: unknown;
}

function parseTokenFile(text: string): TokenFile {
  const value = JSON.parse(text) as Record<string, unknown> | null;
  const field = (name: string) => {
    const entry = value?.[name];
    if (typeof entry !== 'string' || entry === '') {
      throw new Error(`the Antigravity sign-in file has no ${name}`);
    }
    return entry;
  };
  const project = value?.project_id;
  return {
    client_id: field('client_id'),
    client_secret: field('client_secret'),
    refresh_token: field('refresh_token'),
    ...(typeof project === 'string' && project !== '' && { project_id: project }),
  };
}

/** 一份额度 → 窗口（T3 的 `quotaWindow`）：用量是 1 减剩余的比例。没有剩余比例时 undefined。 */
function quotaWindow(
  quota: Quota,
  scope: string,
  windowMinutes?: number,
): AccountRateLimitWindow | undefined {
  const remaining = quota.remainingFraction;
  if (typeof remaining !== 'number' || !Number.isFinite(remaining)) return undefined;
  const resetsAt = typeof quota.resetTime === 'string' ? isoTime(quota.resetTime) : undefined;
  return {
    usedPercent: (1 - Math.max(0, Math.min(1, remaining))) * 100,
    scope,
    ...(windowMinutes !== undefined && { windowMinutes }),
    ...(resetsAt !== undefined && { resetsAt }),
  };
}

interface Bucket extends Quota {
  bucketId?: unknown;
  window?: unknown;
  displayName?: unknown;
  disabled?: unknown;
}

/**
 * `retrieveUserQuotaSummary` → 窗口（T3 的 `summaryWindows`）：`gemini-argon` 开头的桶（或组名带 Argon）是 Argon 单独的那份，
 * `gemini-carbon` 开头的（或组名带 Carbon）是 Carbon 单独的那份，别的 `gemini-` 开头的桶是 Gemini，`3p-` 开头的是 Claude 与 GPT 共用的那份，别的用组名或桶 ID。`5h` / `weekly` 给窗口长度，
 * 别的窗口把桶名接在额度名后面。停用的桶不报；额度名与长度都相同的几个桶（Argon 有过两个每周的桶）只留用得最多的。
 */
export function summaryWindows(summary: unknown): AccountRateLimitWindow[] {
  const value = summary as {
    groups?: { displayName?: unknown; buckets?: Bucket[] }[];
    buckets?: Bucket[];
  } | null;
  const groups = value?.groups?.some((group) => (group.buckets?.length ?? 0) > 0)
    ? value.groups
    : [{ buckets: value?.buckets }];
  const windows = new Map<string, AccountRateLimitWindow>();
  for (const group of groups ?? []) {
    for (const bucket of group.buckets ?? []) {
      if (
        typeof bucket.bucketId !== 'string' ||
        bucket.bucketId === '' ||
        bucket.disabled === true
      ) {
        continue;
      }
      const groupName = typeof group.displayName === 'string' ? group.displayName.trim() : '';
      const family =
        bucket.bucketId.startsWith('gemini-argon') || /\bargon\b/i.test(groupName)
          ? ARGON_SCOPE
          : bucket.bucketId.startsWith('gemini-carbon') || /\bcarbon\b/i.test(groupName)
            ? CARBON_SCOPE
            : bucket.bucketId.startsWith('gemini-')
              ? 'Gemini'
              : bucket.bucketId.startsWith('3p-')
                ? 'Claude & GPT'
                : groupName || bucket.bucketId;
      const minutes =
        bucket.window === '5h' ? FIVE_HOURS : bucket.window === 'weekly' ? ONE_WEEK : undefined;
      const bucketName = typeof bucket.displayName === 'string' ? bucket.displayName.trim() : '';
      const scope =
        minutes === undefined && bucketName !== '' ? `${family} · ${bucketName}` : family;
      const window = quotaWindow(bucket, scope, minutes);
      if (window === undefined) continue;
      const key = minutes === undefined ? `bucket:${bucket.bucketId}` : `${scope}\0${minutes}`;
      const previous = windows.get(key);
      if (previous === undefined || window.usedPercent > previous.usedPercent) {
        windows.set(key, window);
      }
    }
  }
  return [...windows.values()];
}

/**
 * `fetchAvailableModels` → 窗口（T3 的 `modelWindows`，老账号）：按模型的家族（Gemini、Gemini 4 Argon、Claude、GPT）合并，同一
 * 家族取用得最多的那个模型；`quotaInfo` 没有长度，`weeklyQuotaInfo` 是每周。
 */
export function modelWindows(response: unknown): AccountRateLimitWindow[] {
  const models = (response as { models?: Record<string, unknown> } | null)?.models;
  if (typeof models !== 'object' || models === null) return [];
  const windows = new Map<string, AccountRateLimitWindow>();
  for (const [modelId, raw] of Object.entries(models)) {
    const model = raw as { modelProvider?: unknown; quotaInfo?: Quota; weeklyQuotaInfo?: Quota };
    const family = /^gemini-[\d.]+-argon\b/.test(modelId)
      ? ARGON_SCOPE
      : model.modelProvider === 'MODEL_PROVIDER_GOOGLE' || modelId.startsWith('gemini-')
        ? 'Gemini'
        : model.modelProvider === 'MODEL_PROVIDER_ANTHROPIC' || modelId.startsWith('claude-')
          ? 'Claude'
          : model.modelProvider === 'MODEL_PROVIDER_OPENAI' || modelId.startsWith('gpt-')
            ? 'GPT'
            : undefined;
    if (family === undefined) continue;
    for (const [suffix, quota, minutes] of [
      ['quota', model.quotaInfo, undefined],
      ['weekly', model.weeklyQuotaInfo, ONE_WEEK],
    ] as const) {
      if (quota === undefined || quota === null) continue;
      const window = quotaWindow(quota, family, minutes);
      if (window === undefined) continue;
      const id = `${family}-${suffix}`;
      const previous = windows.get(id);
      if (previous === undefined || window.usedPercent > previous.usedPercent) {
        windows.set(id, window);
      }
    }
  }
  return [...windows.values()];
}

interface CliUsageBucket {
  id?: unknown;
  name?: unknown;
  window?: unknown;
  remaining_fraction?: unknown;
  reset_time?: unknown;
  disabled?: unknown;
}

interface CliUsageGroup {
  description?: unknown;
  name?: unknown;
  buckets?: CliUsageBucket[];
}

function normalizeCliGroupName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/^(gemini|claude and gpt)\s+models$/iu, '$1');
  if (/^claude and gpt$/iu.test(trimmed)) return 'Claude & GPT';
  if (/^gemini$/iu.test(trimmed)) return 'Gemini';
  return trimmed;
}

/**
 * 原生 `agy usage --json`（1.5.22+）输出 → 窗口（T3 的 `antigravityUsageOutputToLimits` 映射到 Wevir 的 `summaryWindows`）：
 * 未启用过的桶 `reset_time` 报 Unix 纪元（`1970-01-01T00:00:00Z`），不写入 `resetsAt`。托管账号明确不提供读数时返回空数组，其他空结果或失败返回 undefined。
 */
export function cliUsageWindows(stdout: string): AccountRateLimitWindow[] | undefined {
  let parsed: {
    status?: unknown;
    command?: { name?: unknown; data?: { groups?: unknown } };
  } | null;
  try {
    parsed = JSON.parse(stdout.trim()) as typeof parsed;
  } catch {
    return undefined;
  }
  const groups = parsed?.command?.data?.groups;
  if (parsed?.status !== 'SUCCESS' || parsed.command?.name !== 'usage' || !Array.isArray(groups)) {
    return undefined;
  }
  const entries = groups as CliUsageGroup[];
  if (
    entries.every((group) => Array.isArray(group?.buckets) && group.buckets.length === 0) &&
    entries.some(
      (group) =>
        typeof group.description === 'string' &&
        /contact your administrator for usage details/i.test(group.description),
    )
  )
    return [];
  const windows = summaryWindows({
    groups: entries.map((group) => ({
      displayName: normalizeCliGroupName(group?.name),
      buckets: Array.isArray(group?.buckets)
        ? group.buckets.map((bucket) => {
            const reset =
              typeof bucket?.reset_time === 'string' && Date.parse(bucket.reset_time) > 0
                ? bucket.reset_time
                : undefined;
            return {
              bucketId: bucket?.id,
              displayName: bucket?.name,
              window: bucket?.window,
              remainingFraction: bucket?.remaining_fraction,
              ...(reset !== undefined && { resetTime: reset }),
              ...(bucket?.disabled === true && { disabled: true }),
            };
          })
        : [],
    })),
  });
  return windows.length ? windows : undefined;
}

export interface AntigravityUsageNativeOptions {
  profileDirectory: string;
  tempDirectory: string;
  env: NodeJS.ProcessEnv;
  resolveExecutable: () => Promise<AntigravityExecutable | undefined>;
  prepareTemp?: () => Promise<void>;
}

export type AntigravityUsageRead =
  /** `rateLimits` 省略：没有登录文件，或当前运行体版本不提供额度。 */
  | { ok: true; rateLimits?: ReturnType<typeof accountRateLimits>; email?: string }
  /** 读失败了（调用方留着上一次的值）。 */
  | { ok: false };

export interface AntigravityUsageOptions {
  /** 旧版 1.4.5 profile 里登录文件的位置（`antigravityTokenPath`）。 */
  tokenPath: string;
  /** 原生 `agy` CLI 走 `agy usage --json` 时的上下文；旧版运行体仍退回 `tokenPath` 走 Cloud Code 接口。 */
  native?: AntigravityUsageNativeOptions;
  fetch?: typeof fetch;
  readFile?: (file: string) => Promise<string>;
  now?: () => number;
}

/** 读 Antigravity 的额度；access token 只在内存里，按登录文件的内容缓存。 */
export class AntigravityUsage {
  readonly #options: AntigravityUsageOptions;
  #cached: { fingerprint: string; accessToken: string; expiresAt: number } | undefined;
  /** 每次 `clear` 加一：清掉之前开始的读取换到的令牌不再缓存（T3 的 generation）。 */
  #generation = 0;
  readonly #controllers = new Set<AbortController>();

  constructor(options: AntigravityUsageOptions) {
    this.#options = options;
  }

  /** 登出、换账号或销毁：丢掉缓存的 access token，并中断进行中的探测。 */
  clear(): void {
    this.#cached = undefined;
    this.#generation++;
    for (const controller of this.#controllers) controller.abort();
    this.#controllers.clear();
  }

  /** 读一次额度。不抛错；令牌不进任何消息。 */
  async read(): Promise<AntigravityUsageRead> {
    const controller = new AbortController();
    this.#controllers.add(controller);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]);
    try {
      if (this.#options.native !== undefined) {
        const executable = await this.#options.native.resolveExecutable();
        if (executable === undefined) return { ok: true };
        if (executable.kind === 'native') {
          return await this.#readNative(this.#options.native, executable, signal);
        }
      }
      return await this.#readLegacy(signal);
    } finally {
      this.#controllers.delete(controller);
    }
  }

  async #readNative(
    native: AntigravityUsageNativeOptions,
    executable: AntigravityExecutable,
    signal: AbortSignal,
  ): Promise<AntigravityUsageRead> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const active = await resolveAntigravityNativeToken(native.profileDirectory, native.env);
      if (active === undefined) return { ok: true };
      let tokenText: string;
      try {
        tokenText = await fsp.readFile(active.path, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true };
        return { ok: false };
      }
      const storedEmail = parseNativeTokenEmail(tokenText);
      if (
        executable.version !== null &&
        compareAntigravityVersions(executable.version, ANTIGRAVITY_USAGE_MIN_VERSION) < 0
      ) {
        return { ok: true, ...(storedEmail !== undefined && { email: storedEmail }) };
      }
      const fingerprint = sha256Hex(tokenText);
      let usageHome: string | undefined;
      try {
        await native.prepareTemp?.();
        await fsp.mkdir(native.tempDirectory, { recursive: true, mode: 0o700 });
        usageHome = await fsp.mkdtemp(path.join(native.tempDirectory, 'usage-'));
        const cliDirectory = path.join(usageHome, '.gemini', 'antigravity-cli');
        await fsp.mkdir(cliDirectory, { recursive: true, mode: 0o700 });
        await fsp.writeFile(path.join(cliDirectory, active.name), tokenText, { mode: 0o600 });
        if (active.unified) {
          await fsp.writeFile(path.join(cliDirectory, ANTIGRAVITY_UNIFIED_SESSION_FILE), '', {
            mode: 0o600,
          });
        }
        const logFile = path.join(usageHome, 'usage.log');
        const { stdout, stderr, exitCode } = await runCliUsageProcess(
          executable.executablePath,
          ['--log-file', logFile, 'usage', '--json'],
          usageHome,
          antigravityUsageEnvironment(native.env, usageHome),
          signal,
        );
        const current = await resolveAntigravityNativeToken(native.profileDirectory, native.env);
        const currentText =
          current?.name === active.name
            ? await fsp.readFile(current.path, 'utf8').catch(() => undefined)
            : undefined;
        if (currentText === undefined || sha256Hex(currentText) !== fingerprint) {
          if (attempt === 0) continue;
          return { ok: false };
        }
        if (exitCode === 0) {
          const windows = cliUsageWindows(stdout);
          if (windows === undefined) return { ok: false };
          const logText = await readPrefixText(logFile, MAX_USAGE_STDOUT_BYTES);
          const logEmail = logText?.match(
            /server_oauth\.go:\d+\] applyAuthResult: email=([^,\s@]+@[^,\s@]+), authMethod=/u,
          )?.[1];
          const email = logEmail ?? storedEmail;
          return {
            ok: true,
            rateLimits: accountRateLimits(windows),
            ...(email !== undefined && { email }),
          };
        }
        if (/please sign in/iu.test(stderr)) return { ok: true };
        if (/unexpected argument "usage"/u.test(stderr)) {
          return { ok: true, ...(storedEmail !== undefined && { email: storedEmail }) };
        }
        return { ok: false };
      } catch {
        return { ok: false };
      } finally {
        if (usageHome !== undefined) {
          await fsp.rm(usageHome, { recursive: true, force: true }).catch(() => {});
        }
      }
    }
    return { ok: false };
  }

  async #readLegacy(signal: AbortSignal): Promise<AntigravityUsageRead> {
    let text: string;
    try {
      text = await (this.#options.readFile ?? ((file) => fsp.readFile(file, 'utf8')))(
        this.#options.tokenPath,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.#cached = undefined;
        return { ok: true };
      }
      return { ok: false };
    }
    try {
      const token = parseTokenFile(text);
      const accessToken = await this.#accessToken(token, signal);
      const body = JSON.stringify(
        token.project_id !== undefined ? { project: token.project_id } : {},
      );
      const summary = await this.#fetchWindows(
        'retrieveUserQuotaSummary',
        accessToken,
        body,
        signal,
        summaryWindows,
      );
      const windows =
        summary.length > 0
          ? summary
          : await this.#fetchWindows(
              'fetchAvailableModels',
              accessToken,
              body,
              signal,
              modelWindows,
            );
      // 两个接口都没给能用的额度：T3 当作读失败，留着上一次的。
      if (windows.length === 0) return { ok: false };
      return { ok: true, rateLimits: accountRateLimits(windows) };
    } catch {
      return { ok: false };
    }
  }

  async #accessToken(token: TokenFile, signal: AbortSignal): Promise<string> {
    const fingerprint = createHash('sha256')
      .update(`${token.client_id}\0${token.refresh_token}\0${token.project_id ?? ''}`)
      .digest('hex');
    const now = (this.#options.now ?? Date.now)();
    const cached = this.#cached;
    if (cached?.fingerprint === fingerprint && cached.expiresAt > now + TOKEN_MARGIN_MS) {
      return cached.accessToken;
    }
    this.#cached = undefined;
    const generation = this.#generation;
    const refreshed = (await this.#request(GOOGLE_TOKEN_URL, signal, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: token.client_id,
        client_secret: token.client_secret,
        refresh_token: token.refresh_token,
        grant_type: 'refresh_token',
      }).toString(),
    })) as { access_token?: unknown; expires_in?: unknown } | null;
    const accessToken = refreshed?.access_token;
    const expiresIn = refreshed?.expires_in;
    if (typeof accessToken !== 'string' || accessToken === '') {
      throw new Error('Google returned no access token');
    }
    if (typeof expiresIn !== 'number' || !(expiresIn > 0)) {
      throw new Error('Google returned no token lifetime');
    }
    if (generation === this.#generation) {
      this.#cached = { fingerprint, accessToken, expiresAt: now + expiresIn * 1000 };
    }
    return accessToken;
  }

  /** 并行读两个端点；同一额度窗口按 `ENDPOINTS` 的顺序取先读到的，单个端点失败不影响另一个。 */
  async #fetchWindows(
    operation: string,
    accessToken: string,
    body: string,
    signal: AbortSignal,
    parse: (response: unknown) => AccountRateLimitWindow[],
  ): Promise<AccountRateLimitWindow[]> {
    const responses = await Promise.all(
      ENDPOINTS.map(async (endpoint) => {
        try {
          return parse(
            await this.#request(`${endpoint}/v1internal:${operation}`, signal, {
              headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
                'User-Agent': `antigravity/hub/${ANTIGRAVITY_HUB_VERSION} (aidev_client; os_type=${process.platform}; arch=${process.arch}; cl=963137146)`,
              },
              body,
            }),
          );
        } catch {
          return [];
        }
      }),
    );
    const windows = new Map<string, AccountRateLimitWindow>();
    for (const window of responses.flat()) {
      const key = `${window.scope}\0${window.windowMinutes ?? ''}`;
      if (!windows.has(key)) windows.set(key, window);
    }
    return [...windows.values()];
  }

  /** POST，不跟随重定向（T3 的 MANUAL_REDIRECT），非 2xx 当失败。 */
  async #request(
    url: string,
    signal: AbortSignal,
    init: { headers: Record<string, string>; body: string },
  ): Promise<unknown> {
    const response = await (this.#options.fetch ?? fetch)(url, {
      method: 'POST',
      redirect: 'manual',
      headers: init.headers,
      body: init.body,
      signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function parseNativeTokenEmail(text: string): string | undefined {
  try {
    const email = (JSON.parse(text) as { id_token_email?: unknown } | null)?.id_token_email;
    const trimmed = typeof email === 'string' ? email.trim() : '';
    return trimmed !== '' ? trimmed : undefined;
  } catch {
    return undefined;
  }
}

async function readPrefixText(filePath: string, maxBytes: number): Promise<string | undefined> {
  let handle: fsp.FileHandle | undefined;
  try {
    handle = await fsp.open(filePath, 'r');
    const buffer = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function runCliUsageProcess(
  executablePath: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
  if (signal.aborted) throw signal.reason ?? new Error('aborted');
  const useCmdShell = process.platform === 'win32' && /\.(?:cmd|bat)$/iu.test(executablePath);
  const child = spawn(executablePath, args, {
    cwd,
    env,
    shell: useCmdShell,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stdoutChunks: Buffer[] = [];
  let stdoutBytes = 0;
  const stderrChunks: Buffer[] = [];
  let stderrBytes = 0;
  child.stdout.on('data', (chunk: Buffer) => {
    if (stdoutBytes >= MAX_USAGE_STDOUT_BYTES) return;
    const slice = chunk.subarray(0, MAX_USAGE_STDOUT_BYTES - stdoutBytes);
    stdoutChunks.push(slice);
    stdoutBytes += slice.byteLength;
  });
  child.stderr.on('data', (chunk: Buffer) => {
    if (stderrBytes >= MAX_USAGE_STDERR_BYTES) return;
    const slice = chunk.subarray(0, MAX_USAGE_STDERR_BYTES - stderrBytes);
    stderrChunks.push(slice);
    stderrBytes += slice.byteLength;
  });
  return await new Promise((resolve, reject) => {
    const onAbort = () => {
      child.kill('SIGKILL');
      reject(signal.reason ?? new Error('Antigravity usage probe aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    child.once('error', (error) => {
      signal.removeEventListener('abort', onAbort);
      reject(error);
    });
    child.once('close', (code) => {
      signal.removeEventListener('abort', onAbort);
      resolve({
        stdout: Buffer.concat(stdoutChunks, stdoutBytes).toString('utf8'),
        stderr: Buffer.concat(stderrChunks, stderrBytes).toString('utf8'),
        exitCode: code,
      });
    });
  });
}
