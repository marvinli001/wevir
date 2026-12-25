// SPDX-License-Identifier: MIT
// 移植自 pingdotgg/t3code apps/server/src/provider/antigravityAuthSupport.ts（环境、BROWSER 钩子、私有 profile、登录网址的
// 解析、stdout / stderr 上的登录提示）与 Drivers/AntigravitySkills.ts（用户全局 skills 的两个目录）
// 来源提交 ec1313c8f8333292506f05a355bb72d308a455d8；之后的修复取自 a6e2236c4d4ed2f655c42e1766b8c79214ff4075（skills 目录不在时
// 不留悬空链接，运行体留下的空占位目录换成链接）、385851d7fedc645d3ecf6363135c3c8c35c32b2d（钩子核对放宽到 30 s）、
// 12085f0b0c1229198bbcbf47c63135f4931936f6（不传 CHROME_CRASHPAD_PIPE_NAME）
// 78289b253a1248d57201ef14d4927acb95bb7f76：e70183848（#55951，强制文件凭据存储与 SSH_CONNECTION）、
// 65d12d5dd（#59029，保留用户自己的软链）
// 原生 CLI 的私有 app-data-dir 参数参考 6b7027b1f43eebc4c7edf5304236a0775b2d8928（antigravityAuthSupport.ts）。
// Copyright (c) 2026 T3 Tools Inc.
// 修改：Effect 改写成普通 TS；只保留个人 Google 账号登录（oauth-personal），不做 T3 的 API Key、Gemini Enterprise 与
// Vertex（Wevir 不保存这类密钥，AGENTS.md 规则 5）；BROWSER 钩子用 Host 自己的 Node（process.execPath，Electron 里靠
// ELECTRON_RUN_AS_NODE=1）；profile 只有一个（Wevir 一种订阅一个账号），不按实例 ID 分目录；产出 adapter-acp 的
// AcpSpawnSpec 与 AcpProcess 的 stdout / stderr 钩子。
//
// Antigravity 运行体的启动与隔离（docs/architecture/antigravity-event-mapping.md §3）：
// - GEMINI_HOME 指向 `<数据目录>/engines/antigravity/profile`：旧版 1.4.5 用 `AGY_ACP_FORCE_FILE_STORAGE=1` 把凭据存在
//   `antigravity-acp/acp_token.json`，原生 `agy` CLI 用 `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` 存在
//   `antigravity-acp/antigravity-oauth-token` 或 `antigravity-oauth-token-unified`（带 `-session` 标记），均不用系统钥匙串。
// - 环境里的 `GEMINI_API_KEY`、`GOOGLE_*` 等去掉，运行体只用这个 profile 里的登录。
// - 旧版每次启动会解包 PyInstaller：TMPDIR 指向 Wevir 自己的目录，每个进程一个，退出后删掉。
// - 非登录进程带 `SSH_CONNECTION`，让未登录的原生 CLI 立即以 `-32603`（`No browser is available here…`）失败而不开浏览器；
//   一次性登录进程去掉 `SSH_CONNECTION` 等远程标记，并在进程专属 `PATH` 前放捕获小脚本把本机引导页或 OAuth 网址写进临时文件。
//   旧版 1.4.5 用 Python 的 webbrowser 打开登录页，由 `BROWSER` 小脚本把网址带标记写到 stderr（1.1.1 也可能直接写在 stdout 上）。

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AcpSpawnSpec } from '@wevir/adapter-acp';

export const ANTIGRAVITY_AUTH_STDOUT_PREFIX =
  'Open the following link to authenticate the ACP server: ';
export const ANTIGRAVITY_AUTH_BROWSER_MARKER = '__WEVIR_ANTIGRAVITY_AUTH_URL__';
export const ANTIGRAVITY_AUTH_URL_FILE_ENV = 'WEVIR_ANTIGRAVITY_AUTH_URL_FILE';
export const ANTIGRAVITY_LOGIN_NODE_ENV = 'WEVIR_ANTIGRAVITY_LOGIN_NODE';
/** 个人 Google 账号（ACP `authenticate` 的 methodId）。 */
export const ANTIGRAVITY_AUTH_METHOD = 'oauth-personal';

