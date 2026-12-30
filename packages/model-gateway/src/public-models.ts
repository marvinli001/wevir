import { isChutesHost, isNearAIHost, isOpenUncensoredHost } from './providers.js';
import { isObject } from './tools.js';
import type { ChatRequest, GatewayProvider, JsonObject, ResponsesRequest } from './types.js';

function outputLimit(provider: GatewayProvider, id: string): number | undefined {
  const model = provider.models.find((m) => m.id === id);
  // A catalog may advertise the entire context as output, leaving no room for the prompt.
  if (model?.contextWindow && model.maxTokens && model.maxTokens >= model.contextWindow) return;
  return model?.maxTokens;
}

function threeLevels(effort: string): string {
  if (['none', 'minimal'].includes(effort)) return 'low';
  if (['medium', 'xhigh'].includes(effort)) return 'high';
  return effort === 'ultra' ? 'max' : effort;
}

function openUncensoredEffort(model: string, effort: string): string | undefined {
  if (effort === 'none') return effort;
  if (/^(?:deepseek-|kimi-k3|glm-5\.3)/i.test(model)) return threeLevels(effort);
  if (/^qwen4-35b-a3b-uncensored/i.test(model)) return qwen4Effort(effort);
  if (/^inkling-2-small/i.test(model)) return;
  return effort;
}

function qwen4Effort(effort: string): string {
  if (effort === 'minimal' || effort === 'low') return 'low';
  return effort === 'medium' || effort === 'high' ? 'high' : 'xhigh';
}

function templateParameters(name: string, effort: string): JsonObject {
  if (/^gpt-oss-/i.test(name)) {
    return {
      reasoning_effort:
        effort === 'medium' ? effort : threeLevels(effort) === 'low' ? 'low' : 'high',
    };
  }
  if (/^GLM-5\.[34]/i.test(name)) return { reasoning_effort: threeLevels(effort) };
  if (effort === 'none') return { enable_thinking: false };
  if (/^DeepSeek-V4/i.test(name))
    return { enable_thinking: true, reasoning_effort: threeLevels(effort) };
  if (/^GLM-5\.2/i.test(name))
    return {
      enable_thinking: true,
      reasoning_effort: ['max', 'xhigh', 'ultra'].includes(effort) ? 'max' : 'high',
    };
  if (/^Qwen3\.8-27B/i.test(name))
    return {
      enable_thinking: true,
      reasoning_effort: ['minimal', 'low'].includes(effort)
        ? 'low'
        : effort === 'medium'
          ? 'medium'
          : 'xhigh',
    };
  if (/^Qwen4-/i.test(name))
    return { enable_thinking: true, reasoning_effort: qwen4Effort(effort) };
  return { enable_thinking: true };
}

