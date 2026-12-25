import {
  effectiveCompat,
  isComputeCheapChatHost,
  isComputeCheapMessagesHost,
} from './providers.js';
import type { ChatRequest, GatewayProvider, ResponsesRequest } from './types.js';

const MAX_TOKENS: Readonly<Record<string, number>> = {
  'deepseek-v4.1-flash-1214-uncensored': 393216,
};

export function applyComputeCheapChatParameters(
  request: ChatRequest,
  body: ResponsesRequest,
  provider: GatewayProvider,
): void {
  if (!isComputeCheapChatHost(provider.baseURL ?? '')) return;
  const model = body.model;
  const maxTokens =
    provider.models.find((entry) => entry.id === model)?.maxTokens ?? MAX_TOKENS[model];
  if (typeof body.max_output_tokens !== 'number' && maxTokens !== undefined) {
    request[effectiveCompat(provider).maxTokensField ?? 'max_tokens'] = maxTokens;
  }
  delete request.thinking;
  const effort =
    (typeof body.reasoning === 'object' &&
    body.reasoning !== null &&
    !Array.isArray(body.reasoning) &&
    'effort' in body.reasoning &&
    typeof body.reasoning.effort === 'string'
      ? body.reasoning.effort
      : undefined) ?? request.reasoning_effort;
  // Thinking is off by default on Compute Cheap; omit reasoning_effort when disabled.
  if (effort === 'none') {
    delete request.reasoning_effort;
  } else if (typeof effort === 'string') {
    if (effort === 'minimal') request.reasoning_effort = 'low';
    else if (effort === 'medium' || effort === 'xhigh') request.reasoning_effort = 'high';
    else request.reasoning_effort = effort;
  }
  if (request.tools !== undefined && typeof body.parallel_tool_calls === 'boolean') {
    request.parallel_tool_calls = body.parallel_tool_calls;
  }
}

export function computeCheapMessagesMaxTokens(
  body: ResponsesRequest,
  provider: GatewayProvider,
): number | undefined {
  if (!isComputeCheapMessagesHost(provider.baseURL ?? '')) return undefined;
  return MAX_TOKENS[body.model];
}