export const ANTIGRAVITY_LEGACY_TOKEN_FILE = 'acp_token.json';
export const ANTIGRAVITY_NATIVE_TOKEN_FILE = 'antigravity-oauth-token';
export const ANTIGRAVITY_UNIFIED_TOKEN_FILE = 'antigravity-oauth-token-unified';
export const ANTIGRAVITY_UNIFIED_SESSION_FILE = 'antigravity-oauth-token-unified-session';
const ANTIGRAVITY_ALL_TOKEN_FILES = [
  ANTIGRAVITY_LEGACY_TOKEN_FILE,
  ANTIGRAVITY_NATIVE_TOKEN_FILE,
  ANTIGRAVITY_UNIFIED_TOKEN_FILE,
  ANTIGRAVITY_UNIFIED_SESSION_FILE,
] as const;
/** 原生 1.5+ CLI 在未登录且无可用浏览器（如带 SSH_CONNECTION）时对 `authenticate` 回的内部错误前缀。 */
const NATIVE_CLI_NO_BROWSER_PREFIX = 'No browser is available here';

const MAX_AUTHORIZATION_URL_LENGTH = 16_384;
const MAX_BROWSER_HELPER_LINE_LENGTH =
  Math.max(ANTIGRAVITY_AUTH_BROWSER_MARKER.length, ANTIGRAVITY_AUTH_STDOUT_PREFIX.length) +
  MAX_AUTHORIZATION_URL_LENGTH +
  2;
const MAX_STDOUT_LINE_BYTES = 16 * 1024 * 1024;
const AUTH_PREFIX_BYTES = new TextEncoder().encode(ANTIGRAVITY_AUTH_STDOUT_PREFIX);
const BROWSER_PREFLIGHT_URL = 'https://example.invalid/wevir-antigravity-browser-preflight';
/** 核对 BROWSER 钩子的时限：机器忙或杀毒软件扫描新进程时，Electron 以 Node 启动要好几秒。 */
export const BROWSER_PREFLIGHT_TIMEOUT_MS = 30_000;

// Python 先按平台的路径分隔符切开 BROWSER 再解析引号：脚本里不能有冒号和分号。EPIPE 也要以 0 退出，否则取消之后
// Python 会退回去开系统浏览器。
const BROWSER_HELPER_SOURCE =
  `process.stderr.on("error",()=>process.exit(0)).write(` +
  `"${ANTIGRAVITY_AUTH_BROWSER_MARKER}"+JSON.stringify(process.argv[1])+"\\n",` +
  `()=>process.exit(0))`;

const REMOVED_ENVIRONMENT_KEYS = new Set([
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'GOOGLE_CLOUD_PROJECT',
  'GOOGLE_CLOUD_LOCATION',
  'GOOGLE_CLOUD_QUOTA_PROJECT',
  'GOOGLE_GENAI_USE_VERTEXAI',
  'GCLOUD_PROJECT',
  'CLOUDSDK_CORE_PROJECT',
  'AGY_ACP_CCPA_PROJECT',
  'AGY_ACP_ENABLE_OAUTH',
  'GEMINI_HOME',
  'AGY_ACP_FORCE_FILE_STORAGE',
  'AGY_CLI_FORCE_FILE_TOKEN_STORAGE',
  'AGY_CLI_DISABLE_AUTO_UPDATE',
  'ANTIGRAVITY_HARNESS_PATH',
  'BROWSER',
  'PYTHONUNBUFFERED',
  'ELECTRON_RUN_AS_NODE',
  'WEVIR_ANTIGRAVITY_AUTH_URL_FILE',
  'WEVIR_ANTIGRAVITY_LOGIN_NODE',
  // 继承来的 Crashpad 管道，原主进程退出后 Electron 以 Node 运行时会往 stderr 报 Crashpad 错误，钩子核对因此失败。
  'CHROME_CRASHPAD_PIPE_NAME',
]);

const SSH_ENVIRONMENT_KEYS = new Set(['SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY']);

const POSIX_BROWSER_CAPTURE_SHIM =
  '#!/bin/sh\n' +
  'for arg in "$@"; do\n' +
  '  case "$arg" in\n' +
  '    http://*|https://*)\n' +
  `      printf '%s\\n' "$arg" > "$${ANTIGRAVITY_AUTH_URL_FILE_ENV}"\n` +
  '      break\n' +
  '      ;;\n' +
  '  esac\n' +
  'done\n' +
  'exit 0\n';

const WINDOWS_BROWSER_CAPTURE_CMD =
  '@set "ELECTRON_RUN_AS_NODE=1"\r\n' +
  `@"%${ANTIGRAVITY_LOGIN_NODE_ENV}%" "%~dp0open-url.cjs" %*\r\n`;

