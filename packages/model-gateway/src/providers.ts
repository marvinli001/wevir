// 按 Provider 选处理方式（docs/architecture/model-gateway.md §2）与网关自己的配置检查。

import type { ProviderIssue } from '@wevir/runtime-adapter';
import type { GatewayCompat, GatewayProvider } from './types.js';

/** DeepSeek 的 Responses 端点（官方 Codex 接入文档：api-docs.deepseek.com/quick_start/agent_integrations/codex）。 */
export const DEEPSEEK_RESPONSES_BASE_URL = 'https://api.deepseek.com';

export type Route =
  | { mode: 'responses'; url: string }
  | { mode: 'chat'; url: string }
  | { mode: 'messages'; url: string }
  | { mode: 'gemini'; url: string }
  | { mode: 'unsupported'; message: string };

/** `anthropic-messages` 上 `compat.thinkingFormat` 的取值（model-gateway.md §5.4）。 */
export const MESSAGES_THINKING_FORMATS = ['adaptive', 'enabled'] as const;

/** 地址 → 默认 compat（model-gateway.md §4.4）；各家只在此登记，显式开关仍优先。 */
export const PROVIDER_COMPAT_DEFAULTS: readonly {
  matches(baseURL: string): boolean;
  /** 未指定时用于所有路由；DeepSeek 仅给 Responses / Chat 降级工具选择。 */
  api?: string;
  compat: GatewayCompat;
}[] = [
  {
    matches: isZuvApiHost,
    compat: { supportsCustomTools: false, supportsNamespaceTools: false, toolChoice: 'auto_only' },
  },
  { matches: isXaiHost, compat: { supportsCustomTools: false, supportsNamespaceTools: false } },
  {
    matches: isBailianHost,
    compat: {
      supportsCustomTools: false,
      supportsNamespaceTools: false,
      toolChoice: 'auto_only',
    },
  },
  { matches: isDeepSeekHost, api: 'openai-responses', compat: { toolChoice: 'auto_only' } },
  { matches: isDeepSeekHost, api: 'openai-completions', compat: { toolChoice: 'auto_only' } },
  {
    matches: isOpenferenceHost,
    api: 'openai-responses',
    compat: { supportsNamespaceTools: false },
  },
  {
    matches: isRouterHubHost,
    api: 'openai-responses',
    compat: { supportsCustomTools: false, supportsNamespaceTools: false, toolChoice: 'auto_only' },
  },
  {
    matches: isSilkComputeHost,
    api: 'openai-responses',
    compat: { supportsCustomTools: false, supportsNamespaceTools: false },
  },
  { matches: isKimiHost, api: 'openai-responses', compat: { toolChoice: 'auto_only' } },
  {
    matches: isMimoHost,
    api: 'openai-responses',
    compat: { supportsCustomTools: false, supportsNamespaceTools: false, toolChoice: 'auto_only' },
  },
  {
    matches: isMinimaxHost,
    api: 'openai-responses',
    compat: { supportsCustomTools: false, supportsNamespaceTools: false, toolChoice: 'auto_only' },
  },
  {
    matches: isTencentHost,
    api: 'openai-responses',
    compat: { supportsCustomTools: false, supportsNamespaceTools: false, toolChoice: 'auto_only' },
  },
  {
    matches: isStepfunHost,
    api: 'openai-responses',
    compat: { supportsCustomTools: true, supportsNamespaceTools: false, toolChoice: 'auto_only' },
  },
  {
    matches: isZaiHost,
    api: 'openai-responses',
    compat: { supportsCustomTools: true, supportsNamespaceTools: false, toolChoice: 'auto_only' },
  },
  { matches: isZaiHost, api: 'openai-completions', compat: { toolChoice: 'auto_only' } },
  {
    matches: isOpenUncensoredHost,
    api: 'openai-responses',
    compat: { supportsNamespaceTools: false },
  },
  {
    matches: isOpenRouterHost,
    api: 'openai-responses',
    compat: { supportsCustomTools: false, supportsNamespaceTools: false, toolChoice: 'auto_only' },
  },
  {
    matches: isVercelGatewayHost,
    api: 'openai-responses',
    compat: { supportsCustomTools: false, supportsNamespaceTools: false, toolChoice: 'auto_only' },
  },
  {
    matches: isGroqHost,
    api: 'openai-responses',
    compat: { supportsCustomTools: false, supportsNamespaceTools: false },
  },
  { matches: isFireworksHost, api: 'openai-responses', compat: { supportsCustomTools: false } },
  {
    matches: isArkHost,
    api: 'openai-responses',
    compat: { supportsCustomTools: false, supportsNamespaceTools: false, toolChoice: 'auto_only' },
  },
  {
    matches: isBedrockMantleHost,
    api: 'openai-responses',
    compat: { supportsCustomTools: false, supportsNamespaceTools: false, toolChoice: 'auto_only' },
  },
  { matches: isBedrockMantleHost, api: 'anthropic-messages', compat: { toolChoice: 'auto_only' } },
  {
    matches: isPhalaHost,
    api: 'openai-responses',
    compat: { supportsCustomTools: false, supportsNamespaceTools: false, toolChoice: 'auto_only' },
  },
  {
    matches: isOllamaCloud,
    api: 'openai-responses',
    compat: { supportsCustomTools: false, supportsNamespaceTools: false, toolChoice: 'auto_only' },
  },
  {
    matches: isOllamaHost,
    api: 'openai-responses',
    compat: { supportsCustomTools: false, toolChoice: 'auto_only' },
  },
  // OpenAI 官方 Responses 认 Codex 的 `tool_search`，原样透传。
  { matches: isOpenAIOfficial, api: 'openai-responses', compat: { toolSearch: 'native' } },
];

