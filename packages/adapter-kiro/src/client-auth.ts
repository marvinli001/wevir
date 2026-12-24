// 协议参考：kirodotdev/KiroCrew docs/system-specs/modules/kas-auth.md、src/kiro_crew/auth/
// 4ab30ac95bb8ae2b4e31d64995aa1a1583fb5601（Apache-2.0）。
import { setTimeout as delay } from 'node:timers/promises';
import { AdapterError } from '@wevir/runtime-adapter';
import { type KiroLoginFlow, type KiroLoginOption, LOGIN_TIMEOUT_MS } from './login.js';
import { record } from './models.js';

const OIDC = 'https://oidc.us-east-1.amazonaws.com';
const SOCIAL = 'https://prod.us-east-1.auth.desktop.kiro.dev';
const BUILDER_PROFILE = 'arn:aws:codewhisperer:us-east-1:638616132270:profile/AAAACCCCXXXX';
const SOCIAL_CLIENT = 'Kiro-CLI';
const SECRET = 'kiro:credentials';
// V3 不接受距到期不足三分钟的令牌。
const REFRESH_MARGIN = 4 * 60_000;

export const KIRO_GET_TOKEN = '_kiro/auth/getAccessToken';

export interface KiroSecretStore {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<boolean>;
}

interface Registration {
  clientId: string;
  clientSecret: string;
}

interface Credentials {
  provider: 'BuilderId' | 'Google' | 'Github';
  profileArn: string;
  accessToken: string;
  expiresAt: number;
  refreshToken: string;
  registration?: Registration;
}

class AuthError extends Error {}

function required(value: unknown): string {
  if (typeof value !== 'string' || !value.trim())
    throw new AuthError('Incomplete Kiro sign-in response.');
  return value;
}

function positive(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new AuthError('Invalid Kiro sign-in expiry.');
  }
  return value;
}

function registration(data: Record<string, unknown>): Registration {
  return { clientId: required(data.clientId), clientSecret: required(data.clientSecret) };
}

function parseCredentials(raw: string): Credentials {
  try {
    const data = record(JSON.parse(raw));
    const provider = data?.provider;
    if (!data || (provider !== 'BuilderId' && provider !== 'Google' && provider !== 'Github')) {
      throw new Error();
    }
    return {
      provider,
      profileArn: required(data.profileArn),
      accessToken: required(data.accessToken),
      expiresAt: positive(data.expiresAt),
      refreshToken: required(data.refreshToken),
      ...(provider === 'BuilderId' && {
        registration: registration(record(data.registration) ?? {}),
      }),
    };
  } catch {
    // JSON.parse 的错误可能含原始凭据片段。
    throw new AuthError('Invalid saved Kiro credentials. Sign in again.');
  }
}

async function post(url: string, body: object, signal: AbortSignal) {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': url.startsWith(SOCIAL) ? SOCIAL_CLIENT : 'Wevir',
      },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
    const data = record(await response.json().catch(() => undefined)) ?? {};
    return { data, ok: response.ok, status: response.status };
  } catch {
    throw new AuthError('Could not reach Kiro sign-in. Check the network and retry.');
  }
}

function checked(result: Awaited<ReturnType<typeof post>>) {
  if (!result.ok) throw new AuthError(`Kiro sign-in failed (HTTP ${result.status}).`);
  return result.data;
}

function tokens(data: Record<string, unknown>, now: number, previous?: Credentials) {
  const ttl = positive(data.expiresIn ?? 3600) * 1000;
  if (ttl <= REFRESH_MARGIN || ttl > 2_147_483_647)
    throw new AuthError('Invalid Kiro token lifetime.');
  return {
    accessToken: required(data.accessToken),
    refreshToken: required(data.refreshToken ?? previous?.refreshToken),
    expiresAt: now + ttl,
  };
}

