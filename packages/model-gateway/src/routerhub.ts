import { effectiveCompat, isRouterHubHost } from './providers.js';
import { isObject } from './tools.js';
import type {
  ChatContentPart,
  ChatRequest,
  GatewayProvider,
  MessagesBlock,
  MessagesRequest,
  ResponsesRequest,
} from './types.js';

/** Published `maxOutputTokens` from https://routerhub.si/models.json (plus DeepSeek compat aliases). */
const MAX_TOKENS: Readonly<Record<string, number>> = {
  'gpt-6.3-astra': 128000,
  'gpt-6.2-sol': 128000,
  'gpt-6.1-terra': 128000,
  'claude-fable-5-2': 128000,
  'claude-opus-5-6': 128000,
  'claude-opus-5-5': 128000,
  'claude-sonnet-5-6': 128000,
  'claude-sonnet-5-5': 128000,
  'claude-haiku-5-5': 128000,
  'gemini-4-carbon': 65536,
  'gemini-4-argon': 65536,
  'gemini-4-neon': 65536,
  'gemini-4-hydrogen': 65536,
  'gemini-4-helium': 65536,
  'deepseek-v4-pro': 384000,
  'deepseek-v4-pro-abliterated': 128000,
  'deepseek-v4.1-flash-1214': 384000,
  'deepseek-v4.1-flash': 384000,
  'deepseek-v4.1-flash-1017': 384000,
  'deepseek-v4.1-flash-1214-uncensored': 384000,
  'deepseek-v4.1-flash-uncensored': 384000,
  'deepseek-v4.1-flash-1017-uncensored': 384000,
  'deepseek-v4.1-flash-1214-abliterated': 131072,
  'deepseek-v4.1-flash-abliterated': 131072,
  'deepseek-v4.1-flash-1017-abliterated': 131072,
  'glm-5.4': 128000,
  'glm-5.4-uncensored': 128000,
  'glm-5.4-abliterated': 131072,
  'glm-5.3': 128000,
  'glm-5.3-abliterated': 131072,
  'glm-5.3-flash': 128000,
  'glm-5.3-flash-abliterated': 131072,
  'qwen4-max': 131072,
  'qwen4-abliterated': 128000,
  'qwen3.8-max': 131000,
  'qwen3.8-max-uncensored': 131000,
  // RouterHub publishes 1,048,576 (= full context) for kimi-k3.1-pro; cap auto-budget at 131,072 so prompts fit.
  'kimi-k3.1-pro': 131072,
  'abliterated-model-large-flash': 128000,
  'abliterated-model-large-v2': 128000,
  'gemma-4-31b': 128000,
  'gemma-4-26b': 131072,
  'gemma-4-26b-uncensored': 65536,
  'muse-spark-1.3': 131072,
};

const SAFE_CONTEXT_EQUAL_CAP = 131072;
const GLM_54_ABLITERATED = 'glm-5.4-abliterated';

function routerHubDefaultMaxTokens(model: string, provider: GatewayProvider): number | undefined {
  const entry = provider.models.find((candidate) => candidate.id === model);
  if (entry?.maxTokens !== undefined) {
    if (entry.contextWindow !== undefined && entry.maxTokens >= entry.contextWindow) {
      return Math.min(entry.maxTokens, MAX_TOKENS[model] ?? SAFE_CONTEXT_EQUAL_CAP);
    }
    return entry.maxTokens;
  }
  return MAX_TOKENS[model];
}

function stripRemoteChatImages(content: ChatContentPart[]): string | ChatContentPart[] {
  const kept = content.filter(
    (part) => part.type !== 'image_url' || part.image_url.url.startsWith('data:'),
  );
  if (kept.length === content.length) return content;
  if (kept.every((part) => part.type === 'text')) {
    return kept.map((part) => (part.type === 'text' ? part.text : '')).join('');
  }
  return kept;
}

function stripRemoteMessageBlocks(blocks: MessagesBlock[]): MessagesBlock[] {
  const kept: MessagesBlock[] = [];
  for (const block of blocks) {
    if (block.type === 'image' && isObject(block.source) && block.source.type === 'url') {
      continue;
    }
    if (block.type === 'tool_result' && Array.isArray(block.content)) {
      const inner = stripRemoteMessageBlocks(block.content as MessagesBlock[]);
      kept.push(inner.length === block.content.length ? block : { ...block, content: inner });
      continue;
    }
    kept.push(block);
  }
  return kept;
}

export function applyRouterHubChatParameters(
  request: ChatRequest,
  body: ResponsesRequest,
  provider: GatewayProvider,
): void {
  if (!isRouterHubHost(provider.baseURL ?? '')) return;
  const maxTokens = routerHubDefaultMaxTokens(body.model, provider);
  if (typeof body.max_output_tokens !== 'number' && maxTokens !== undefined) {
    request[effectiveCompat(provider).maxTokensField ?? 'max_tokens'] = maxTokens;
  }
  for (const message of request.messages) {
    if (Array.isArray(message.content)) {
      message.content = stripRemoteChatImages(message.content);
    }
  }
  if (body.model === GLM_54_ABLITERATED) {
    delete request.thinking;
    const effort =
      (isObject(body.reasoning) && typeof body.reasoning.effort === 'string'
        ? body.reasoning.effort
        : undefined) ?? request.reasoning_effort;
    if (typeof effort === 'string') {
      if (effort === 'none' || effort === 'minimal') request.reasoning_effort = 'low';
      else if (effort === 'medium' || effort === 'xhigh') request.reasoning_effort = 'high';
      else request.reasoning_effort = effort;
    }
  }
}

export function applyRouterHubResponsesParameters(
  body: ResponsesRequest,
  provider: GatewayProvider,
): ResponsesRequest {
  if (!isRouterHubHost(provider.baseURL ?? '')) return body;
  const maxTokens = routerHubDefaultMaxTokens(body.model, provider);
  if (typeof body.max_output_tokens === 'number' || maxTokens === undefined) return body;
  return { ...body, max_output_tokens: maxTokens };
}

export function routerHubMessagesMaxTokens(
  body: ResponsesRequest,
  provider: GatewayProvider,
): number | undefined {
  if (!isRouterHubHost(provider.baseURL ?? '')) return undefined;
  return routerHubDefaultMaxTokens(body.model, provider);
}

export function applyRouterHubMessagesParameters(
  request: MessagesRequest,
  provider: GatewayProvider,
): void {
  if (!isRouterHubHost(provider.baseURL ?? '')) return;
  for (const message of request.messages) {
    message.content = stripRemoteMessageBlocks(message.content);
  }
}
