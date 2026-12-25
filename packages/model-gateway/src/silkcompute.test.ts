import { describe, expect, it } from 'vitest';
import { toChatRequest } from './chat/request.js';
import { CODEX_SAMPLES, codexRequest } from './test-fixtures/codex.js';
import type { ChatRequest, GatewayProvider, MessagesRequest, ResponsesRequest } from './types.js';
import { prepareUpstream } from './upstream.js';

const DEEPSEEK = 'deepseek-v4.1-flash-1214-uncensored';
const HY4 = 'hy4-uncensored';

const silk = (patch: Partial<GatewayProvider> = {}): GatewayProvider => ({
  id: 'silkcompute',
  kind: 'openai-compatible',
  displayName: 'Silk Compute',
  api: 'openai-responses',
  baseURL: 'https://api.silkcompute.com',
  models: [{ id: DEEPSEEK }, { id: HY4 }],
  defaultModelId: DEEPSEEK,
  ...patch,
});

function prepare(body: ResponsesRequest, provider = silk()) {
  const prepared = prepareUpstream(provider, body);
  if (!prepared.ok) throw new Error(prepared.message);
  return prepared;
}

describe('Silk Compute 参数适配', () => {
  it.each(CODEX_SAMPLES)(
    '%s 在 Responses 路径补齐输出上限、摊平 custom / namespace 工具且不改输入',
    (sample) => {
      const body = { ...codexRequest(sample).body, model: DEEPSEEK };
      const original = structuredClone(body);
      const prepared = prepare(body);
      expect(prepared.mode).toBe('responses');
      expect(prepared.url).toBe('https://api.silkcompute.com/responses');
      const payload = prepared.payload as ResponsesRequest;
      expect(payload.max_output_tokens).toBe(131072);
      expect(payload.tools?.every((tool) => tool.type === 'function')).toBe(true);
      expect(body).toEqual(original);
    },
  );

  it('同时匹配根地址与 /v1 地址，按型号补 131072 / 65536 上限，显式预算优先', () => {
    for (const baseURL of ['https://api.silkcompute.com', 'https://api.silkcompute.com/v1']) {
      const ds = prepare(
        { ...codexRequest('1-first-turn').body, model: DEEPSEEK },
        silk({ baseURL }),
      );
      expect((ds.payload as ResponsesRequest).max_output_tokens, baseURL).toBe(131072);

      const hy4 = prepare(
        { ...codexRequest('1-first-turn').body, model: HY4 },
        silk({ baseURL, api: 'openai-completions' }),
      );
      expect((hy4.payload as ChatRequest).max_tokens, baseURL).toBe(65536);
    }

    expect(
      (
        prepare({
          ...codexRequest('1-first-turn').body,
          model: DEEPSEEK,
          max_output_tokens: 16,
        }).payload as ResponsesRequest
      ).max_output_tokens,
    ).toBe(16);

    for (const baseURL of [
      'https://silkcompute.com',
      'http://api.silkcompute.com',
      'https://api.silkcompute.com/v2',
      'https://api.silkcompute.com.evil.test/v1',
    ]) {
      expect(
        prepare({ ...codexRequest('1-first-turn').body, model: DEEPSEEK }, silk({ baseURL }))
          .payload,
      ).not.toHaveProperty('max_output_tokens');
    }
  });

  it('Responses 与 Chat 均按官方规则归一思考档位（minimal→low, medium→high, xhigh→max）', () => {
    const cases = [
      ['none', 'none'],
      ['minimal', 'low'],
      ['low', 'low'],
      ['medium', 'high'],
      ['high', 'high'],
      ['xhigh', 'max'],
      ['max', 'max'],
    ] as const;

    for (const [effort, expected] of cases) {
      const resp = prepare({
        ...codexRequest('1-first-turn').body,
        model: DEEPSEEK,
        reasoning: { effort },
      }).payload as ResponsesRequest;
      expect((resp.reasoning as { effort: string }).effort, `resp/${effort}`).toBe(expected);

      const chat = toChatRequest(
        { ...codexRequest('1-first-turn').body, model: DEEPSEEK, reasoning: { effort } },
        silk({ api: 'openai-completions', compat: { thinkingFormat: 'deepseek' } }),
      ).request;
      expect(chat.reasoning_effort, `chat/${effort}`).toBe(expected);
      expect(chat, `chat/${effort}`).not.toHaveProperty('thinking');
    }
  });

  it('Chat 有工具时转发 parallel_tool_calls；Messages 路径对齐 32768 max 预算阈值', () => {
    const chatWithTools = toChatRequest(
      { ...codexRequest('1-first-turn').body, model: DEEPSEEK, parallel_tool_calls: true },
      silk({ api: 'openai-completions' }),
    );
    expect(chatWithTools.request.parallel_tool_calls).toBe(true);
    expect(chatWithTools.dropped).not.toContain('field:parallel_tool_calls');

    const msg = prepare(
      { ...codexRequest('1-first-turn').body, model: DEEPSEEK, reasoning: { effort: 'max' } },
      silk({ api: 'anthropic-messages' }),
    );
    expect(msg.mode).toBe('messages');
    expect(msg.url).toBe('https://api.silkcompute.com/v1/messages');
    const payload = msg.payload as MessagesRequest;
    expect(payload.max_tokens).toBe(131072);
    expect(payload.thinking).toEqual({ type: 'enabled', budget_tokens: 32768 });
    expect(payload.output_config).toEqual({ effort: 'max' });

    const msgXhigh = prepare(
      { ...codexRequest('1-first-turn').body, model: HY4, reasoning: { effort: 'xhigh' } },
      silk({ api: 'anthropic-messages' }),
    ).payload as MessagesRequest;
    expect(msgXhigh.max_tokens).toBe(65536);
    expect(msgXhigh.thinking).toEqual({ type: 'enabled', budget_tokens: 32768 });
    expect(msgXhigh.output_config).toEqual({ effort: 'max' });
  });
});