async function authorize(option: KiroLoginOption, signal: AbortSignal) {
  const provider =
    option === 'builder-id' ? 'BuilderId' : option === 'google' ? 'Google' : 'Github';
  let client: Registration | undefined;
  if (provider === 'BuilderId') {
    client = registration(
      checked(
        await post(
          `${OIDC}/client/register`,
          {
            clientName: 'Wevir',
            clientType: 'public',
            scopes: [
              'codewhisperer:completions',
              'codewhisperer:analysis',
              'codewhisperer:conversations',
            ],
          },
          signal,
        ),
      ),
    );
  }
  const data = checked(
    client
      ? await post(
          `${OIDC}/device_authorization`,
          { ...client, startUrl: 'https://view.awsapps.com/start' },
          signal,
        )
      : await post(
          `${SOCIAL}/oauth/device/authorization`,
          { clientId: SOCIAL_CLIENT, loginProvider: provider },
          signal,
        ),
  );
  const verificationUrl = required(data.verificationUriComplete ?? data.verificationUri);
  const verification = URL.parse(verificationUrl);
  if (
    !verification ||
    verification.origin !== (client ? 'https://view.awsapps.com' : 'https://app.kiro.dev') ||
    verification.username ||
    verification.password
  ) {
    throw new AuthError('Invalid Kiro sign-in address.');
  }
  const deviceCode = required(data.deviceCode);
  const interval = client
    ? positive(data.interval ?? 5) * 1000
    : positive(data.intervalInMilliseconds ?? 5000);
  const lifetime = client
    ? positive(data.expiresIn ?? 600) * 1000
    : positive(data.expiresInMilliseconds ?? 300_000);
  return {
    verificationUrl,
    userCode: required(data.userCode),
    async poll(now: () => number): Promise<Credentials> {
      const deadline = AbortSignal.timeout(Math.min(Math.ceil(lifetime), LOGIN_TIMEOUT_MS));
      const active = AbortSignal.any([deadline, signal]);
      let wait = interval;
      while (!active.aborted) {
        await delay(wait, undefined, { signal: active });
        const result = client
          ? await post(
              `${OIDC}/token`,
              { ...client, grantType: 'urn:ietf:params:oauth:grant-type:device_code', deviceCode },
              active,
            )
          : await post(
              `${SOCIAL}/oauth/device/poll`,
              { clientId: SOCIAL_CLIENT, deviceCode },
              active,
            );
        const status = client ? result.data.error : result.data.status;
        if (status === 'slow_down') wait += 5000;
        if (status === 'authorization_pending' || status === 'slow_down' || result.status >= 500)
          continue;
        if (status === 'expired_token') break;
        if (status === 'access_denied') throw new AuthError('Kiro sign-in was denied.');
        const data = checked(result);
        if (!client && status !== 'authorized')
          throw new AuthError('Kiro sign-in was not approved.');
        return {
          provider,
          profileArn: client ? BUILDER_PROFILE : required(data.profileArn),
          ...tokens(data, now()),
          ...(client && { registration: client }),
        };
      }
      throw new AuthError('Kiro device code expired. Sign in again.');
    },
  };
}

/** 一个实例只服务一个账号。登录、定时刷新和 ACP 回调共用同一份授权。 */
export class KiroClientAuth {
  readonly #store: KiroSecretStore;
  readonly #now: () => number;
  readonly #onExpired: () => void;
  #lifetime = new AbortController();
  #refreshing?: Promise<Credentials>;
  #timer?: NodeJS.Timeout;
  #login?: AbortController;

  constructor(store: KiroSecretStore, now: () => number, onExpired: () => void) {
    this.#store = store;
    this.#now = now;
    this.#onExpired = onExpired;
  }

  async signedIn(): Promise<boolean> {
    const { signal } = this.#lifetime;
    const raw = await this.#store.get(SECRET);
    if (!raw || signal.aborted) return false;
    const credentials = parseCredentials(raw);
    this.#schedule(credentials);
    return true;
  }

