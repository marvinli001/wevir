import { describe, expect, it } from 'vitest';
import { toChatRequest } from './chat/request.js';
import { CODEX_SAMPLES, type CodexSample, codexRequest } from './test-fixtures/codex.js';
import type { ChatRequest, GatewayProvider, MessagesRequest, ResponsesRequest } from './types.js';
import { prepareUpstream } from './upstream.js';

const DEEPSEEK = 'deepseek-v4.1-flash-1214-uncensored';
const CHAT_BASE_URL = 'https://inference.compute.cheap/v1';
const MESSAGES_BASE_URL = 'https://inference.compute.cheap/anthropic';

const computeCheap = (patch: Partial<GatewayProvider> = {}): GatewayProvider => ({
  id: 'compute-cheap',
  kind: 'openai-compatible',
  displayName: 'Compute Cheap',
  api: 'openai-completions',
  baseURL: CHAT_BASE_URL,
  models: [{ id: DEEPSEEK }],
  defaultModelId: DEEPSEEK,
  ...patch,
});

const request = (
  model: string,
  patch: Partial<ResponsesRequest> = {},
  sample: CodexSample = '1-first-turn',
): ResponsesRequest => ({
  ...codexRequest(sample).body,
  model,
  ...patch,
});

function prepareChat(provider: GatewayProvider, body: ResponsesRequest): ChatRequest {
  const prepared = prepareUpstream(provider, body);
  if (!prepared.ok) throw new Error(prepared.message);
  expect(prepared.mode).toBe('chat');
  return prepared.payload as ChatRequest;
}

describe('Compute Cheap 参数适配', () => {
  it.each(CODEX_SAMPLES)('%s 补齐 DeepSeek 输出上限 393216 且不改动输入', (sample) => {
    const body = request(DEEPSEEK, {}, sample);
    const original = structuredClone(body);
    const upstream = prepareChat(computeCheap(), body);

    expect(upstream.max_tokens).toBe(393216);
    expect(upstream).not.toHaveProperty('temperature');
    expect(upstream).not.toHaveProperty('top_p');
    expect(body).toEqual(original);
  });

  it('显式 max_output_tokens、模型配置与 compat.maxTokensField 按优先级生效', () => {
    const configured = computeCheap({ models: [{ id: DEEPSEEK, maxTokens: 65536 }] });
    expect(toChatRequest(request(DEEPSEEK), configured).request.max_tokens).toBe(65536);
    expect(
      toChatRequest(request(DEEPSEEK, { max_output_tokens: 16 }), configured).request.max_tokens,
    ).toBe(16);

    const compat = computeCheap({ compat: { maxTokensField: 'max_completion_tokens' } });
    expect(toChatRequest(request(DEEPSEEK), compat).request.max_completion_tokens).toBe(393216);
    expect(
      toChatRequest(request(DEEPSEEK, { max_output_tokens: 4096 }), compat).request
        .max_completion_tokens,
    ).toBe(4096);
  });

  it('思考关闭时省略 reasoning_effort，开启时归一到 low / high / max 且不发 thinking', () => {
    const off = toChatRequest(
      request(DEEPSEEK, { reasoning: { effort: 'none' } }),
      computeCheap(),
    ).request;
    expect(off).not.toHaveProperty('reasoning_effort');
    expect(off).not.toHaveProperty('thinking');

    const cases = [
      ['minimal', 'low'],
      ['low', 'low'],
      ['medium', 'high'],
      ['high', 'high'],
      ['xhigh', 'high'],
      ['max', 'max'],
    ] as const;
    for (const [effort, expected] of cases) {
      const chat = toChatRequest(
        request(DEEPSEEK, { reasoning: { effort } }),
        computeCheap({ compat: { thinkingFormat: 'deepseek' } }),
      ).request;
      expect(chat.reasoning_effort, effort).toBe(expected);
      expect(chat, effort).not.toHaveProperty('thinking');
    }
  });

  it('仅在有工具时转发 parallel_tool_calls，且仅匹配官方地址', () => {
    const withTools = toChatRequest(
      request(DEEPSEEK, { parallel_tool_calls: false }),
      computeCheap(),
    );
    expect(withTools.request.parallel_tool_calls).toBe(false);
    expect(withTools.dropped).not.toContain('field:parallel_tool_calls');

    const withoutTools = toChatRequest(
      request(DEEPSEEK, { tools: [], parallel_tool_calls: true }),
      computeCheap(),
    );
    expect(withoutTools.request).not.toHaveProperty('parallel_tool_calls');
    expect(withoutTools.dropped).toContain('field:parallel_tool_calls');

    const unknown = toChatRequest(request('custom-model'), computeCheap()).request;
    expect(unknown).not.toHaveProperty('max_tokens');

    for (const baseURL of [
      'https://proxy.example/v1',
      'http://inference.compute.cheap/v1',
      'https://compute.cheap/v1',
      'https://inference.compute.cheap/v2',
    ]) {
      const chat = toChatRequest(request(DEEPSEEK), computeCheap({ baseURL })).request;
      expect(chat, baseURL).not.toHaveProperty('max_tokens');
    }
  });

  it('Anthropic Messages 路径同样按官方地址补齐 DeepSeek 输出上限 393216', () => {
    const provider = computeCheap({
      api: 'anthropic-messages',
      baseURL: MESSAGES_BASE_URL,
    });
    const prepared = prepareUpstream(
      provider,
      request(DEEPSEEK, { reasoning: { effort: 'high' } }),
    );
    if (!prepared.ok) throw new Error(prepared.message);
    expect(prepared.mode).toBe('messages');
    expect(prepared.url).toBe('https://inference.compute.cheap/anthropic/v1/messages');
    const payload = prepared.payload as MessagesRequest;
    expect(payload.max_tokens).toBe(393216);
    expect(payload.thinking).toEqual({ type: 'enabled', budget_tokens: 16000 });
  });
});
