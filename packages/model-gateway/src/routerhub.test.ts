import { describe, expect, it } from 'vitest';
import { toChatRequest } from './chat/request.js';
import { CODEX_SAMPLES, codexRequest } from './test-fixtures/codex.js';
import type { ChatRequest, GatewayProvider, MessagesRequest, ResponsesRequest } from './types.js';
import { prepareUpstream } from './upstream.js';

const BASE_URL = 'https://routerhub.si/v1';

const routerhub = (patch: Partial<GatewayProvider> = {}): GatewayProvider => ({
  id: 'routerhub',
  kind: 'openai-compatible',
  displayName: 'RouterHub',
  api: 'openai-completions',
  baseURL: BASE_URL,
  models: [
    { id: 'deepseek-v4.1-flash-1214-uncensored' },
    { id: 'kimi-k3.1-pro', contextWindow: 1048576, maxTokens: 1048576 },
    { id: 'glm-5.4-abliterated' },
    { id: 'gpt-6.3-astra', api: 'openai-responses' },
    { id: 'claude-opus-5-6', api: 'anthropic-messages' },
  ],
  defaultModelId: 'deepseek-v4.1-flash-1214-uncensored',
  ...patch,
});

function prepare(body: ResponsesRequest, provider = routerhub()) {
  const prepared = prepareUpstream(provider, body);
  if (!prepared.ok) throw new Error(prepared.message);
  return prepared;
}

describe('RouterHub 参数适配', () => {
  it.each(CODEX_SAMPLES)(
    '%s 补齐 DeepSeek 1214 Uncensored 完整上限 384000 且不改输入',
    (sample) => {
      const body = { ...codexRequest(sample).body, model: 'deepseek-v4.1-flash-1214-uncensored' };
      const original = structuredClone(body);
      const prepared = prepare(body);
      expect(prepared.mode).toBe('chat');
      expect(prepared.url).toBe('https://routerhub.si/v1/chat/completions');
      expect((prepared.payload as ChatRequest).max_tokens).toBe(384000);
      expect(body).toEqual(original);
    },
  );

  it('按模型目录补输出预算，并将 kimi-k3.1-pro 自动预算封顶在 131072 避免顶满上下文', () => {
    for (const [model, expected] of [
      ['deepseek-v4.1-flash-1214', 384000],
      ['deepseek-v4.1-flash-uncensored', 384000],
      ['deepseek-v4.1-flash-1214-abliterated', 131072],
      ['deepseek-v4-pro', 384000],
      ['glm-5.4-abliterated', 131072],
      ['glm-5.4-uncensored', 128000],
      ['qwen4-max', 131072],
      ['kimi-k3.1-pro', 131072],
      ['gemini-4-neon', 65536],
    ] as const) {
      const chat = toChatRequest(
        { ...codexRequest('1-first-turn').body, model },
        routerhub(),
      ).request;
      expect(chat.max_tokens, model).toBe(expected);
    }

    // Explicit max_output_tokens always wins.
    const explicit = toChatRequest(
      { ...codexRequest('1-first-turn').body, model: 'kimi-k3.1-pro', max_output_tokens: 4096 },
      routerhub(),
    ).request;
    expect(explicit.max_tokens).toBe(4096);
  });

  it('同一官方地址按模型级 api 自动切分 Chat / Responses / Messages，且 Responses 保守摊平工具', () => {
    const base = codexRequest('1-first-turn').body;
    const gpt = prepare({ ...base, model: 'gpt-6.3-astra', tool_choice: 'required' });
    expect(gpt.mode).toBe('responses');
    expect(gpt.url).toBe('https://routerhub.si/v1/responses');
    const gptPayload = gpt.payload as ResponsesRequest;
    expect(gptPayload.max_output_tokens).toBe(128000);
    expect(gptPayload.tool_choice).toBe('auto');
    expect(gpt.dialects).toContain('flatten-custom-tools');
    expect(gpt.dialects).toContain('flatten-namespace-tools');
    expect(gptPayload.tools?.every((tool) => tool.type === 'function')).toBe(true);

    const claude = prepare({ ...base, model: 'claude-opus-5-6' });
    expect(claude.mode).toBe('messages');
    expect(claude.url).toBe('https://routerhub.si/v1/messages');
    expect((claude.payload as MessagesRequest).max_tokens).toBe(128000);
  });

  it('三条协议路径均过滤远程 HTTP 图片 URL，保留内联 base64 data URL', () => {
    const imageInput = [
      {
        type: 'message',
        role: 'user',
        content: [
          { type: 'input_text', text: 'look' },
          { type: 'input_image', image_url: 'https://example.com/remote.png' },
          { type: 'input_image', image_url: 'data:image/png;base64,AAAA' },
        ],
      },
    ];

    const chat = prepare({
      model: 'deepseek-v4.1-flash-1214-uncensored',
      input: imageInput,
    }).payload as ChatRequest;
    const chatParts = chat.messages[0]?.content;
    expect(Array.isArray(chatParts)).toBe(true);
    expect(chatParts).toEqual([
      { type: 'text', text: 'look' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
    ]);

    const resp = prepare({
      model: 'gpt-6.3-astra',
      input: imageInput,
    }).payload as ResponsesRequest;
    expect((resp.input as Array<{ content?: unknown[] }>)[0]?.content).toEqual([
      { type: 'input_text', text: 'look' },
      { type: 'input_image', image_url: 'data:image/png;base64,AAAA' },
    ]);

    const msg = prepare({
      model: 'claude-opus-5-6',
      input: imageInput,
    }).payload as MessagesRequest;
    expect(msg.messages[0]?.content).toEqual([
      { type: 'text', text: 'look' },
      {
        type: 'image',
        source: { type: 'base64', media_type: 'image/png', data: 'AAAA' },
        cache_control: { type: 'ephemeral' },
      },
    ]);
  });

  it('glm-5.4-abliterated 档位归一到 low / high / max；非官方地址不注入预算', () => {
    for (const [effort, expected] of [
      ['none', 'low'],
      ['minimal', 'low'],
      ['low', 'low'],
      ['medium', 'high'],
      ['high', 'high'],
      ['xhigh', 'high'],
      ['max', 'max'],
    ] as const) {
      const chat = toChatRequest(
        {
          ...codexRequest('1-first-turn').body,
          model: 'glm-5.4-abliterated',
          reasoning: { effort },
        },
        routerhub(),
      ).request;
      expect(chat.reasoning_effort, effort).toBe(expected);
    }

    for (const baseURL of [
      'https://proxy.example/v1',
      'http://routerhub.si/v1',
      'https://routerhub.si/v2',
    ]) {
      const chat = toChatRequest(
        { ...codexRequest('1-first-turn').body, model: 'deepseek-v4.1-flash-1214-uncensored' },
        routerhub({ baseURL }),
      ).request;
      expect(chat, baseURL).not.toHaveProperty('max_tokens');
    }
  });
});