export function applyPublicChatParameters(
  request: ChatRequest,
  body: ResponsesRequest,
  provider: GatewayProvider,
): void {
  const base = provider.baseURL ?? '';
  const openUncensored = isOpenUncensoredHost(base);
  const near = isNearAIHost(base);
  if (!openUncensored && !near && !isChutesHost(base)) return;
  const model = body.model;
  const limit = outputLimit(provider, model);
  if (typeof body.max_output_tokens !== 'number' && limit !== undefined)
    request[provider.compat?.maxTokensField ?? (near ? 'max_completion_tokens' : 'max_tokens')] =
      limit;
  if (request.tools && typeof body.parallel_tool_calls === 'boolean')
    request.parallel_tool_calls = body.parallel_tool_calls;
  for (const key of [
    'stop',
    'seed',
    'top_k',
    'min_p',
    'frequency_penalty',
    'presence_penalty',
    'repetition_penalty',
  ]) {
    if (body[key] !== undefined) request[key] = body[key];
  }
  if (openUncensored && isObject(body.routing)) request.routing = body.routing;
  const kwargs = isObject(body.chat_template_kwargs) ? body.chat_template_kwargs : undefined;
  if (!openUncensored && kwargs) request.chat_template_kwargs = kwargs;
  if (
    near &&
    (typeof body.thinking_token_budget === 'number' || body.thinking_token_budget === null)
  )
    request.thinking_token_budget = body.thinking_token_budget;
  const effort =
    request.reasoning_effort ??
    body.reasoning_effort ??
    (openUncensored && isObject(body.reasoning) && body.reasoning.enabled === false
      ? 'none'
      : undefined);
  // Chutes rejects forced calls when Kimi K2.7 is thinking (the default).
  if (
    isChutesHost(base) &&
    /^moonshotai\/Kimi-K2\.7/i.test(model) &&
    provider.compat?.toolChoice === undefined &&
    (request.tool_choice === 'required' || isObject(request.tool_choice)) &&
    (kwargs?.enable_thinking ?? kwargs?.thinking ?? effort !== 'none')
  )
    request.tool_choice = 'auto';
  if (provider.compat?.thinkingFormat !== undefined) return;
  if (typeof effort !== 'string') return;
  delete request.reasoning_effort;
  if (provider.models.find((m) => m.id === model)?.reasoningEfforts?.length === 0) return;
  if (openUncensored) {
    const normalized = openUncensoredEffort(model, effort);
    if (normalized) request.reasoning_effort = normalized;
    return;
  }
  if (near && model === 'z-ai/glm-5.3-flash') {
    // NEAR treats "high" as minimal. Budget is the only monotonic control.
    if (request.thinking_token_budget !== undefined) return;
    const budgets: Record<string, number | null> = {
      none: 0,
      minimal: 512,
      low: 1024,
      medium: 8192,
      high: 16384,
      xhigh: 32768,
      max: null,
      ultra: null,
    };
    const budget = budgets[effort];
    const max = request.max_completion_tokens ?? request.max_tokens;
    if (budget !== undefined)
      request.thinking_token_budget =
        typeof max === 'number' && budget !== null
          ? Math.min(budget, Math.max(0, max - 1))
          : budget;
    return;
  }
  const name = model.split('/').at(-1) ?? model;
  if (/^Kimi-K3/i.test(name) || (near && /^(?:deepseek\/|z-ai\/glm-5\.3$)/i.test(model))) {
    request.reasoning_effort = threeLevels(effort);
  } else if (near && /^(?:openai|anthropic|google|x-ai)\//i.test(model)) {
    request.reasoning_effort = effort;
  } else {
    const params = templateParameters(name, effort);
    if (kwargs?.thinking !== undefined) delete params.enable_thinking;
    if ((kwargs?.enable_thinking ?? kwargs?.thinking) === false) delete params.reasoning_effort;
    request.chat_template_kwargs = { ...params, ...kwargs };
  }
}

export function applyPublicResponsesParameters(
  body: ResponsesRequest,
  provider: GatewayProvider,
): ResponsesRequest {
  const base = provider.baseURL ?? '';
  const openUncensored = isOpenUncensoredHost(base);
  if (!openUncensored && !isNearAIHost(base)) return body;
  const next = { ...body };
  delete next.previous_response_id;
  delete next.conversation;
  if (openUncensored) delete next.store;
  else next.store = false;
  const limit = outputLimit(provider, body.model);
  if (typeof body.max_output_tokens !== 'number' && limit !== undefined)
    next.max_output_tokens = limit;
  if (!openUncensored && body.model.startsWith('openai/')) return next;
  delete next.include;
  delete next.prompt_cache_key;
  if (isObject(body.reasoning)) {
    const effort =
      body.reasoning.effort ??
      (openUncensored && body.reasoning.enabled === false ? 'none' : undefined);
    delete next.reasoning;
    if (
      typeof effort === 'string' &&
      provider.models.find((m) => m.id === body.model)?.reasoningEfforts?.length !== 0
    ) {
      const normalized = openUncensored ? openUncensoredEffort(body.model, effort) : effort;
      if (normalized) next.reasoning = { effort: normalized };
    }
  }
  return next;
}
