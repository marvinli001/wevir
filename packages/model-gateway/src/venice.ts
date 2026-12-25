import { isVeniceHost } from './providers.js';
import { isObject } from './tools.js';
import type { ChatRequest, GatewayProvider, JsonObject, ResponsesRequest } from './types.js';

interface VeniceModelSpec {
  maxTokens: number;
  /** `null` = non-reasoning; `'toggle'` = reasoning without effort levels; array = `reasoningEffortOptions`. */
  efforts: readonly string[] | 'toggle' | null;
}

const FOUR_WITH_NONE = ['none', 'low', 'high', 'max'] as const;
const THREE_FORCED = ['low', 'high', 'max'] as const;
const FOUR_FORCED = ['low', 'medium', 'high', 'xhigh'] as const;
const FIVE_FORCED = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const SIX_WITH_NONE = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
const THREE_STD = ['low', 'medium', 'high'] as const;
const FOUR_STD_NONE = ['none', 'low', 'medium', 'high'] as const;

/** Verified from https://api.venice.ai/api/v1/models?type=text (2026-12-25). */
const VENICE_MODELS: Readonly<Record<string, VeniceModelSpec>> = {
  'deepseek-v4-1-flash-1214-unrestricted': { maxTokens: 131072, efforts: FOUR_WITH_NONE },
  'deepseek-v4-1-flash-1214': { maxTokens: 262144, efforts: FOUR_WITH_NONE },
  'deepseek-v4-1-flash-1017-uncensored': { maxTokens: 131072, efforts: FOUR_WITH_NONE },
  'deepseek-v4-1-flash-1017': { maxTokens: 262144, efforts: FOUR_WITH_NONE },
  'deepseek-v4-1-flash-1017-ultrafast': { maxTokens: 131072, efforts: FOUR_WITH_NONE },
  'deepseek-v4-1-flash-uncensored': { maxTokens: 131072, efforts: FOUR_WITH_NONE },
  'deepseek-v4-pro-0813': { maxTokens: 262144, efforts: FOUR_WITH_NONE },
  'deepseek-v4-pro': { maxTokens: 262144, efforts: FOUR_STD_NONE },
  'deepseek-v4-flash': { maxTokens: 262144, efforts: FOUR_STD_NONE },
  'deepseek-v4-flash-0731': { maxTokens: 262144, efforts: FOUR_WITH_NONE },
  'deepseek-v3.2': { maxTokens: 32768, efforts: FOUR_STD_NONE },
  'z-ai-glm-5-4': { maxTokens: 131072, efforts: THREE_FORCED },
  'z-ai-glm-5-3': { maxTokens: 131072, efforts: 'toggle' },
  'z-ai-glm-5-3-flash': { maxTokens: 131072, efforts: 'toggle' },
  'glm-5-3-flash-uncensored': { maxTokens: 131072, efforts: THREE_FORCED },
  'kimi-k3-1-pro': { maxTokens: 131072, efforts: FOUR_WITH_NONE },
  'kimi-k3-1-pro-highspeed': { maxTokens: 131072, efforts: FOUR_WITH_NONE },
  'obliteratus-kimi-k3-1-pro': { maxTokens: 131072, efforts: FOUR_WITH_NONE },
  'kimi-k3': { maxTokens: 131072, efforts: FOUR_WITH_NONE },
  'kimi-k3-fast-api': { maxTokens: 131072, efforts: FOUR_WITH_NONE },
  'grok-4-7': { maxTokens: 200000, efforts: FOUR_FORCED },
  'openai-gpt-63-astra': { maxTokens: 128000, efforts: FIVE_FORCED },
  'openai-gpt-62-sol': { maxTokens: 128000, efforts: FIVE_FORCED },
  'openai-gpt-62-astra': { maxTokens: 128000, efforts: FIVE_FORCED },
  'openai-gpt-61-sol': { maxTokens: 128000, efforts: FIVE_FORCED },
  'openai-gpt-61-terra': { maxTokens: 128000, efforts: SIX_WITH_NONE },
  'openai-gpt-6-astra': { maxTokens: 128000, efforts: FIVE_FORCED },
  'openai-gpt-6-sol': { maxTokens: 128000, efforts: SIX_WITH_NONE },
  'openai-gpt-6-luna': { maxTokens: 128000, efforts: SIX_WITH_NONE },
  'claude-opus-5-6': { maxTokens: 128000, efforts: FIVE_FORCED },
  'claude-sonnet-5-6': { maxTokens: 128000, efforts: FIVE_FORCED },
  'claude-opus-5-5': { maxTokens: 128000, efforts: FIVE_FORCED },
  'claude-sonnet-5-5': { maxTokens: 128000, efforts: FIVE_FORCED },
  'gemini-4-neon': { maxTokens: 65536, efforts: FOUR_FORCED },
  'gemini-4-hydrogen': { maxTokens: 65536, efforts: FOUR_FORCED },
  'gemini-4-carbon': { maxTokens: 65536, efforts: THREE_STD },
  'gemini-4-argon': { maxTokens: 65536, efforts: THREE_STD },
  hy4: { maxTokens: 64000, efforts: ['none', 'low', 'high'] },
  'qwen-3-8-max': { maxTokens: 131072, efforts: 'toggle' },
  'qwen-3-8-27b': { maxTokens: 65536, efforts: ['none', 'low', 'medium', 'xhigh'] },
  'minimax-m4': { maxTokens: 131072, efforts: FIVE_FORCED },
  'minimax-m3-1-flash': { maxTokens: 131072, efforts: 'toggle' },
  'amazon-ergo-1-0': { maxTokens: 131072, efforts: 'toggle' },
  'venice-uncensored-1-2': { maxTokens: 8192, efforts: null },
};

