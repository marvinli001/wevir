// 私有 profile、环境与登录网址（profile.ts）：照 T3 的 antigravityAuthSupport 测试挑的情形。

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ANTIGRAVITY_AUTH_BROWSER_MARKER,
  ANTIGRAVITY_AUTH_STDOUT_PREFIX,
  ANTIGRAVITY_AUTH_URL_FILE_ENV,
  ANTIGRAVITY_LEGACY_TOKEN_FILE,
  ANTIGRAVITY_NATIVE_TOKEN_FILE,
  ANTIGRAVITY_UNIFIED_SESSION_FILE,
  ANTIGRAVITY_UNIFIED_TOKEN_FILE,
  type AntigravityProfile,
  antigravityEnvironment,
  antigravitySpawnSpec,
  antigravityStderrWatcher,
  antigravityStdoutFilter,
  BROWSER_PREFLIGHT_TIMEOUT_MS,
  hasAntigravityToken,
  hasAnyAntigravityTokenFile,
  isAntigravitySignInRequiredError,
  parseAntigravityAuthorizationUrl,
  prepareAntigravityBrowserCapture,
  prepareAntigravityProfile,
  removeAntigravityTokens,
  resolveAntigravityNativeToken,
} from './profile.js';
import { removeDir, tempDir } from './test-fixtures/runtime.js';

const VALID =
  'https://accounts.google.com/o/oauth2/v2/auth?response_type=code&client_id=x&state=abc123&redirect_uri=http%3A%2F%2F127.0.0.1%3A43123%2F';

let dir: string;
beforeEach(() => {
  dir = tempDir();
});
afterEach(() => removeDir(dir));

describe('parseAntigravityAuthorizationUrl', () => {
  it('只认 Google 的 OAuth 页（回调在本机高端口）或原生 CLI 本机高端口的 ACP 引导页', () => {
    expect(parseAntigravityAuthorizationUrl(VALID)).toEqual({
      authorizationUrl: VALID,
      redirectUri: 'http://127.0.0.1:43123/',
      state: 'abc123',
    });
    const onboarding =
      'http://127.0.0.1:52134/onboarding?login=true&acpOnboarding=1&useWebSocket=false';
    expect(parseAntigravityAuthorizationUrl(onboarding)).toEqual({
      authorizationUrl: onboarding,
      redirectUri: 'http://127.0.0.1:52134/',
      state: 'acp-onboarding',
    });
    for (const bad of [
      VALID.replace('accounts.google.com', 'evil.example.com'),
      VALID.replace('/o/oauth2/v2/auth', '/other'),
      VALID.replace('response_type=code', 'response_type=token'),
      VALID.replace('127.0.0.1%3A43123', 'example.com%3A43123'),
      VALID.replace('43123', '80'),
      `${VALID}&state=second`,
      `${VALID}#fragment`,
      `${VALID} trailing`,
      onboarding.replace('http://', 'https://'),
      onboarding.replace('127.0.0.1', 'evil.example.com'),
      onboarding.replace('52134', '80'),
      onboarding.replace('/onboarding', '/other'),
      onboarding.replace('acpOnboarding=1', 'acpOnboarding=0'),
      `${onboarding}&acpOnboarding=1`,
      'not a url',
    ]) {
      expect(parseAntigravityAuthorizationUrl(bad)).toBeUndefined();
    }
  });
});