const WINDOWS_BROWSER_CAPTURE_SCRIPT =
  'const url = process.argv\n' +
  '  .slice(2)\n' +
  '  .map((arg) => arg.replace(/^"+|"+$/g, \'\'))\n' +
  '  .find((arg) => /^https?:\\/\\//.test(arg));\n' +
  `const file = process.env.${ANTIGRAVITY_AUTH_URL_FILE_ENV};\n` +
  "if (url !== undefined && file) require('node:fs').writeFileSync(file, url + '\\n');\n";

export interface AntigravityProfile {
  readonly platform: NodeJS.Platform;
  readonly geminiHome: string;
  readonly acpDirectory: string;
  /** 运行体存登录的文件；Wevir 只看它在不在，不读内容。 */
  readonly tokenPath: string;
  /** 每个进程的临时目录的上级（PyInstaller 往里解包）。 */
  readonly tempDirectory: string;
  readonly browserCommand: string;
}

/** 旧版 1.4.5 profile 里登录文件的位置（不建目录、不读内容）。 */
export function antigravityTokenPath(profileDirectory: string): string {
  return path.join(
    path.resolve(profileDirectory),
    'antigravity-acp',
    ANTIGRAVITY_LEGACY_TOKEN_FILE,
  );
}

export interface AntigravityNativeToken {
  readonly name: string;
  readonly path: string;
  readonly unified: boolean;
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const direct = env[name];
  if (direct !== undefined) return direct;
  const upper = name.toUpperCase();
  return Object.entries(env).find(([key]) => key.toUpperCase() === upper)?.[1];
}

async function fileExists(filePath: string): Promise<boolean> {
  return fsp
    .access(filePath)
    .then(() => true)
    .catch(() => false);
}

/** `AGY_UNIFIED_LOGIN` 默认开启；显式关掉时只读 `antigravity-oauth-token`。 */
export function antigravityUnifiedLoginAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return ['', '1', 'true', 'on'].includes(
    (envValue(env, 'AGY_UNIFIED_LOGIN') ?? '').trim().toLowerCase(),
  );
}

/** 原生 `agy` CLI 在当前 profile 里生效的登录文件（1.5.30+ 同时有两份时以 `-session` 标记为准）。 */
export async function resolveAntigravityNativeToken(
  profileDirectory: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<AntigravityNativeToken | undefined> {
  const acpDirectory = path.join(path.resolve(profileDirectory), 'antigravity-acp');
  if (
    antigravityUnifiedLoginAllowed(env) &&
    (await fileExists(path.join(acpDirectory, ANTIGRAVITY_UNIFIED_SESSION_FILE)))
  ) {
    const unifiedPath = path.join(acpDirectory, ANTIGRAVITY_UNIFIED_TOKEN_FILE);
    return (await fileExists(unifiedPath))
      ? { name: ANTIGRAVITY_UNIFIED_TOKEN_FILE, path: unifiedPath, unified: true }
      : undefined;
  }
  const nativePath = path.join(acpDirectory, ANTIGRAVITY_NATIVE_TOKEN_FILE);
  return (await fileExists(nativePath))
    ? { name: ANTIGRAVITY_NATIVE_TOKEN_FILE, path: nativePath, unified: false }
    : undefined;
}

/** 当前运行体形态对应的登录文件在不在（原生 CLI 不读旧版留下的 `acp_token.json`）。 */
export async function hasAntigravityToken(
  profileDirectory: string,
  kind: 'native' | 'legacy',
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  return kind === 'native'
    ? (await resolveAntigravityNativeToken(profileDirectory, env)) !== undefined
    : fileExists(antigravityTokenPath(profileDirectory));
}

/** profile 里是否存在任何新旧运行体的登录文件。 */
export async function hasAnyAntigravityTokenFile(profileDirectory: string): Promise<boolean> {
  const acpDirectory = path.join(path.resolve(profileDirectory), 'antigravity-acp');
  const checks = await Promise.all(
    ANTIGRAVITY_ALL_TOKEN_FILES.map((name) => fileExists(path.join(acpDirectory, name))),
  );
  return checks.some(Boolean);
}

/** 删除 profile 里新旧运行体可能留下的全部登录文件。 */
export async function removeAntigravityTokens(profileDirectory: string): Promise<void> {
  const acpDirectory = path.join(path.resolve(profileDirectory), 'antigravity-acp');
  await Promise.all(
    ANTIGRAVITY_ALL_TOKEN_FILES.map((name) =>
      fsp.rm(path.join(acpDirectory, name), { force: true }).catch(() => {}),
    ),
  );
}

/** ACP 请求失败是否代表未登录或登录已失效（含原生 CLI 无浏览器时的 `-32603`）。 */
export function isAntigravitySignInRequiredError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === -32000) return true;
  if (code !== -32603) return false;
  const message =
    error instanceof Error
      ? error.message
      : typeof (error as { message?: unknown } | null)?.message === 'string'
        ? (error as { message: string }).message
        : '';
  return message.startsWith(NATIVE_CLI_NO_BROWSER_PREFIX);
}

