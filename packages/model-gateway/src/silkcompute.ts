import { effectiveCompat, isSilkComputeHost } from './providers.js';
import { isObject } from './tools.js';
import type {
  ChatRequest,
  GatewayProvider,
  JsonObject,
  MessagesRequest,
  ResponsesRequest,
} from './types.js';

const MAX_TOKENS: Readonly<Record<string, number>> = {
  'deepseek-v4.1-flash-1214-uncensored': 131072,
  'kimi-k3.1-pro-uncensored': 131072,
  'glm-5.4-uncensored': 131072,
  'glm-5.3-uncensored': 131072,
  'glm-5.3-flash-uncensored': 131072,
  'qwen4-35b-a3b-uncensored': 131072,
  'hy4-uncensored': 65536,
  'ergo-1.0-cyber': 131072,
  'kimi-k3.1-pro': 131072,
  'deepseek-v4.1-flash-1214': 131072,
};

/** Silk Compute docs: minimal -> low, medium -> high, xhigh -> max; none / low / high / max verbatim. */
function normalizeSilkEffort(effort: string): string {
  if (effort === 'minimal') return 'low';
  if (effort === 'medium') return 'high';
  if (effort === 'xhigh') return 'max';
  return effort;
}

export function applySilkComputeChatParameters(
  request: ChatRequest,
  body: ResponsesRequest,
  provider: GatewayProvider,
): void {
  if (!isSilkComputeHost(provider.baseURL ?? '')) return;
  const maxTokens =
    provider.models.find((entry) => entry.id === body.model)?.maxTokens ?? MAX_TOKENS[body.model];
  if (typeof body.max_output_tokens !== 'number' && maxTokens !== undefined) {
    request[effectiveCompat(provider).maxTokensField ?? 'max_tokens'] = maxTokens;
  }
  delete request.thinking;
  const effort =
    (isObject(body.reasoning) && typeof body.reasoning.effort === 'string'
      ? body.reasoning.effort
      : undefined) ?? request.reasoning_effort;
  if (typeof effort === 'string') {
    request.reasoning_effort = normalizeSilkEffort(effort);
  }
  if (request.tools !== undefined && typeof body.parallel_tool_calls === 'boolean') {
    request.parallel_tool_calls = body.parallel_tool_calls;
  }
}

export function applySilkComputeResponsesParameters(
  body: ResponsesRequest,
  provider: GatewayProvider,
): ResponsesRequest {
  if (!isSilkComputeHost(provider.baseURL ?? '')) return body;
  const maxTokens =
    provider.models.find((entry) => entry.id === body.model)?.maxTokens ?? MAX_TOKENS[body.model];
  const adjusted =
    typeof body.max_output_tokens === 'number' || maxTokens === undefined
      ? body
      : { ...body, max_output_tokens: maxTokens };
  if (!isObject(adjusted.reasoning) || typeof adjusted.reasoning.effort !== 'string') {
    return adjusted;
  }
  const normalized = normalizeSilkEffort(adjusted.reasoning.effort);
  if (normalized === adjusted.reasoning.effort) return adjusted;
  const reasoning: JsonObject = { ...adjusted.reasoning, effort: normalized };
  return { ...adjusted, reasoning };
}

export function silkComputeMessagesMaxTokens(
  body: ResponsesRequest,
  provider: GatewayProvider,
): number | undefined {
  if (!isSilkComputeHost(provider.baseURL ?? '')) return undefined;
  return MAX_TOKENS[body.model];
}

export function applySilkComputeMessagesParameters(
  request: MessagesRequest,
  body: ResponsesRequest,
  provider: GatewayProvider,
): void {
  if (!isSilkComputeHost(provider.baseURL ?? '')) return;
  const requested =
    isObject(body.reasoning) && typeof body.reasoning.effort === 'string'
      ? body.reasoning.effort
      : undefined;
  if (request.output_config && typeof request.output_config.effort === 'string') {
    request.output_config = {
      ...request.output_config,
      effort: normalizeSilkEffort(request.output_config.effort),
    };
  }
  // Silk Compute Messages: budget_tokens >= 32,768 maps to max.
  if (
    (requested === 'max' || requested === 'xhigh') &&
    isObject(request.thinking) &&
    request.thinking.type === 'enabled' &&
    request.max_tokens > 32768
  ) {
    request.thinking = { ...request.thinking, budget_tokens: 32768 };
  }
}
