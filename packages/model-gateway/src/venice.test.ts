import { describe, expect, it } from 'vitest';
import { toChatRequest } from './chat/request.js';
import { CODEX_SAMPLES, codexRequest } from './test-fixtures/codex.js';
import type { ChatRequest, GatewayProvider, ResponsesRequest } from './types.js';
import { prepareUpstream } from './upstream.js';

const DEEPSEEK = 'deepseek-v4-1-flash-1214-unrestricted';
const GLM54 = 'z-ai-glm-5-4';
const GLM53 = 'z-ai-glm-5-3';
const GROK = 'grok-4-7';
const GPT = 'openai-gpt-63-astra';
const GPT_TERRA = 'openai-gpt-61-terra';
const UNCENSORED = 'venice-uncensored-1-2';

const venice = (patch: Partial<GatewayProvider> = {}): GatewayProvider => ({
  id: 'venice',
  kind: 'openai-compatible',
  displayName: 'Venice AI',
  api: 'openai-responses',
  baseURL: 'https://api.venice.ai/api/v1',
  models: [
    { id: DEEPSEEK },
    { id: GLM54 },
    { id: GLM53 },
    { id: GROK },
    { id: GPT },
    { id: GPT_TERRA },
    { id: UNCENSORED },
  ],
  defaultModelId: DEEPSEEK,
  ...patch,
});

const veniceChat = (patch: Partial<GatewayProvider> = {}): GatewayProvider =>
  venice({ api: 'openai-completions', ...patch });

function prepare(body: ResponsesRequest, provider = venice()) {
  const prepared = prepareUpstream(provider, body);
  if (!prepared.ok) throw new Error(prepared.message);
  return prepared;
}

describe('Venice AI Responses 参数', () => {
  it.each(CODEX_SAMPLES)(
    '%s 转换层模型禁用 Venice 默认系统提示并补全输出上限，保留 custom / namespace 工具',
    (sample) => {
      const body = { ...codexRequest(sample).body, model: DEEPSEEK };
      const original = structuredClone(body);
      const prepared = prepare(body);
      expect(prepared.mode).toBe('responses');
      expect(prepared.url).toBe('https://api.venice.ai/api/v1/responses');
      const payload = prepared.payload as ResponsesRequest;
      expect(payload.max_output_tokens).toBe(131072);
      expect(payload.venice_parameters).toEqual({ include_venice_system_prompt: false });
      expect(payload.tools?.some((tool) => tool.type === 'custom') ?? false).toBe(
        body.tools?.some((tool) => tool.type === 'custom') ?? false,
      );
      expect(body).toEqual(original);
    },
  );

  it('原生 openai-* 模型不注入 venice_parameters 以保持原生通道，且保留原生 effort: none', () => {
    const astra = prepare({
      ...codexRequest('1-first-turn').body,
      model: GPT,
      reasoning: { effort: 'none' },
    }).payload as ResponsesRequest;
    expect(astra.max_output_tokens).toBe(128000);
    expect(astra).not.toHaveProperty('venice_parameters');
    expect((astra.reasoning as { effort: string }).effort).toBe('low');

    const terra = prepare({
      ...codexRequest('1-first-turn').body,
      model: GPT_TERRA,
      reasoning: { effort: 'none' },
    }).payload as ResponsesRequest;
    expect(terra).not.toHaveProperty('venice_parameters');
    expect(terra.reasoning).toMatchObject({ effort: 'none' });
  });

  it('转换层模型关闭思考改发 reasoning.enabled: false，并按模型支持的档位归一', () => {
    const base = codexRequest('1-first-turn').body;

    const dsOff = prepare({
      ...base,
      model: DEEPSEEK,
      reasoning: { effort: 'none' },
    }).payload as ResponsesRequest;
    expect(dsOff.reasoning).toEqual({ enabled: false });

    const dsMedium = prepare({
      ...base,
      model: DEEPSEEK,
      reasoning: { effort: 'medium' },
    }).payload as ResponsesRequest;
    expect((dsMedium.reasoning as { effort: string }).effort).toBe('high');

    const glmOff = prepare({
      ...base,
      model: GLM54,
      reasoning: { effort: 'none' },
    }).payload as ResponsesRequest;
    expect((glmOff.reasoning as { effort: string }).effort).toBe('low');

    const grokMax = prepare({
      ...base,
      model: GROK,
      reasoning: { effort: 'max' },
    }).payload as ResponsesRequest;
    expect(grokMax.max_output_tokens).toBe(200000);
    expect((grokMax.reasoning as { effort: string }).effort).toBe('xhigh');

    const toggleOnlyOn = prepare({
      ...base,
      model: GLM53,
      reasoning: { effort: 'high' },
    }).payload as ResponsesRequest;
    expect(toggleOnlyOn).not.toHaveProperty('reasoning');

    const toggleOnlyOff = prepare({
      ...base,
      model: GLM53,
      reasoning: { effort: 'none' },
    }).payload as ResponsesRequest;
    expect(toggleOnlyOff.reasoning).toEqual({ enabled: false });

    const nonReasoning = prepare({
      ...base,
      model: UNCENSORED,
      reasoning: { effort: 'high' },
    }).payload as ResponsesRequest;
    expect(nonReasoning.max_output_tokens).toBe(8192);
    expect(nonReasoning).not.toHaveProperty('reasoning');
  });

  it('保留显式 venice_parameters 与显式 max_output_tokens，非官方地址不注入', () => {
    const explicit = prepare({
      ...codexRequest('1-first-turn').body,
      model: DEEPSEEK,
      max_output_tokens: 256,
      venice_parameters: { include_venice_system_prompt: true, enable_web_search: 'auto' },
    }).payload as ResponsesRequest;
    expect(explicit.max_output_tokens).toBe(256);
    expect(explicit.venice_parameters).toEqual({
      include_venice_system_prompt: true,
      enable_web_search: 'auto',
    });

    for (const baseURL of [
      'https://venice.ai/api/v1',
      'https://api.venice.ai/v1',
      'http://api.venice.ai/api/v1',
      'https://proxy.example/api/v1',
    ]) {
      const payload = prepare(
        { ...codexRequest('1-first-turn').body, model: DEEPSEEK },
        venice({ baseURL }),
      ).payload as ResponsesRequest;
      expect(payload, baseURL).not.toHaveProperty('max_output_tokens');
      expect(payload, baseURL).not.toHaveProperty('venice_parameters');
    }
  });
});