  async startLogin(option: KiroLoginOption = 'builder-id'): Promise<KiroLoginFlow> {
    this.#login?.abort();
    const controller = new AbortController();
    this.#login = controller;
    const signal = AbortSignal.any([controller.signal, this.#lifetime.signal]);
    const flow = await authorize(option, signal);
    signal.throwIfAborted();
    return {
      verificationUrl: flow.verificationUrl,
      userCode: flow.userCode,
      cancel: () => controller.abort(),
      done: flow
        .poll(this.#now)
        .then(async (credentials) => {
          signal.throwIfAborted();
          await this.#store.set(SECRET, JSON.stringify(credentials));
          if (signal.aborted) {
            await this.#store.delete(SECRET);
            signal.throwIfAborted();
          }
          this.#schedule(credentials);
          return { ok: true as const };
        })
        .catch((error: unknown) => ({
          ok: false as const,
          cancelled: signal.aborted,
          message:
            error instanceof AuthError
              ? error.message
              : 'Kiro sign-in failed or expired. Retry sign-in.',
        })),
    };
  }

  async accessToken() {
    const { signal } = this.#lifetime;
    this.#refreshing ??= this.#current(signal).finally(() => {
      this.#refreshing = undefined;
    });
    const { accessToken, expiresAt, provider, profileArn } = await this.#refreshing;
    signal.throwIfAborted();
    return { accessToken, expiresAt: new Date(expiresAt).toISOString(), provider, profileArn };
  }

  async #current(signal: AbortSignal): Promise<Credentials> {
    const raw = await this.#store.get(SECRET);
    signal.throwIfAborted();
    if (!raw) throw new AdapterError('missing_credentials', 'Sign in to Kiro.');
    const old = parseCredentials(raw);
    if (old.expiresAt > this.#now() + REFRESH_MARGIN) return old;
    const { registration, refreshToken } = old;
    const result = registration
      ? await post(
          `${OIDC}/token`,
          { ...registration, grantType: 'refresh_token', refreshToken },
          signal,
        )
      : await post(`${SOCIAL}/refreshToken`, { refreshToken }, signal);
    signal.throwIfAborted();
    if (
      result.status === 401 ||
      result.status === 403 ||
      (result.status === 400 &&
        ['invalid_grant', 'invalid_client', 'invalid_token', 'expired_token'].includes(
          String(result.data.error),
        ))
    ) {
      this.#onExpired();
      throw new AdapterError('missing_credentials', 'Kiro authorization expired. Sign in again.');
    }
    const data = checked(result);
    const next = {
      ...old,
      ...tokens(data, this.#now(), old),
      profileArn: registration ? BUILDER_PROFILE : required(data.profileArn ?? old.profileArn),
    };
    await this.#store.set(SECRET, JSON.stringify(next));
    if (!signal.aborted) this.#schedule(next);
    return next;
  }

  #schedule(credentials: Credentials): void {
    const { signal } = this.#lifetime;
    clearTimeout(this.#timer);
    const refresh = () => {
      void this.accessToken().catch((error: unknown) => {
        if (!signal.aborted && !(error instanceof AdapterError)) {
          this.#timer = setTimeout(refresh, 60_000).unref();
        }
      });
    };
    this.#timer = setTimeout(
      refresh,
      Math.max(0, credentials.expiresAt - this.#now() - REFRESH_MARGIN),
    ).unref();
  }

  async logout(): Promise<void> {
    this.#lifetime.abort();
    clearTimeout(this.#timer);
    try {
      await this.#store.delete(SECRET);
    } finally {
      this.#lifetime = new AbortController();
    }
  }

  async dispose(): Promise<void> {
    this.#login?.abort();
    clearTimeout(this.#timer);
    await this.#refreshing?.catch(() => {});
    this.#lifetime.abort();
    clearTimeout(this.#timer);
  }
}