/** `~` 在运行体里展开成的目录。 */
export function resolveAntigravityUserHome(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  home: string = os.homedir(),
): string {
  if (platform === 'win32') {
    if (env.USERPROFILE) return env.USERPROFILE;
    if (env.HOMEDRIVE && env.HOMEPATH) return `${env.HOMEDRIVE}${env.HOMEPATH}`;
    return home;
  }
  return env.HOME || home;
}

/**
 * 运行体在 GEMINI_HOME 下读的两个用户全局 skills 目录：`config/skills`（与 Antigravity IDE、CLI 共用）与
 * `antigravity-cli/skills`（`agy` CLI 装的）。
 */
export function antigravityUserSkillDirectories(geminiHome: string): readonly [string, string] {
  return [
    path.join(geminiHome, 'config', 'skills'),
    path.join(geminiHome, 'antigravity-cli', 'skills'),
  ];
}

function quoteBrowserArgument(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

export function antigravityBaseEnvironment(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // Windows 的环境变量名不分大小写，别名也去掉。
  return Object.fromEntries(
    Object.entries(baseEnv).filter(([key]) => !REMOVED_ENVIRONMENT_KEYS.has(key.toUpperCase())),
  );
}

/** 交给运行体的环境：去掉会盖过 profile 登录的变量，加上 profile、BROWSER 钩子与自己的临时目录。 */
export function antigravityEnvironment(
  profile: AntigravityProfile,
  baseEnv: NodeJS.ProcessEnv,
  runtimeTempDirectory?: string,
): NodeJS.ProcessEnv {
  const tempDirectory = runtimeTempDirectory ?? profile.tempDirectory;
  return {
    ...antigravityBaseEnvironment(baseEnv),
    GEMINI_HOME: profile.geminiHome,
    AGY_ACP_FORCE_FILE_STORAGE: '1',
    // 1.5.30+ 的 CLI 在终端会话里拒绝 `--login`：强制凭据存到 profile 里的文件，登录、聊天与登出都用同一份。
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
    SSH_CONNECTION: baseEnv.SSH_CONNECTION || '127.0.0.1 0 127.0.0.1 0',
    BROWSER: profile.browserCommand,
    PYTHONUNBUFFERED: '1',
    // BROWSER 钩子用的是 Host 自己的可执行文件：Electron 里要以 Node 运行。
    ELECTRON_RUN_AS_NODE: '1',
    ...(profile.platform === 'win32'
      ? { TEMP: tempDirectory, TMP: tempDirectory }
      : { TMPDIR: tempDirectory }),
  };
}

export interface PrepareProfileOptions {
  /** GEMINI_HOME：`<数据目录>/engines/antigravity/profile`。 */
  profileDirectory: string;
  /** 每个进程的临时目录的上级：`<数据目录>/engines/antigravity/tmp`。 */
  tempDirectory: string;
  baseEnv: NodeJS.ProcessEnv;
  /** BROWSER 钩子用的 Node；默认 Host 自己（process.execPath）。 */
  nodeExecutable?: string;
  platform?: NodeJS.Platform;
  nativeCli?: boolean;
  userHome?: string;
  /** 告警出口（skills 链接不上等，不影响启动）。 */
  warn?: (message: string, fields?: Record<string, unknown>) => void;
}

/**
 * 准备私有 profile：核对 BROWSER 钩子真的只把网址写到 stderr（不会开系统浏览器）、建目录（0700）、写 settings.json
 * （登录方式，不含凭据）、把用户 `~/.gemini` 下的两个 skills 目录链进来。不读、不复制 Google 凭据。
 */
export async function prepareAntigravityProfile(
  options: PrepareProfileOptions,
): Promise<AntigravityProfile> {
  const platform = options.platform ?? process.platform;
  const nodeExecutable = options.nodeExecutable ?? process.execPath;
  const helperExecutable =
    platform === 'win32' ? nodeExecutable.replaceAll('\\', '/') : nodeExecutable;
  const browserCommand = [helperExecutable, '-e', BROWSER_HELPER_SOURCE, '--', '%s']
    .map(quoteBrowserArgument)
    .join(' ');
  if (
    browserCommand.includes(platform === 'win32' ? ';' : ':') ||
    /[\r\n\0]/u.test(helperExecutable) ||
    helperExecutable.includes('%s')
  ) {
    throw new Error(
      'The Wevir runtime path cannot be used to suppress Antigravity browser launches.',
    );
  }
  const geminiHome = path.resolve(options.profileDirectory);
  const acpDirectory = path.join(geminiHome, 'antigravity-acp');
  const profile: AntigravityProfile = {
    platform,
    geminiHome,
    acpDirectory,
    tokenPath: path.join(acpDirectory, 'acp_token.json'),
    tempDirectory: path.resolve(options.tempDirectory),
    browserCommand,
  };
  // 每次启动都要多起一个进程（Electron 以 Node 运行约 50–100 ms）：同一个可执行文件验过一次就够了。
  if (!verifiedHelpers.has(helperExecutable)) {
    await verifyBrowserHelper(helperExecutable, antigravityEnvironment(profile, options.baseEnv));
    verifiedHelpers.add(helperExecutable);
  }
  for (const directory of [geminiHome, acpDirectory, profile.tempDirectory]) {
    await fsp.mkdir(directory, { recursive: true, mode: 0o700 });
    if (platform !== 'win32') await fsp.chmod(directory, 0o700);
  }
  const settings = {
    auth: { type: ANTIGRAVITY_AUTH_METHOD },
    ...(options.nativeCli && { agentMode: '', toolPermission: 'strict' }),
  };
  // 登录、刷新与会话可能同时启动，运行体读到的必须是一份完整的权限设置。
  const staged = path.join(acpDirectory, `.settings-${randomUUID()}.json`);
  try {
    await fsp.writeFile(staged, `${JSON.stringify(settings)}\n`, { flag: 'wx', mode: 0o600 });
    await fsp.rename(staged, path.join(acpDirectory, 'settings.json'));
  } finally {
    await fsp.rm(staged, { force: true }).catch(() => {});
  }
  await linkUserSkills(
    geminiHome,
    options.userHome ?? resolveAntigravityUserHome(platform, options.baseEnv),
    platform,
    options.warn,
  );
  return profile;
}

/** 验过的 BROWSER 钩子（可执行文件路径），整个 Host 进程内有效。 */
const verifiedHelpers = new Set<string>();

/** 钩子必须只往 stderr 写一行带标记的网址并以 0 退出，否则运行体可能去开系统浏览器。 */
async function verifyBrowserHelper(executable: string, env: NodeJS.ProcessEnv): Promise<void> {
  const child = spawn(executable, ['-e', BROWSER_HELPER_SOURCE, '--', BROWSER_PREFLIGHT_URL], {
    env,
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = 0;
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.byteLength;
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    if (stderr.length < 4096) stderr += chunk;
  });
  const exitCode = await new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Antigravity browser suppression verification timed out.'));
    }, BROWSER_PREFLIGHT_TIMEOUT_MS);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
  if (
    exitCode !== 0 ||
    stdout !== 0 ||
    stderr !== `${ANTIGRAVITY_AUTH_BROWSER_MARKER}"${BROWSER_PREFLIGHT_URL}"\n`
  ) {
    throw new Error('Antigravity browser suppression could not be verified.');
  }
}