describe('原生与旧版凭据识别、清理与未登录错误分类', () => {
  it('按运行体形态识别登录文件（原生 CLI 忽略旧版 acp_token.json，-session 标记选择 unified），登出一并清理', async () => {
    const profileDir = path.join(dir, 'profile');
    const acpDir = path.join(profileDir, 'antigravity-acp');
    mkdirSync(acpDir, { recursive: true });
    expect(await hasAnyAntigravityTokenFile(profileDir)).toBe(false);

    writeFileSync(path.join(acpDir, ANTIGRAVITY_LEGACY_TOKEN_FILE), '{}');
    expect(await hasAntigravityToken(profileDir, 'legacy', {})).toBe(true);
    expect(await hasAntigravityToken(profileDir, 'native', {})).toBe(false);
    expect(await hasAnyAntigravityTokenFile(profileDir)).toBe(true);

    writeFileSync(path.join(acpDir, ANTIGRAVITY_UNIFIED_TOKEN_FILE), '{}');
    // 只有 unified 文件、没有 -session 标记时不算生效。
    expect(await resolveAntigravityNativeToken(profileDir, {})).toBeUndefined();

    writeFileSync(path.join(acpDir, ANTIGRAVITY_NATIVE_TOKEN_FILE), '{}');
    expect(await resolveAntigravityNativeToken(profileDir, {})).toMatchObject({
      name: ANTIGRAVITY_NATIVE_TOKEN_FILE,
      unified: false,
    });

    writeFileSync(path.join(acpDir, ANTIGRAVITY_UNIFIED_SESSION_FILE), '');
    expect(await resolveAntigravityNativeToken(profileDir, {})).toMatchObject({
      name: ANTIGRAVITY_UNIFIED_TOKEN_FILE,
      unified: true,
    });
    expect(
      await resolveAntigravityNativeToken(profileDir, { AGY_UNIFIED_LOGIN: '0' }),
    ).toMatchObject({
      name: ANTIGRAVITY_NATIVE_TOKEN_FILE,
      unified: false,
    });

    await removeAntigravityTokens(profileDir);
    expect(await hasAnyAntigravityTokenFile(profileDir)).toBe(false);
  });

  it('认出 -32000 与原生 CLI 无浏览器时的 -32603，不误吞其他内部错误', () => {
    expect(isAntigravitySignInRequiredError({ code: -32000, message: 'Auth required' })).toBe(true);
    expect(
      isAntigravitySignInRequiredError(
        Object.assign(
          new Error(
            "No browser is available here (this is a remote (SSH) session, so the browser's sign-in redirect can't reach this machine).",
          ),
          { code: -32603 },
        ),
      ),
    ).toBe(true);
    expect(
      isAntigravitySignInRequiredError(
        Object.assign(new Error('Internal crash'), { code: -32603 }),
      ),
    ).toBe(false);
    expect(isAntigravitySignInRequiredError(new Error('No browser is available here'))).toBe(false);
  });
});

describe('antigravityEnvironment', () => {
  it('去掉会盖过 profile 登录的变量（Windows 的大小写别名也去掉），加上 profile、BROWSER 与自己的临时目录', () => {
    const profile: AntigravityProfile = {
      platform: 'darwin',
      geminiHome: '/data/engines/antigravity/profile',
      acpDirectory: '/data/engines/antigravity/profile/antigravity-acp',
      tokenPath: '/data/engines/antigravity/profile/antigravity-acp/acp_token.json',
      tempDirectory: '/data/engines/antigravity/tmp',
      browserCommand: "'/node' '-e' 'x' '--' '%s'",
    };
    const env = antigravityEnvironment(
      profile,
      {
        PATH: '/usr/bin',
        HOME: '/home/me',
        GEMINI_API_KEY: 'secret',
        google_api_key: 'secret',
        GOOGLE_APPLICATION_CREDENTIALS: '/creds.json',
        GEMINI_HOME: '/home/me/.gemini',
        BROWSER: 'firefox',
        CHROME_CRASHPAD_PIPE_NAME: '\\\\.\\pipe\\crashpad_1_stale',
        TMPDIR: '/tmp',
      },
      '/data/engines/antigravity/tmp/run-1',
    );
    expect(env).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/me',
      GEMINI_HOME: profile.geminiHome,
      AGY_ACP_FORCE_FILE_STORAGE: '1',
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
      SSH_CONNECTION: '127.0.0.1 0 127.0.0.1 0',
      BROWSER: profile.browserCommand,
      PYTHONUNBUFFERED: '1',
      ELECTRON_RUN_AS_NODE: '1',
      TMPDIR: '/data/engines/antigravity/tmp/run-1',
    });
    const spec = antigravitySpawnSpec({
      installation: {
        executablePath: '/rt/agy_acp_server.par',
        harnessPath: '/rt/localharness_external',
      },
      profile: { ...profile, platform: 'linux' },
      cwd: '/data',
      baseEnv: {},
      runtimeTempDirectory: '/t/run-2',
    });
    expect(spec.command).toBe('/rt/agy_acp_server.par');
    expect(spec.args).toEqual(['--uid=']);
    expect(spec.options.env.ANTIGRAVITY_HARNESS_PATH).toBe('/rt/localharness_external');
    expect(spec.options.env.TMPDIR).toBe('/t/run-2');
  });

  it('一次性登录进程去掉 SSH_CONNECTION 等远程标记，把捕获脚本目录排在 PATH 最前，无桌面 Linux 补 DISPLAY', async () => {
    const runTemp = path.join(dir, 'run-login');
    const capture = await prepareAntigravityBrowserCapture(runTemp, 'linux');
    expect(existsSync(path.join(capture.binDirectory, 'open'))).toBe(true);
    expect(existsSync(path.join(capture.binDirectory, 'xdg-open'))).toBe(true);
    const profile: AntigravityProfile = {
      platform: 'linux',
      geminiHome: '/data/engines/antigravity/profile',
      acpDirectory: '/data/engines/antigravity/profile/antigravity-acp',
      tokenPath: '/data/engines/antigravity/profile/antigravity-acp/acp_token.json',
      tempDirectory: '/data/engines/antigravity/tmp',
      browserCommand: "'/node' '-e' 'x' '--' '%s'",
    };
    const spec = antigravitySpawnSpec({
      installation: { executablePath: '/rt/agy', harnessPath: null },
      profile,
      cwd: '/data',
      baseEnv: {
        PATH: '/usr/bin',
        SSH_CONNECTION: '10.0.0.1 1234 10.0.0.2 22',
        SSH_CLIENT: '10.0.0.1 1234 22',
        SSH_TTY: '/dev/pts/1',
      },
      runtimeTempDirectory: runTemp,
      allowBrowserLogin: true,
      browserCapture: capture,
    });
    expect(spec.options.env.SSH_CONNECTION).toBeUndefined();
    expect(spec.options.env.SSH_CLIENT).toBeUndefined();
    expect(spec.options.env.SSH_TTY).toBeUndefined();
    expect(spec.options.env.PATH).toBe(`${capture.binDirectory}:/usr/bin`);
    expect(spec.options.env[ANTIGRAVITY_AUTH_URL_FILE_ENV]).toBe(capture.urlFile);
    expect(spec.options.env.DISPLAY).toBe(':0');
  });

  it('BROWSER 钩子核对给慢机器留 30 s', () => {
    expect(BROWSER_PREFLIGHT_TIMEOUT_MS).toBe(30_000);
  });
});