const FALLBACK_ORDER: Readonly<Record<string, readonly string[]>> = {
  minimal: ['low', 'medium', 'high', 'xhigh', 'max'],
  low: ['minimal', 'medium', 'high', 'xhigh', 'max'],
  medium: ['high', 'low', 'xhigh', 'max'],
  high: ['xhigh', 'medium', 'max', 'low'],
  xhigh: ['high', 'max', 'medium', 'low'],
  max: ['xhigh', 'high', 'medium', 'low'],
};

function isNativeOpenAIModel(model: string): boolean {
  return /^openai-/i.test(model) && model.toLowerCase() !== 'openai-gpt-oss-120b';
}

function withNoVeniceSystemPrompt(existing: unknown): JsonObject {
  if (isObject(existing) && 'include_venice_system_prompt' in existing) {
    return existing;
  }
  return { ...(isObject(existing) ? existing : {}), include_venice_system_prompt: false };
}

function mapEffortToOptions(effort: string, options: readonly string[]): string | 'disable' {
  if (effort === 'none') {
    if (options.includes('none')) return 'disable';
    return (
      ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].find((level) =>
        options.includes(level),
      ) ??
      options[0] ??
      'low'
    );
  }
  if (options.includes(effort)) return effort;
  const candidates = FALLBACK_ORDER[effort];
  if (candidates !== undefined) {
    const found = candidates.find((level) => options.includes(level));
    if (found !== undefined) return found;
  }
  return effort;
}