/** 每个字段按 Provider 声明 > 地址默认 > 全局默认取值，undefined 视为没写。 */
export function effectiveCompat(provider: GatewayProvider): GatewayCompat {
  const official = provider.kind === 'deepseek-official';
  const api = official ? 'openai-responses' : provider.api;
  const baseURL = official ? DEEPSEEK_RESPONSES_BASE_URL : (provider.baseURL ?? '');
  const defaults = PROVIDER_COMPAT_DEFAULTS.find(
    (entry) => (entry.api === undefined || entry.api === api) && entry.matches(baseURL),
  )?.compat;
  const declared = provider.compat;
  return {
    ...declared,
    supportsCustomTools: declared?.supportsCustomTools ?? defaults?.supportsCustomTools ?? true,
    supportsNamespaceTools:
      declared?.supportsNamespaceTools ?? defaults?.supportsNamespaceTools ?? true,
    toolChoice: declared?.toolChoice ?? defaults?.toolChoice ?? 'any',
  };
}

/**
 * Codex 的工具搜索在这个 Provider 上怎么走（compat `toolSearch`）：声明 > 地址默认（OpenAI 官方 Responses 是 `native`）>
 * `dispatch`（网关翻译，tool-search.ts）。`off` 时 Codex 的模型目录不打开工具搜索。
 */
export function toolSearchMode(provider: GatewayProvider): 'native' | 'dispatch' | 'off' {
  const official = provider.kind === 'deepseek-official';
  const api = official ? 'openai-responses' : provider.api;
  const baseURL = official ? DEEPSEEK_RESPONSES_BASE_URL : (provider.baseURL ?? '');
  const defaults = PROVIDER_COMPAT_DEFAULTS.find(
    (entry) =>
      entry.compat.toolSearch !== undefined &&
      (entry.api === undefined || entry.api === api) &&
      entry.matches(baseURL),
  )?.compat;
  return provider.compat?.toolSearch ?? defaults?.toolSearch ?? 'dispatch';
}

