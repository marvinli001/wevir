import { isOpenferenceHost } from './providers.js';
import { isObject } from './tools.js';
import type { ChatRequest, GatewayProvider, JsonObject, ResponsesRequest } from './types.js';

const MAX_TOKENS: Readonly<Record<string, number>> = {
  'DeepSeek-V4.1-Flash-1214': 384000,
  'DeepSeek-V4.1-Flash-1017': 384000,
  'DeepSeek-V4-Pro-0813': 384000,
  'DeepSeek-V4-Pro': 384000,
  'GLM-5.4': 128000,
  'GLM-5.3-Flash': 128000,
  'GLM-5.3': 128000,
  'Kimi K3': 131072,
  'MiMo-V2.6-Pro': 131072,
  'MiMo-V2.6-Flash': 131072,
  'Qwen4-35B-A3B-Uncensored': 65536,
};

export function applyOpenferenceChatParameters(
  request: ChatRequest,
  body: ResponsesRequest,
  provider: GatewayProvider,
): void {
  if (!isOpenferenceHost(provider.baseURL ?? '')) return;
  const maxTokens =
    provider.models.find((entry) => entry.id === body.model)?.maxTokens ?? MAX_TOKENS[body.model];
  if (typeof body.max_output_tokens !== 'number' && maxTokens !== undefined)
    request[provider.compat?.maxTokensField ?? 'max_completion_tokens'] = maxTokens;
  const effort = request.reasoning_effort;
  if (effort === 'none') {
    request.thinking = { type: 'disabled' };
    delete request.reasoning_effort;
  } else if (
    (body.model === 'MiMo-V2.6-Pro' || body.model === 'MiMo-V2.6-Flash') &&
    typeof effort === 'string'
  ) {
    request.thinking = { type: 'enabled' };
    delete request.reasoning_effort;
  }
}

export function applyOpenferenceResponsesParameters(
  body: ResponsesRequest,
  provider: GatewayProvider,
): ResponsesRequest {
  if (!isOpenferenceHost(provider.baseURL ?? '')) return body;
  const maxTokens =
    provider.models.find((entry) => entry.id === body.model)?.maxTokens ?? MAX_TOKENS[body.model];
  const adjusted =
    typeof body.max_output_tokens === 'number' || maxTokens === undefined
      ? body
      : { ...body, max_output_tokens: maxTokens };
  if (!isObject(adjusted.reasoning) || typeof adjusted.reasoning.effort !== 'string')
    return adjusted;
  const effort = adjusted.reasoning.effort;
  const toggleOnly = body.model === 'MiMo-V2.6-Pro' || body.model === 'MiMo-V2.6-Flash';
  if (effort !== 'none' && !toggleOnly) return adjusted;
  const reasoning: JsonObject = { ...adjusted.reasoning, enabled: effort !== 'none' };
  delete reasoning.effort;
  return { ...adjusted, reasoning };
}