/**
 * 运行体在 GEMINI_HOME 下读用户全局的 skills，而 GEMINI_HOME 是私有 profile：把这两个目录链回用户真正的 `~/.gemini`，
 * 全局 skills 照常加载，MCP 服务、hooks 与凭据仍然隔离。尽力而为：链不上只少了全局 skills；链接位置已有真目录时那是
 * 用户自己的内容，不动；空目录是运行体上次在没有链接时建的占位，换成链接。用户那边没有这个目录（没装 `agy` CLI 时
 * `antigravity-cli/skills` 通常不存在）就不链，以前链过的删掉：悬空的链接会被运行体解析成真实路径交给模型，模型拿它当
 * 工作目录，命令就起不来；运行体建这个目录时也会因悬空链接失败，登录跟着失败。
 */
async function linkUserSkills(
  geminiHome: string,
  userHome: string,
  platform: NodeJS.Platform,
  warn?: PrepareProfileOptions['warn'],
): Promise<void> {
  const links = antigravityUserSkillDirectories(geminiHome);
  const targets = antigravityUserSkillDirectories(path.join(userHome, '.gemini'));
  for (const [index, link] of links.entries()) {
    const target = targets[index] as string;
    try {
      const parent = path.dirname(link);
      const isSymlink = (candidate: string) =>
        fsp.lstat(candidate).then(
          (stats) => stats.isSymbolicLink(),
          () => false,
        );
      // 用户自己把上级目录换成了软链：不动，免得把链接建到别处或删掉用户的链接。
      if ((await isSymlink(parent)) && parent !== geminiHome) continue;
      const present = await fsp.stat(target).then(
        (stats) => stats.isDirectory(),
        () => false,
      );
      // 运行体自己会建这两个目录，而 mkdir 遇到悬空的链接会失败；只删我们自己建的绝对链接，用户的软链留着。
      if (!present) {
        const previous = await fsp.readlink(link).catch(() => undefined);
        if (previous === target) await fsp.rm(link, { force: true });
        continue;
      }
      const existing = await fsp.readlink(link).catch(async (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined;
        // 空目录是运行体在没有链接时启动留下的占位；rmdir 不删非空目录，期间加进去的内容不会丢。
        await fsp.rmdir(link).catch(() => {
          throw error;
        });
        return undefined;
      });
      // 已有链接（指向用户的 skills，或是我们建的）就留着；只有空占位目录会走到这里。
      if (existing !== undefined) continue;
      await fsp.mkdir(parent, { recursive: true });
      await fsp.symlink(target, link, platform === 'win32' ? 'junction' : 'dir');
    } catch (error) {
      warn?.('Antigravity 用户 skills 没有链进 profile', {
        link,
        target,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

export interface AntigravityBrowserCapture {
  readonly binDirectory: string;
  readonly urlFile: string;
}

/**
 * 为一次性登录进程准备浏览器捕获小脚本（macOS 的 `open`、Linux 的 `xdg-open`、Windows 的 `rundll32.cmd`）：原生 `agy` CLI
 * 在 ACP `authenticate` 时忽略 `BROWSER`，直接经 `PATH` 调系统命令打开本机引导页；放进进程专属临时目录的 `bin` 后既能拿到
 * 网址，又不会在 Host 机器上重复打开第二个浏览器标签页。
 */
export async function prepareAntigravityBrowserCapture(
  runtimeTempDirectory: string,
  platform: NodeJS.Platform = process.platform,
): Promise<AntigravityBrowserCapture> {
  const binDirectory = path.join(runtimeTempDirectory, 'bin');
  const urlFile = path.join(runtimeTempDirectory, 'auth-url.txt');
  await fsp.mkdir(binDirectory, { recursive: true, mode: 0o700 });
  if (platform === 'win32') {
    await fsp.writeFile(path.join(binDirectory, 'open-url.cjs'), WINDOWS_BROWSER_CAPTURE_SCRIPT, {
      mode: 0o600,
    });
    await fsp.writeFile(path.join(binDirectory, 'rundll32.cmd'), WINDOWS_BROWSER_CAPTURE_CMD, {
      mode: 0o700,
    });
  } else {
    for (const command of ['open', 'xdg-open']) {
      const target = path.join(binDirectory, command);
      await fsp.writeFile(target, POSIX_BROWSER_CAPTURE_SHIM, { mode: 0o755 });
      await fsp.chmod(target, 0o755);
    }
  }
  return { binDirectory, urlFile };
}

function loginEnvironment(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  capture: AntigravityBrowserCapture | undefined,
  nodeExecutable?: string,
): NodeJS.ProcessEnv {
  const filtered: NodeJS.ProcessEnv = {};
  let pathKey = 'PATH';
  let currentPath = '';
  for (const [key, value] of Object.entries(env)) {
    const upper = key.toUpperCase();
    if (SSH_ENVIRONMENT_KEYS.has(upper)) continue;
    if (upper === 'PATH') {
      pathKey = key;
      currentPath = value ?? '';
      continue;
    }
    filtered[key] = value;
  }
  const delimiter = platform === 'win32' ? ';' : ':';
  filtered[pathKey] =
    capture === undefined
      ? currentPath
      : currentPath === ''
        ? capture.binDirectory
        : `${capture.binDirectory}${delimiter}${currentPath}`;
  if (capture !== undefined) {
    filtered[ANTIGRAVITY_AUTH_URL_FILE_ENV] = capture.urlFile;
    if (platform === 'win32') {
      filtered[ANTIGRAVITY_LOGIN_NODE_ENV] = nodeExecutable ?? process.execPath;
      const pathExt = envValue(filtered, 'PATHEXT');
      if (pathExt !== undefined && !pathExt.toUpperCase().split(';').includes('.CMD')) {
        filtered.PATHEXT = `${pathExt};.CMD`;
      }
    }
  }
  if (
    platform === 'linux' &&
    !envValue(filtered, 'DISPLAY') &&
    !envValue(filtered, 'WAYLAND_DISPLAY')
  ) {
    filtered.DISPLAY = ':0';
  }
  return filtered;
}

/** `agy usage` 忽略 `GEMINI_HOME`、只读 `$HOME/.gemini/antigravity-cli`，用隔离的临时 `HOME` 读当前账号的额度。 */
export function antigravityUsageEnvironment(
  baseEnv: NodeJS.ProcessEnv,
  usageHome: string,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  return {
    ...antigravityBaseEnvironment(baseEnv),
    HOME: usageHome,
    USERPROFILE: usageHome,
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
    AGY_ACP_FORCE_FILE_STORAGE: '1',
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    SSH_CONNECTION: baseEnv.SSH_CONNECTION || '127.0.0.1 0 127.0.0.1 0',
    ...(platform === 'win32' ? { TEMP: usageHome, TMP: usageHome } : { TMPDIR: usageHome }),
  };
}

export interface SpawnSpecInput {
  installation: { executablePath: string; harnessPath: string | null };
  profile: AntigravityProfile;
  /** 进程的 cwd；会话的目录经 ACP `session/new` 的 `cwd` 给出。 */
  cwd: string;
  baseEnv: NodeJS.ProcessEnv;
  /** 这个进程自己的临时目录。 */
  runtimeTempDirectory: string;
  /** 一次性登录进程：去掉 `SSH_CONNECTION`，并把原生 CLI 打开浏览器的命令指到捕获脚本。 */
  allowBrowserLogin?: boolean;
  browserCapture?: AntigravityBrowserCapture;
  nodeExecutable?: string;
}

/** 每个 Antigravity 进程同一套只用订阅登录的启动参数。 */
export function antigravitySpawnSpec(input: SpawnSpecInput): AcpSpawnSpec {
  const { platform } = input.profile;
  const { harnessPath } = input.installation;
  const nativeCli = harnessPath === null;
  const base = {
    ...antigravityEnvironment(input.profile, input.baseEnv, input.runtimeTempDirectory),
    ...(nativeCli
      ? { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }
      : { ANTIGRAVITY_HARNESS_PATH: harnessPath }),
  };
  const env = input.allowBrowserLogin
    ? loginEnvironment(base, platform, input.browserCapture, input.nodeExecutable)
    : base;
  return {
    command: input.installation.executablePath,
    args: nativeCli
      ? ['acp', '--gemini-dir', input.profile.geminiHome, '--app-data-dir', 'antigravity-acp']
      : platform === 'linux'
        ? ['--uid=']
        : [],
    options: {
      cwd: input.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      // POSIX 上自成进程组，回收时连同它留下的工具子进程一起结束（acp-process.ts 的 signal）。
      detached: platform !== 'win32',
      windowsHide: true,
    },
  };
}

export interface AntigravityAuthorizationUrl {
  readonly authorizationUrl: string;
  readonly redirectUri: string;
  readonly state: string;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function isValidLoopbackPort(port: string): boolean {
  if (!/^[1-9][0-9]{0,4}$/u.test(port)) return false;
  const value = Number(port);
  return value >= 1024 && value <= 65_535;
}

/**
 * 只解析公开的登录请求网址（Google 的 OAuth 页且回调落在本机高端口，或原生 `agy` CLI 在本机高端口起的 ACP 引导页），
 * 不碰令牌文件。不合规时返回 undefined。
 */
export function parseAntigravityAuthorizationUrl(
  authorizationUrl: string,
): AntigravityAuthorizationUrl | undefined {
  if (authorizationUrl.length > MAX_AUTHORIZATION_URL_LENGTH || /\s/u.test(authorizationUrl)) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(authorizationUrl);
  } catch {
    return undefined;
  }
  if (url.username !== '' || url.password !== '' || url.hash !== '') {
    return undefined;
  }
  if (
    url.protocol === 'http:' &&
    LOOPBACK_HOSTS.has(url.hostname) &&
    isValidLoopbackPort(url.port) &&
    url.pathname === '/onboarding' &&
    url.searchParams.getAll('acpOnboarding').length === 1 &&
    url.searchParams.get('acpOnboarding') === '1'
  ) {
    return { authorizationUrl, redirectUri: `${url.origin}/`, state: 'acp-onboarding' };
  }
  const state = url.searchParams.get('state');
  const redirectUri = url.searchParams.get('redirect_uri');
  if (
    url.origin !== 'https://accounts.google.com' ||
    (url.pathname !== '/o/oauth2/v2/auth' && url.pathname !== '/o/oauth2/auth') ||
    url.searchParams.getAll('state').length !== 1 ||
    url.searchParams.getAll('redirect_uri').length !== 1 ||
    url.searchParams.getAll('response_type').length !== 1 ||
    url.searchParams.get('response_type') !== 'code' ||
    state === null ||
    state.length === 0 ||
    state.length > 512 ||
    /\s/u.test(state) ||
    redirectUri === null ||
    !/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):[1-9][0-9]{0,4}(?:\/|\/auth\/callback)$/u.test(
      redirectUri,
    )
  ) {
    return undefined;
  }
  if (!isValidLoopbackPort(new URL(redirectUri).port)) return undefined;
  return { authorizationUrl, redirectUri, state };
}

/**
 * stdout 的改写（AcpProcess 的 `transformStdout`）：以登录提示开头的行不是 JSON-RPC，去掉，网址交给 `onUrl`
 * （不合规的网址只丢弃）。其余字节原样按行转发。
 */
export function antigravityStdoutFilter(
  onUrl: (url: AntigravityAuthorizationUrl) => void,
): (stdout: ReadableStream<Uint8Array>) => ReadableStream<Uint8Array> {
  return (stdout) => {
    let pending: Uint8Array[] = [];
    let pendingBytes = 0;
    const finishLine = (): Uint8Array => {
      const line = Buffer.concat(pending, pendingBytes);
      pending = [];
      pendingBytes = 0;
      return line;
    };
    const handleLine = (
      line: Uint8Array,
      controller: TransformStreamDefaultController<Uint8Array>,
    ) => {
      if (!AUTH_PREFIX_BYTES.every((byte, index) => line[index] === byte)) {
        controller.enqueue(line);
        return;
      }
      const message = new TextDecoder().decode(line).replace(/\r?\n$/u, '');
      const parsed = parseAntigravityAuthorizationUrl(
        message.slice(ANTIGRAVITY_AUTH_STDOUT_PREFIX.length),
      );
      if (parsed !== undefined) onUrl(parsed);
    };
    return stdout.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          let offset = 0;
          while (offset < chunk.byteLength) {
            const newline = chunk.indexOf(10, offset);
            const end = newline === -1 ? chunk.byteLength : newline + 1;
            const part = chunk.subarray(offset, end);
            if (pendingBytes + part.byteLength > MAX_STDOUT_LINE_BYTES) {
              controller.error(new Error('Antigravity sent a protocol line that is too large.'));
              return;
            }
            pending.push(part);
            pendingBytes += part.byteLength;
            if (newline !== -1) handleLine(finishLine(), controller);
            offset = end;
          }
        },
        flush(controller) {
          if (pendingBytes > 0) handleLine(finishLine(), controller);
        },
      }),
    );
  };
}