export function applyVeniceChatParameters(
  request: ChatRequest,
  body: ResponsesRequest,
  provider: GatewayProvider,
): void {
  if (!isVeniceHost(provider.baseURL ?? '')) return;
  const spec = VENICE_MODELS[body.model];
  const maxTokens =
    provider.models.find((entry) => entry.id === body.model)?.maxTokens ?? spec?.maxTokens;
  if (typeof body.max_output_tokens !== 'number' && maxTokens !== undefined) {
    request[provider.compat?.maxTokensField ?? 'max_completion_tokens'] = maxTokens;
  }
  request.venice_parameters = withNoVeniceSystemPrompt(
    request.venice_parameters ?? body.venice_parameters,
  );
  delete request.thinking;
  const effort =
    (isObject(body.reasoning) && typeof body.reasoning.effort === 'string'
      ? body.reasoning.effort
      : undefined) ?? request.reasoning_effort;
  if (typeof effort === 'string') {
    if (spec?.efforts === null) {
      delete request.reasoning_effort;
      delete request.reasoning;
    } else if (spec?.efforts === 'toggle') {
      delete request.reasoning_effort;
      if (effort === 'none') request.reasoning = { enabled: false };
      else delete request.reasoning;
    } else if (Array.isArray(spec?.efforts)) {
      const mapped = mapEffortToOptions(effort, spec.efforts);
      if (mapped === 'disable') {
        delete request.reasoning_effort;
        request.reasoning = { enabled: false };
      } else {
        request.reasoning_effort = mapped;
      }
    } else if (effort === 'none') {
      delete request.reasoning_effort;
      request.reasoning = { enabled: false };
    }
  }
  if (request.tools !== undefined && typeof body.parallel_tool_calls === 'boolean') {
    request.parallel_tool_calls = body.parallel_tool_calls;
  }
  if (typeof body.prompt_cache_key === 'string') {
    request.prompt_cache_key = body.prompt_cache_key;
  }
}

export function applyVeniceResponsesParameters(
  body: ResponsesRequest,
  provider: GatewayProvider,
): ResponsesRequest {
  if (!isVeniceHost(provider.baseURL ?? '')) return body;
  const native = isNativeOpenAIModel(body.model);
  const spec = VENICE_MODELS[body.model];
  const maxTokens =
    provider.models.find((entry) => entry.id === body.model)?.maxTokens ?? spec?.maxTokens;
  let adjusted: ResponsesRequest =
    typeof body.max_output_tokens === 'number' || maxTokens === undefined
      ? body
      : { ...body, max_output_tokens: maxTokens };
  // Native OpenAI models leave Venice's system prompt off by default; avoid injecting venice_parameters so native mode stays active.
  if (!native) {
    const nextParams = withNoVeniceSystemPrompt(adjusted.venice_parameters);
    if (nextParams !== adjusted.venice_parameters) {
      adjusted = { ...adjusted, venice_parameters: nextParams };
    }
  }
  if (!isObject(adjusted.reasoning) || typeof adjusted.reasoning.effort !== 'string') {
    return adjusted;
  }
  const effort = adjusted.reasoning.effort;
  if (spec?.efforts === null) {
    const { reasoning: _drop, ...rest } = adjusted;
    return rest as ResponsesRequest;
  }
  if (spec?.efforts === 'toggle') {
    const { effort: _drop, ...restReasoning } = adjusted.reasoning;
    if (effort === 'none') {
      return { ...adjusted, reasoning: { ...restReasoning, enabled: false } };
    }
    if (Object.keys(restReasoning).length === 0) {
      const { reasoning: _dropReasoning, ...rest } = adjusted;
      return rest as ResponsesRequest;
    }
    return { ...adjusted, reasoning: restReasoning };
  }
  if (Array.isArray(spec?.efforts)) {
    const mapped = mapEffortToOptions(effort, spec.efforts);
    if (mapped === 'disable') {
      if (native) return adjusted;
      const reasoning: JsonObject = { ...adjusted.reasoning, enabled: false };
      delete reasoning.effort;
      return { ...adjusted, reasoning };
    }
    if (mapped === effort) return adjusted;
    return { ...adjusted, reasoning: { ...adjusted.reasoning, effort: mapped } };
  }
  if (effort === 'none' && !native) {
    const reasoning: JsonObject = { ...adjusted.reasoning, enabled: false };
    delete reasoning.effort;
    return { ...adjusted, reasoning };
  }
  return adjusted;
}
