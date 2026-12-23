import { effectiveCompat, isNokeepHost } from './providers.js';
import type { ChatRequest, GatewayProvider, ResponsesRequest } from './types.js';

const DEEPSEEK_MODELS = new Set([
  'deepseek-v4.1-flash-1214-uncensored',
  'deepseek-v4.1-flash-1214-unbound',
  'deepseek-v4.1-flash-uncensored',
  'deepseek-v4.1-flash-1017-uncensored',
]);
const QWEN_MODELS = new Set(['qwen4-35b-a3b-uncensored', 'qwen4-35b-a3b-unbound']);
const GLM = 'glm-5.3-flash-uncensored';
const GEM = 'glistening-gem-31b-v2.2';

export function applyNokeepChatParameters(
  request: ChatRequest,
  body: ResponsesRequest,
  provider: GatewayProvider,
): void {
  if (!isNokeepHost(provider.baseURL ?? '')) return;
  const model = body.model;
  const deepseek = DEEPSEEK_MODELS.has(model);
  const qwen = QWEN_MODELS.has(model);
  // Nokeep defaults to 8192 tokens including reasoning unless a budget is sent.
  const maxTokens =
    provider.models.find((entry) => entry.id === model)?.maxTokens ??
    (deepseek || model === GLM ? 131072 : qwen ? 32768 : model === GEM ? 16384 : undefined);
  if (typeof body.max_output_tokens !== 'number' && maxTokens !== undefined) {
    request[effectiveCompat(provider).maxTokensField ?? 'max_tokens'] = maxTokens;
  }
  if (deepseek) {
    request.temperature ??= 1;
    request.top_p ??= 0.95;
  }
  delete request.thinking;
  const effort =
    request.reasoning_effort ??
    (typeof body.reasoning === 'object' &&
    body.reasoning !== null &&
    !Array.isArray(body.reasoning) &&
    'effort' in body.reasoning
      ? body.reasoning.effort
      : undefined);
  if (effort === 'none') request.reasoning_effort = 'none';
  if (model === GEM) request.reasoning_effort = 'none';
  else if (typeof effort === 'string') {
    if (model === GLM && effort === 'none') request.reasoning_effort = 'low';
    else if ((deepseek || qwen || model === GLM) && effort === 'minimal')
      request.reasoning_effort = 'low';
    else if ((deepseek || qwen || model === GLM) && effort === 'medium')
      request.reasoning_effort = 'high';
    else if ((qwen || model === GLM) && effort === 'xhigh') request.reasoning_effort = 'high';
    else if (qwen && effort === 'max') request.reasoning_effort = 'high';
  }
  if (
    (deepseek || qwen || model === GLM || model === GEM) &&
    request.tools !== undefined &&
    typeof body.parallel_tool_calls === 'boolean'
  )
    request.parallel_tool_calls = body.parallel_tool_calls;
  if (
    model === GEM &&
    typeof request.tool_choice === 'object' &&
    request.tool_choice !== null &&
    request.tools !== undefined
  )
    request.tool_choice = 'auto';
  if (model === GLM && typeof body.prompt_cache_key === 'string')
    request.prompt_cache_key = body.prompt_cache_key;
}
