import { describe, expect, it } from 'vitest';
import { toChatRequest } from './chat/request.js';
import { testProvider } from './provider-test.js';
import { codexProblems, codexRequest, doneItems, parseEvents } from './test-fixtures/codex.js';
import type { GatewayProvider, ResponsesItem, ResponsesRequest } from './types.js';
import { prepareUpstream } from './upstream.js';

const ou = 'https://api.openuncensored.com/v1';
const chutes = 'https://llm.chutes.ai/v1';
const near = 'https://cloud-api.near.ai/v1';
const deepseek = 'deepseek-ai/DeepSeek-V4.1-Flash-1214-TEE';
const flash = 'z-ai/glm-5.3-flash';
const uncensored = 'deepseek-v4.1-flash-1214-uncensored';

function provider(
  baseURL: string,
  model: string,
  patch: Partial<GatewayProvider> = {},
): GatewayProvider {
  return {
    kind: 'openai-compatible',
    id: 'demo',
    displayName: 'Demo',
    api: 'openai-completions',
    baseURL,
    apiKey: 'synthetic-key',
    defaultModelId: model,
    models: [{ id: model }],
    ...patch,
  };
}
function prepare(config: GatewayProvider, patch: Partial<ResponsesRequest> = {}) {
  const result = prepareUpstream(config, {
    model: config.defaultModelId,
    input: 'hello',
    stream: true,
    ...patch,
  });
  if (!result.ok) throw Error(result.message);
  return result;
}
function chat(base: string, model: string, effort: string, extra: Partial<ResponsesRequest> = {}) {
  return toChatRequest(
    { model, input: 'hello', reasoning: { effort }, ...extra },
    provider(base, model),
  ).request;
}