/** stderr 的观察（AcpProcess 的 `onStderr`）：认出 BROWSER 钩子与 1.1.1 原生的登录网址，交给 `onUrl`。不记日志。 */
export function antigravityStderrWatcher(
  onUrl: (url: AntigravityAuthorizationUrl) => void,
): (chunk: string) => void {
  let pending = '';
  const handleLine = (line: string) => {
    const message = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (message.length > MAX_BROWSER_HELPER_LINE_LENGTH) return;
    let url: string | undefined;
    if (message.startsWith(ANTIGRAVITY_AUTH_STDOUT_PREFIX)) {
      url = message.slice(ANTIGRAVITY_AUTH_STDOUT_PREFIX.length);
    } else if (message.startsWith(ANTIGRAVITY_AUTH_BROWSER_MARKER)) {
      try {
        const decoded: unknown = JSON.parse(message.slice(ANTIGRAVITY_AUTH_BROWSER_MARKER.length));
        if (typeof decoded === 'string') url = decoded;
      } catch {
        return;
      }
    }
    if (url === undefined) return;
    const parsed = parseAntigravityAuthorizationUrl(url);
    if (parsed !== undefined) onUrl(parsed);
  };
  return (text) => {
    const lines = `${pending}${text}`.split('\n');
    pending = lines.pop() ?? '';
    if (pending.length > MAX_BROWSER_HELPER_LINE_LENGTH) pending = '';
    for (const line of lines) handleLine(line);
  };
}