describe('Venice AI Chat 参数', () => {
  it('默认发 max_completion_tokens、禁用默认系统提示并转发 parallel_tool_calls 与 prompt_cache_key', () => {
    const body = {
      ...codexRequest('1-first-turn').body,
      model: DEEPSEEK,
      parallel_tool_calls: false,
      prompt_cache_key: 'cache-1',
    };
    const translated = toChatRequest(body, veniceChat());
    expect(translated.request.max_completion_tokens).toBe(131072);
    expect(translated.request).not.toHaveProperty('max_tokens');
    expect(translated.request.venice_parameters).toEqual({ include_venice_system_prompt: false });
    expect(translated.request.parallel_tool_calls).toBe(false);
    expect(translated.request.prompt_cache_key).toBe('cache-1');
    expect(translated.dropped).not.toContain('field:parallel_tool_calls');
    expect(translated.dropped).not.toContain('field:prompt_cache_key');

    const explicitMax = toChatRequest(
      { ...body, max_output_tokens: 1024 },
      veniceChat({ compat: { maxTokensField: 'max_tokens' } }),
    ).request;
    expect(explicitMax.max_tokens).toBe(1024);
  });

  it('Chat 路径同样处理思考关闭、不支持力度模型与非思考模型', () => {
    const base = codexRequest('1-first-turn').body;

    const off = toChatRequest(
      { ...base, model: DEEPSEEK, reasoning: { effort: 'none' } },
      veniceChat(),
    ).request as ChatRequest;
    expect(off.reasoning).toEqual({ enabled: false });
    expect(off).not.toHaveProperty('reasoning_effort');

    const uncensored = toChatRequest(
      { ...base, model: UNCENSORED, reasoning: { effort: 'high' } },
      veniceChat(),
    ).request as ChatRequest;
    expect(uncensored.max_completion_tokens).toBe(8192);
    expect(uncensored).not.toHaveProperty('reasoning_effort');
    expect(uncensored).not.toHaveProperty('reasoning');

    const toggle = toChatRequest(
      { ...base, model: GLM53, reasoning: { effort: 'high' } },
      veniceChat(),
    ).request as ChatRequest;
    expect(toggle).not.toHaveProperty('reasoning_effort');
    expect(toggle).not.toHaveProperty('reasoning');
  });
});