describe('OpenUncensored、Chutes 和 NEAR AI', () => {
  it.each([
    [ou, uncensored, 'max_tokens'],
    [chutes, deepseek, 'max_tokens'],
    [near, flash, 'max_completion_tokens'],
  ] as const)('%s 连接测试保留 16 token 限额和 Bearer 凭据', async (base, id, field) => {
    const calls: unknown[] = [];
    const result = await testProvider(
      provider(base, id, { models: [{ id, maxTokens: 65536 }] }),
      id,
      {
        fetch: async (url, init) => {
          calls.push({
            url,
            auth: new Headers(init?.headers).get('authorization'),
            body: JSON.parse(String(init?.body)),
          });
          return new Response(
            'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
            { headers: { 'content-type': 'text/event-stream' } },
          );
        },
      },
    );
    expect(calls).toMatchObject([
      {
        url: `${base}/chat/completions`,
        auth: 'Bearer synthetic-key',
        body: { model: id, stream: true, [field]: 16, stream_options: { include_usage: true } },
      },
    ]);
    expect(result.ok).toBe(true);
  });
  it.each([
    [ou, uncensored],
    [chutes, deepseek],
    [near, flash],
  ])('%s 流式工具调用、用量和思考回放', async (base, id) => {
    const config = provider(base, id);
    const body = {
      ...codexRequest('1-first-turn').body,
      model: id,
      tools: [
        {
          type: 'namespace',
          name: 'work',
          tools: [{ type: 'function', name: 'read', parameters: { type: 'object' } }],
        },
      ],
      parallel_tool_calls: false,
    };
    const first = prepare(config, body);
    expect(first.payload).toMatchObject({
      parallel_tool_calls: false,
      tools: [{ function: { name: 'work__read' } }],
    });
    const chunks = [
      { choices: [{ delta: { reasoning_content: 'checking' } }] },
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call-a',
                  type: 'function',
                  function: { name: 'work__read', arguments: '{}' },
                },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
      },
      {
        choices: [],
        usage: {
          prompt_tokens: 20,
          completion_tokens: 10,
          completion_tokens_details: { reasoning_tokens: 5 },
          prompt_tokens_details: { cached_tokens: 12 },
        },
      },
    ];
    const response = new Response(
      `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('')}data: [DONE]\n\n`,
    );
    let stream = '';
    for await (const chunk of first.translate(response, new AbortController().signal))
      stream += chunk;
    const events = parseEvents(stream);
    expect(codexProblems(events)).toEqual([]);
    expect(events.at(-1)?.response).toMatchObject({
      usage: {
        total_tokens: 30,
        output_tokens_details: { reasoning_tokens: 5 },
        input_tokens_details: { cached_tokens: 12 },
      },
    });
    const items = doneItems(events) as ResponsesItem[];
    expect(items.at(-1)).toMatchObject({
      type: 'function_call',
      name: 'read',
      namespace: 'work',
      call_id: 'call-a',
    });
    const next = prepare(config, {
      ...body,
      input: [...items, { type: 'function_call_output', call_id: 'call-a', output: 'ok' }],
    });
    expect(next.chat?.request.messages.slice(-2)).toMatchObject([
      { role: 'assistant', reasoning_content: 'checking', tool_calls: [{ id: 'call-a' }] },
      { role: 'tool', tool_call_id: 'call-a', content: 'ok' },
    ]);
  });
  it.each([ou, chutes, near])(
    '%s 连接测试区分余额与认证失败，遮盖服务端回显的凭据',
    async (base) => {
      const result = await testProvider(provider(base, 'm'), 'm', {
        fetch: async () =>
          Response.json(
            { error: { message: 'Insufficient credits synthetic-key' } },
            { status: 402 },
          ),
      });
      expect(result).toMatchObject({ ok: false, httpStatus: 402, reason: 'rate_limited' });
      expect(result.error?.message).not.toContain('synthetic-key');
    },
  );

  it('显式模板开关优先，OpenUncensored 的 Qwen4 使用自己的力度档位', () => {
    const kwargs = { enable_thinking: false, preserve_thinking: true };
    expect(
      chat(chutes, deepseek, 'high', { chat_template_kwargs: kwargs }).chat_template_kwargs,
    ).toEqual(kwargs);
    expect(chat(ou, 'qwen4-35b-a3b-uncensored', 'max').reasoning_effort).toBe('xhigh');
    expect(chat(ou, uncensored, 'high', { reasoning: { enabled: false } }).reasoning_effort).toBe(
      'none',
    );
  });

  it('OpenUncensored 保留扩展采样、路由与关闭思考，Messages 保留路由和停止串', () => {
    const params = {
      routing: { strategy: 'fastest' },
      min_p: 0.1,
      top_k: 12,
      repetition_penalty: 1.1,
      temperature: 0.7,
      top_p: 0.8,
      stop: ['stop'],
      seed: 0,
    };
    expect(chat(ou, uncensored, 'none', params)).toMatchObject({
      ...params,
      reasoning_effort: 'none',
    });
    expect(chat(ou, uncensored, 'medium').reasoning_effort).toBe('high');
    const result = prepare(provider(ou, uncensored, { api: 'anthropic-messages' }), {
      ...params,
      reasoning: { effort: 'high' },
      max_output_tokens: 4096,
    });
    expect(result.headers['x-api-key']).toBe('synthetic-key');
    expect(result.payload).toMatchObject({
      max_tokens: 4096,
      stop_sequences: ['stop'],
      routing: params.routing,
      thinking: { type: 'enabled', budget_tokens: 4095 },
    });
    expect(result.payload).not.toHaveProperty('output_config');
  });
  it('OpenUncensored Responses 摊平命名空间并保留自定义工具，不发送存储与历史引用', () => {
    const body = {
      ...codexRequest('1-first-turn').body,
      model: uncensored,
      previous_response_id: 'x',
      routing: { strategy: 'cheapest' },
    };
    const result = prepare(provider(ou, uncensored, { api: 'openai-responses' }), body);
    const payload = result.payload as ResponsesRequest;
    expect(payload).toMatchObject({ routing: body.routing, reasoning: { effort: 'high' } });
    for (const key of ['store', 'previous_response_id', 'include', 'prompt_cache_key'])
      expect(payload).not.toHaveProperty(key);
    expect(payload.tools?.some((t) => t.type === 'namespace')).toBe(false);
    expect(payload.tools?.some((t) => t.type === 'custom')).toBe(true);
    expect(body.previous_response_id).toBe('x');
  });
  it.each([
    [deepseek, 'none', { enable_thinking: false }],
    [deepseek, 'xhigh', { enable_thinking: true, reasoning_effort: 'high' }],
    ['zai-org/GLM-5.3', 'none', { reasoning_effort: 'low' }],
    ['zai-org/GLM-5.2-TEE', 'max', { enable_thinking: true, reasoning_effort: 'max' }],
    ['Qwen/Qwen3.8-27B-TEE', 'high', { enable_thinking: true, reasoning_effort: 'xhigh' }],
    ['Qwen/Qwen4-35B-A3B-TEE', 'medium', { enable_thinking: true, reasoning_effort: 'high' }],
    ['openai/gpt-oss-120b-TEE', 'max', { reasoning_effort: 'high' }],
  ] as const)('Chutes %s %s 匹配推理模板', (id, effort, params) => {
    const result = chat(chutes, id, effort);
    expect(result.chat_template_kwargs).toEqual(params);
    expect(result).not.toHaveProperty('reasoning_effort');
  });
  it('Chutes 按 Kimi 型号处理顶层力度与强制工具调用', () => {
    expect(chat(chutes, 'moonshotai/Kimi-K3.1-Pro-TEE', 'none')).toMatchObject({
      reasoning_effort: 'low',
    });
    const choice = { tool_choice: 'required', tools: [{ type: 'function', name: 'check' }] };
    expect(chat(chutes, 'moonshotai/Kimi-K2.7-Code', 'medium', choice).tool_choice).toBe('auto');
    expect(chat(chutes, 'moonshotai/Kimi-K2.7-Code', 'none', choice).tool_choice).toBe('required');
  });
  it('NEAR AI Flash 通过预算区分力度，不把整个上下文当作默认输出', () => {
    const config = provider(near, flash, {
      models: [{ id: flash, contextWindow: 1048576, maxTokens: 1048576 }],
    });
    const result = prepare(config, { reasoning: { effort: 'high' } });
    expect(result.payload).toMatchObject({ thinking_token_budget: 16384 });
    expect(result.payload).not.toHaveProperty('max_completion_tokens');
    expect(result.payload).not.toHaveProperty('reasoning_effort');
    expect(chat(near, flash, 'max').thinking_token_budget).toBeNull();
    expect(chat(near, flash, 'high', { max_output_tokens: 128 }).thinking_token_budget).toBe(127);
    expect(chat(near, flash, 'high', { thinking_token_budget: 512 }).thinking_token_budget).toBe(
      512,
    );
    expect(chat(near, 'Qwen/Qwen3.6-35B-A3B-FP8', 'none').chat_template_kwargs).toEqual({
      enable_thinking: false,
    });
  });
  it('NEAR AI 按模型走原生 Responses 或 Messages', () => {
    const gpt = 'openai/gpt-5.6-sol';
    const claude = 'anthropic/claude-opus-5-5';
    const config = provider(near, flash, {
      models: [
        { id: flash },
        { id: gpt, api: 'openai-responses', maxTokens: 128000 },
        { id: claude, api: 'anthropic-messages', maxTokens: 128000 },
      ],
    });
    const g = prepare(config, {
      model: gpt,
      include: ['reasoning.encrypted_content'],
      store: true,
    });
    expect(g.url).toBe(`${near}/responses`);
    expect(g.payload).toMatchObject({
      max_output_tokens: 128000,
      store: false,
      include: ['reasoning.encrypted_content'],
    });
    const c = prepare(config, { model: claude, temperature: 1, reasoning: { effort: 'max' } });
    expect(c.url).toBe(`${near}/messages`);
    expect(c.payload).toMatchObject({
      max_tokens: 128000,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'max' },
    });
    expect(c.payload).not.toHaveProperty('temperature');
  });
  it('无结构化输出时把 schema 放进系统提示，配置与显式预算优先', () => {
    const id = 'deepseek-ai/DeepSeek-V4.1-Flash-1214';
    const result = prepare(
      provider(near, id, {
        models: [{ id, capabilities: ['tools', 'reasoning'], maxTokens: 65536 }],
        compat: { maxTokensField: 'max_tokens' },
      }),
      {
        text: { format: { type: 'json_schema', schema: { type: 'object' } } },
        max_output_tokens: 333,
      },
    );
    expect(result.payload).toMatchObject({ max_tokens: 333 });
    expect(result.payload).not.toHaveProperty('response_format');
    expect(result.chat?.request.messages[0]?.content).toContain('JSON Schema');
  });
  it('不向同名代理发送参数，非推理模型不发推理字段', () => {
    for (const base of [ou, chutes, near]) {
      const other = base.replace('/v1', '.invalid/v1');
      const result = chat(other, flash, 'high', { routing: { strategy: 'quality' }, seed: 1 });
      expect(result.reasoning_effort).toBe('high');
      for (const key of ['routing', 'seed', 'thinking_token_budget', 'chat_template_kwargs'])
        expect(result).not.toHaveProperty(key);
    }
    const id = 'Qwen/Qwen3-Coder-Next-TEE';
    const result = prepare(
      provider(chutes, id, { models: [{ id, maxTokens: 65536, reasoningEfforts: [] }] }),
      { reasoning: { effort: 'high' } },
    );
    expect(result.payload).toMatchObject({ max_tokens: 65536 });
    expect(result.payload).not.toHaveProperty('reasoning_effort');
    expect(result.payload).not.toHaveProperty('chat_template_kwargs');
  });
});