/**
 * Provider → 上游地址与处理方式：
 * - `deepseek-official`：Responses 透传到 DeepSeek（`deepseekBaseURL`，默认官方地址）。Provider 的 `baseURL`
 *   不用：那是 dsh 的 Anthropic Messages 地址（providers.md §2.2），协议不同。
 * - `openai-compatible` + `openai-responses`：透传到 `<baseURL>/responses`。
 * - `openai-compatible` + `openai-completions`：转换后发往 `<baseURL>/chat/completions`。
 * - `openai-compatible` + `anthropic-messages`：转换后发往 `<baseURL>/v1/messages`（`baseURL` 已以 `/v1` 结尾时
 *   只加 `/messages`）。
 * - `openai-compatible` + `google-gemini`：原生 generateContent 流；Zuv 的 `/v1` 改用 `/v1beta`。
 *   模型级 `api` 优先于 Provider 的默认协议。
 * - 其余（缺字段、取值不对）：不支持，原因在 `message` 里。
 */
export function routeOf(
  provider: GatewayProvider,
  deepseekBaseURL = DEEPSEEK_RESPONSES_BASE_URL,
  model = provider.defaultModelId,
): Route {
  provider = providerForModel(provider, model);
  if (provider.kind === 'deepseek-official') {
    return { mode: 'responses', url: `${trimSlash(deepseekBaseURL)}/responses` };
  }
  const issues = validateProvider(provider);
  if (issues.length > 0) return { mode: 'unsupported', message: describeIssues(issues) };
  if (provider.kind === 'google-vertex') {
    const project = provider.vertex?.project ?? '';
    const location = provider.vertex?.location ?? 'global';
    const host =
      location === 'global' ? 'aiplatform.googleapis.com' : `${location}-aiplatform.googleapis.com`;
    if (!vertexModelMatches(provider.api, model))
      return { mode: 'unsupported', message: '模型 ID 与 Vertex 协议不匹配' };
    if (provider.api === 'anthropic-messages')
      return {
        mode: 'messages',
        url: `https://${host}/v1/projects/${project}/locations/${location}/publishers/anthropic/models/${encodeURIComponent(model)}:streamRawPredict`,
      };
    const version = location === 'global' ? 'v1' : 'v1beta1';
    return {
      mode: 'chat',
      url: `https://${host}/${version}/projects/${project}/locations/${location}/endpoints/openapi/chat/completions`,
    };
  }
  const base = trimSlash(provider.baseURL ?? '');
  if (provider.api === 'openai-responses') return { mode: 'responses', url: `${base}/responses` };
  if (provider.api === 'anthropic-messages') {
    return {
      mode: 'messages',
      url: base.endsWith('/v1') ? `${base}/messages` : `${base}/v1/messages`,
    };
  }
  if (provider.api === 'google-gemini') {
    const nativeBase = base.replace(/\/v1$/, '/v1beta');
    return {
      mode: 'gemini',
      url: `${nativeBase}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
    };
  }
  return { mode: 'chat', url: `${base}/chat/completions` };
}

export function providerForModel(provider: GatewayProvider, modelId: string): GatewayProvider {
  if (provider.kind !== 'openai-compatible') return provider;
  const api = provider.models.find((model) => model.id === modelId)?.api;
  return api === undefined ? provider : { ...provider, api };
}

/**
 * 网关处理不了的配置（adapter-codex 的 `validateProvider` 用它，与 dsh 的检查无关）：协议、地址、compat 开关的取值。
 */
export function validateProvider(provider: GatewayProvider): ProviderIssue[] {
  const issues: ProviderIssue[] = [];
  const issue = (path: ProviderIssue['path'], message: string) => issues.push({ path, message });
  if (provider.kind === 'openai-compatible') {
    if (
      !['openai-responses', 'openai-completions', 'anthropic-messages', 'google-gemini'].includes(
        provider.api ?? '',
      )
    ) {
      issue(
        ['api'],
        provider.api === undefined
          ? 'OpenAI 兼容 Provider 必须有 api'
          : `不认识的协议 ${provider.api}`,
      );
    }
    if (provider.baseURL === undefined) issue(['baseURL'], 'OpenAI 兼容 Provider 必须有 baseURL');
    else {
      const problem = baseURLProblem(provider.baseURL);
      if (problem !== undefined) issue(['baseURL'], problem);
    }
    for (const [index, model] of provider.models.entries()) {
      if (
        model.api !== undefined &&
        !['openai-responses', 'openai-completions', 'anthropic-messages', 'google-gemini'].includes(
          model.api,
        )
      )
        issue(['models', index, 'api'], `不认识的协议 ${model.api}`);
    }
  } else if (provider.kind === 'zuv') {
    if (provider.apiKey !== undefined) issue(['apiKey'], 'ZUV 凭据由 Host 管理');
  } else if (provider.kind === 'google-vertex') {
    if (!['openai-completions', 'anthropic-messages'].includes(provider.api ?? ''))
      issue(['api'], 'Vertex 只支持 Gemini Chat 或 Claude Messages');
    if (!/^(?:[a-z][a-z0-9-]{4,28}[a-z0-9]|[0-9]{1,32})$/.test(provider.vertex?.project ?? ''))
      issue(['vertex', 'project'], '请填写有效的 Google Cloud project ID 或项目编号');
    const location = provider.vertex?.location ?? 'global';
    if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(location))
      issue(['vertex', 'location'], '请填写有效的 Google Cloud location');
    if (provider.baseURL !== undefined)
      issue(['baseURL'], 'Vertex 地址由 project 与 location 生成');
    if (provider.models.length === 0) issue(['models'], '至少要有一个模型');
    for (const [index, model] of provider.models.entries()) {
      if (!vertexModelMatches(provider.api, model.id))
        issue(['models', index, 'id'], '模型 ID 与 Vertex 协议不匹配');
    }
    if (!provider.models.some((m) => m.id === provider.defaultModelId))
      issue(['defaultModelId'], '默认模型必须在模型列表里');
  } else if (provider.kind !== 'deepseek-official') {
    issue(['kind'], `不认识的 Provider 类型 ${String(provider.kind)}`);
  }
  const compat = provider.compat ?? {};
  if (
    compat.systemMessageMode !== undefined &&
    !['inline', 'merge', 'user'].includes(compat.systemMessageMode)
  ) {
    issue(['compat', 'systemMessageMode'], 'systemMessageMode 只能是 inline、merge 或 user');
  }
  if (compat.supportsCustomTools !== undefined && typeof compat.supportsCustomTools !== 'boolean') {
    issue(['compat', 'supportsCustomTools'], 'supportsCustomTools 只能是 true 或 false');
  }
  if (
    compat.supportsNamespaceTools !== undefined &&
    typeof compat.supportsNamespaceTools !== 'boolean'
  ) {
    issue(['compat', 'supportsNamespaceTools'], 'supportsNamespaceTools 只能是 true 或 false');
  }
  if (compat.toolChoice !== undefined && !['any', 'auto_only'].includes(compat.toolChoice)) {
    issue(['compat', 'toolChoice'], 'toolChoice 只能是 any 或 auto_only');
  }
  if (compat.geminiToolSchema !== undefined && typeof compat.geminiToolSchema !== 'boolean') {
    issue(['compat', 'geminiToolSchema'], 'geminiToolSchema 只能是 true 或 false');
  }
  // Chat 读取已实现的思考格式；其他 pi-ai 格式仍接受保存并沿用旧发法，不收窄协议的 string 类型。
  if (
    provider.api === 'anthropic-messages' &&
    compat.thinkingFormat !== undefined &&
    !(MESSAGES_THINKING_FORMATS as readonly string[]).includes(compat.thinkingFormat)
  ) {
    issue(
      ['compat', 'thinkingFormat'],
      'anthropic-messages 的 thinkingFormat 只能是 adaptive 或 enabled',
    );
  }
  return issues;
}

export function describeIssues(issues: readonly ProviderIssue[]): string {
  return issues.map((i) => `${i.path.join('.')}：${i.message}`).join('；');
}

function baseURLProblem(baseURL: string): string | undefined {
  let url: URL;
  try {
    url = new URL(baseURL);
  } catch {
    return `不是合法的地址：${baseURL}`;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'baseURL 只能是 http 或 https';
  if (url.username !== '' || url.password !== '') return 'baseURL 不能带用户名或密码，Key 单独填写';
  if (url.search !== '' || url.hash !== '') return 'baseURL 不能带查询参数或片段';
  return undefined;
}

/** compat 默认值按它判断（providers.md §2.3）。 */
export function isOpenAIOfficial(baseURL: string): boolean {
  return hostnameOf(baseURL) === 'api.openai.com';
}

export function isNokeepHost(baseURL: string): boolean {
  try {
    const url = new URL(baseURL);
    return (
      url.origin === 'https://nokeep.ai' &&
      /^\/v1\/*$/.test(url.pathname) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

export function isOpenferenceHost(baseURL: string): boolean {
  return exactHttpsEndpoint(baseURL, 'https://api.openference.com', /^\/v1\/*$/);
}

export function isComputeCheapChatHost(baseURL: string): boolean {
  return exactHttpsEndpoint(baseURL, 'https://inference.compute.cheap', /^\/v1\/*$/);
}

export function isComputeCheapMessagesHost(baseURL: string): boolean {
  return exactHttpsEndpoint(
    baseURL,
    'https://inference.compute.cheap',
    /^\/anthropic(?:\/v1)?\/*$/,
  );
}

export function isComputeCheapHost(baseURL: string): boolean {
  return isComputeCheapChatHost(baseURL) || isComputeCheapMessagesHost(baseURL);
}

export function isRouterHubHost(baseURL: string): boolean {
  return exactHttpsEndpoint(baseURL, 'https://routerhub.si', /^\/v1\/*$/);
}

export function isSilkComputeHost(baseURL: string): boolean {
  return exactHttpsEndpoint(baseURL, 'https://api.silkcompute.com', /^\/(?:v1\/*)?$/);
}

export function isOpenUncensoredHost(baseURL: string): boolean {
  return exactHttpsEndpoint(baseURL, 'https://api.openuncensored.com', /^\/v1\/*$/);
}

export function isChutesHost(baseURL: string): boolean {
  return exactHttpsEndpoint(baseURL, 'https://llm.chutes.ai', /^\/v1\/*$/);
}

export function isNearAIHost(baseURL: string): boolean {
  return exactHttpsEndpoint(baseURL, 'https://cloud-api.near.ai', /^\/v1\/*$/);
}

export function isVeniceHost(baseURL: string): boolean {
  return exactHttpsEndpoint(baseURL, 'https://api.venice.ai', /^\/api\/v1\/*$/);
}

function exactHttpsEndpoint(baseURL: string, origin: string, path: RegExp): boolean {
  try {
    const url = new URL(baseURL);
    return (
      url.origin === origin &&
      path.test(url.pathname) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

/** Anthropic 按量 API；其他 Messages 兼容服务不套用 Claude 的模型限制。 */
export function isAnthropicHost(baseURL: string): boolean {
  return hostnameOf(baseURL) === 'api.anthropic.com';
}

export function isZuvApiHost(baseURL: string): boolean {
  return hostnameOf(baseURL) === 'zuv.wevir.si' && /^\/v1\/?$/.test(new URL(baseURL).pathname);
}

export function isDeepSeekHost(baseURL: string): boolean {
  return /(^|\.)deepseek\.com$/.test(hostnameOf(baseURL));
}

/** Kimi 开放平台的国内 / 国际按量端点；不匹配 Kimi Code 会员域名（model-gateway.md §3.8）。 */
export function isKimiHost(baseURL: string): boolean {
  return /(^|\.)moonshot\.(cn|ai)$/.test(hostnameOf(baseURL));
}

/** MiMo 按量 API；套餐主机名不补默认值（model-gateway.md §3.11）。 */
export function isMimoHost(baseURL: string): boolean {
  const host = hostnameOf(baseURL);
  return (
    /(^|\.)xiaomimimo\.com$/.test(host) && !/(^|\.)token-plan(?:-[a-z0-9-]+)?(\.|$)/.test(host)
  );
}

/** MiniMax 国内（minimax.cn，minimaxi.com 是旧别名）与国际（minimax.io）开放平台（model-gateway.md §3.12）。 */
export function isMinimaxHost(baseURL: string): boolean {
  return /(^|\.)(minimax\.cn|minimaxi\.com|minimax\.io)$/.test(hostnameOf(baseURL));
}

/** StepFun 国内 / 国际按量 API；仅 /v1，不为 Step Plan 主机名或路径补值（model-gateway.md §3.14）。 */
export function isStepfunHost(baseURL: string): boolean {
  try {
    const url = new URL(baseURL);
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      /(^|\.)stepfun\.(com|ai)$/.test(url.hostname) &&
      !/(^|[.-])(?:step[_-]?plan|coding(?:-plan)?|token-?plan)([.-]|$)/.test(url.hostname) &&
      /^\/v1\/*$/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

/** TokenHub 按量 API 的三个域名；仅根路径或 /v1，不为套餐主机名或路径补值（model-gateway.md §3.13）。 */
export function isTencentHost(baseURL: string): boolean {
  try {
    const url = new URL(baseURL);
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      /(^|\.)(tencentcloudmaas\.com|tencentmaas\.com|tencentcloudmaas\.tech)$/.test(url.hostname) &&
      !/(^|[.-])(?:token-?plan|coding(?:-plan)?)([.-]|$)/.test(url.hostname) &&
      /^\/(?:v1\/*)?$/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

/** 已核对的 Phala / RedPill 按量 API（model-gateway.md §3.10），不匹配其他子域或路径。 */
export function isPhalaHost(baseURL: string): boolean {
  try {
    const url = new URL(baseURL);
    return (
      ['https:', 'http:'].includes(url.protocol) &&
      ['inference.phala.com', 'api.redpill.ai', 'tee.redpill.ai'].includes(url.hostname) &&
      /^\/v1\/*$/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

/** 主机名与路径都对上才算（地址默认只认已核对的端点，不为相似域名或其他路径补值）。 */
function hostAndPath(baseURL: string, host: RegExp, path: RegExp): boolean {
  try {
    const url = new URL(baseURL);
    return (
      ['https:', 'http:'].includes(url.protocol) &&
      host.test(url.hostname) &&
      path.test(url.pathname)
    );
  } catch {
    return false;
  }
}

/** OpenRouter 的 Responses（无状态，model-gateway.md §3.16）。 */
export function isOpenRouterHost(baseURL: string): boolean {
  return hostAndPath(baseURL, /^openrouter\.ai$/, /^\/api\/v1\/*$/);
}

/** Vercel AI Gateway：通用 /v1 与 Codex 专用 /codex/v1（§3.17）。 */
export function isVercelGatewayHost(baseURL: string): boolean {
  return hostAndPath(baseURL, /^ai-gateway\.vercel\.sh$/, /^\/(?:codex\/)?v1\/*$/);
}

/** Groq 的 OpenAI 兼容端点（§3.18）。 */
export function isGroqHost(baseURL: string): boolean {
  return hostAndPath(baseURL, /^api\.groq\.com$/, /^\/openai\/v1\/*$/);
}

/** Fireworks 的推理端点（§3.19）。 */
export function isFireworksHost(baseURL: string): boolean {
  return hostAndPath(baseURL, /^api\.fireworks\.ai$/, /^\/inference\/v1\/*$/);
}

/** 火山方舟按量 API（/api/v3）；编程套餐的 /api/coding 路径不补默认（§3.20）。 */
export function isArkHost(baseURL: string): boolean {
  return hostAndPath(baseURL, /^ark\.[a-z0-9-]+\.volces\.com$/, /^\/api\/v3\/*$/);
}

/** Bedrock Mantle 各地域的 OpenAI 与 Anthropic 路径（§3.21）；bedrock-runtime 与 IAM 签名不在此列。 */
export function isBedrockMantleHost(baseURL: string): boolean {
  return hostAndPath(
    baseURL,
    /^bedrock-mantle\.[a-z0-9-]+\.api\.aws$/,
    /^\/(?:openai\/v1|v1|anthropic(?:\/v1)?)\/*$/,
  );
}

/** Z.ai / 智谱的标准 API 地址；只认已核对的路径，不为套餐域名或路径补值（model-gateway.md §3.9）。 */
export function isZaiHost(baseURL: string): boolean {
  try {
    const url = new URL(baseURL);
    return (
      /(^|\.)(z\.ai|bigmodel\.cn)$/.test(url.hostname) &&
      !/(^|\.)(coding|coding-plan|token-plan)(\.|$)/.test(url.hostname) &&
      /^\/api\/(v1|paas\/v4)\/*$/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

/**
 * xAI 的 API（`api.x.ai`，以及 `us.api.x.ai` 这类地域端点）。Responses 透传按它补 xAI 的方言（model-gateway.md
 * §3.2）：不支持自定义工具与 namespace 工具。经代理或自建网关接 xAI 时地址认不出，用 compat 开关。
 */
export function isXaiHost(baseURL: string): boolean {
  return /(^|\.)x\.ai$/.test(hostnameOf(baseURL));
}

/** Azure 全球资源端点；不匹配主域本身、相似域名或 Azure 中国（model-gateway.md §3.5）。 */
export function isAzureHost(baseURL: string): boolean {
  return /^[a-z0-9-]+\.(?:openai\.azure\.com|services\.ai\.azure\.com|cognitiveservices\.azure\.com)$/.test(
    hostnameOf(baseURL),
  );
}

/** 百炼按量端点（model-gateway.md §3.4）；套餐域名不补默认值，显式 compat 仍优先。 */
export function isBailianHost(baseURL: string): boolean {
  const host = hostnameOf(baseURL);
  if (host === 'dashscope.aliyuncs.com' || host === 'dashscope-intl.aliyuncs.com') return true;
  return host.endsWith('.maas.aliyuncs.com') && !/(^|\.)(coding|token-plan)(\.|$)/.test(host);
}

/**
 * Google 的 Gemini API（OpenAI 兼容端点 `generativelanguage.googleapis.com/v1beta/openai/`）。Chat 转换按它带回
 * thought signature（model-gateway.md §4.5）。
 */
export function isGeminiHost(baseURL: string): boolean {
  return hostnameOf(baseURL) === 'generativelanguage.googleapis.com';
}

function hostnameOf(baseURL: string): string {
  try {
    return new URL(baseURL).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function isOllamaCloud(baseURL: string): boolean {
  try {
    const url = new URL(baseURL);
    return url.protocol === 'https:' && url.hostname === 'ollama.com' && url.port === '';
  } catch {
    return false;
  }
}

/** Only loopback's conventional Ollama port, or the exact Cloud origin. */
export function isOllamaHost(baseURL: string): boolean {
  if (isOllamaCloud(baseURL)) return true;
  try {
    const url = new URL(baseURL);
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
      url.port === '11434'
    );
  } catch {
    return false;
  }
}

export function trimSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/** Vertex 只接 Gemini 与 Claude，模型名不能改变 URL 的路径。 */
export function vertexModelMatches(api: string | undefined, model: string): boolean {
  return api === 'openai-completions'
    ? /^google\/gemini-[a-z0-9][a-z0-9.-]*$/.test(model)
    : api === 'anthropic-messages' && /^claude-[a-z0-9][a-z0-9.-]*(?:@[0-9]{8})?$/.test(model);
}