describe.skipIf(process.platform === 'win32')('prepareAntigravityProfile', () => {
  it('核对 BROWSER 钩子、建 0700 的目录、写不含凭据的 settings.json、把用户的全局 skills 链进来', async () => {
    const userHome = path.join(dir, 'home');
    mkdirSync(path.join(userHome, '.gemini', 'config', 'skills'), { recursive: true });
    mkdirSync(path.join(userHome, '.gemini', 'antigravity-cli', 'skills'), { recursive: true });
    // 链接位置已有非空的真目录：那是用户自己的内容，不动。
    const profileDirectory = path.join(dir, 'profile');
    mkdirSync(path.join(profileDirectory, 'antigravity-cli', 'skills'), { recursive: true });
    writeFileSync(path.join(profileDirectory, 'antigravity-cli', 'skills', 'mine.md'), 'x');
    const warnings: string[] = [];
    const profile = await prepareAntigravityProfile({
      profileDirectory,
      tempDirectory: path.join(dir, 'tmp'),
      baseEnv: { PATH: process.env.PATH, GEMINI_API_KEY: 'secret' },
      userHome,
      warn: (message) => warnings.push(message),
    });
    expect(profile.geminiHome).toBe(profileDirectory);
    expect(profile.browserCommand).toContain(process.execPath);
    for (const directory of [profile.geminiHome, profile.acpDirectory, profile.tempDirectory]) {
      expect(statSync(directory).mode & 0o777).toBe(0o700);
    }
    expect(
      JSON.parse(readFileSync(path.join(profile.acpDirectory, 'settings.json'), 'utf8')),
    ).toEqual({
      auth: { type: 'oauth-personal' },
    });
    expect(readlinkSync(path.join(profileDirectory, 'config', 'skills'))).toBe(
      path.join(userHome, '.gemini', 'config', 'skills'),
    );
    expect(
      readFileSync(path.join(profileDirectory, 'antigravity-cli', 'skills', 'mine.md'), 'utf8'),
    ).toBe('x');
    expect(warnings).toHaveLength(1);
  });

  it('用户没有的 skills 目录不链，以前留下的悬空链接删掉；目录出现后下次启动再链上', async () => {
    const userHome = path.join(dir, 'home');
    const configSkills = path.join(userHome, '.gemini', 'config', 'skills');
    mkdirSync(configSkills, { recursive: true });
    const cliSkills = path.join(userHome, '.gemini', 'antigravity-cli', 'skills');
    const profileDirectory = path.join(dir, 'profile');
    const cliLink = path.join(profileDirectory, 'antigravity-cli', 'skills');
    mkdirSync(path.dirname(cliLink), { recursive: true });
    symlinkSync(cliSkills, cliLink, 'dir');
    const prepare = (warnings: string[]) =>
      prepareAntigravityProfile({
        profileDirectory,
        tempDirectory: path.join(dir, 'tmp'),
        baseEnv: { PATH: process.env.PATH },
        userHome,
        warn: (message) => warnings.push(message),
      });
    const warnings: string[] = [];
    await prepare(warnings);
    expect(readlinkSync(path.join(profileDirectory, 'config', 'skills'))).toBe(configSkills);
    expect(() => lstatSync(cliLink)).toThrow();
    expect(warnings).toEqual([]);

    // 运行体在没有链接时启动，留下空目录占位：用户的目录还不在时不动它。
    mkdirSync(cliLink, { recursive: true });
    await prepare(warnings);
    expect(lstatSync(cliLink).isDirectory()).toBe(true);
    expect(warnings).toEqual([]);

    mkdirSync(cliSkills, { recursive: true });
    await prepare(warnings);
    expect(readlinkSync(cliLink)).toBe(cliSkills);
    expect(existsSync(cliLink)).toBe(true);
    expect(warnings).toEqual([]);

    rmSync(cliLink);
    symlinkSync(path.join(dir, 'elsewhere'), cliLink, 'dir');
    await prepare(warnings);
    // 用户自己建的软链（指向别处）不动，用户目录消失时也不删。
    expect(readlinkSync(cliLink)).toBe(path.join(dir, 'elsewhere'));

    rmSync(cliSkills, { recursive: true });
    await prepare(warnings);
    expect(readlinkSync(cliLink)).toBe(path.join(dir, 'elsewhere'));

    rmSync(cliLink);
    symlinkSync(cliSkills, cliLink, 'dir');
    await prepare(warnings);
    expect(() => lstatSync(cliLink)).toThrow();
    expect(warnings).toEqual([]);
  });

  it('BROWSER 钩子跑不起来时拒绝启动，避免运行体去开系统浏览器', async () => {
    await expect(
      prepareAntigravityProfile({
        profileDirectory: path.join(dir, 'p'),
        tempDirectory: path.join(dir, 't'),
        baseEnv: {},
        nodeExecutable: path.join(dir, 'no-such-node'),
      }),
    ).rejects.toThrow();
    await expect(
      prepareAntigravityProfile({
        profileDirectory: path.join(dir, 'p'),
        tempDirectory: path.join(dir, 't'),
        baseEnv: {},
        nodeExecutable: '/opt/odd:path/node',
      }),
    ).rejects.toThrow(/cannot be used to suppress/);
  });
});

async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
  let text = '';
  const decoder = new TextDecoder();
  for await (const chunk of stream) text += decoder.decode(chunk, { stream: true });
  return text;
}

function streamOf(parts: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part));
      controller.close();
    },
  });
}

describe('stdout / stderr 上的登录网址', () => {
  it('stdout：去掉登录提示行（不是 JSON-RPC），网址交出去，其余按原样转发，跨块的行也认', async () => {
    const urls: string[] = [];
    const filter = antigravityStdoutFilter((url) => urls.push(url.authorizationUrl));
    const json = '{"jsonrpc":"2.0","id":1,"result":{}}\n';
    const output = await readAll(
      filter(
        streamOf([
          json.slice(0, 10),
          `${json.slice(10)}${ANTIGRAVITY_AUTH_STDOUT_PREFIX}${VALID.slice(0, 30)}`,
          `${VALID.slice(30)}\n${json}`,
          `${ANTIGRAVITY_AUTH_STDOUT_PREFIX}https://evil.example.com/\n`,
        ]),
      ),
    );
    expect(output).toBe(`${json}${json}`);
    expect(urls).toEqual([VALID]);
  });

  it('stderr：BROWSER 钩子的标记行与 1.1.1 的原生提示都认，跨块也认，不合规的网址忽略', () => {
    const urls: string[] = [];
    const watch = antigravityStderrWatcher((url) => urls.push(url.authorizationUrl));
    const marker = `${ANTIGRAVITY_AUTH_BROWSER_MARKER}${JSON.stringify(VALID)}`;
    watch(`some log\n${marker.slice(0, 20)}`);
    watch(`${marker.slice(20)}\r\n`);
    watch(`${ANTIGRAVITY_AUTH_STDOUT_PREFIX}${VALID}\n`);
    watch(`${ANTIGRAVITY_AUTH_BROWSER_MARKER}"https://evil.example.com/"\n`);
    expect(urls).toEqual([VALID, VALID]);
  });
});
