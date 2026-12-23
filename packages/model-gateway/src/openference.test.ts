import { describe, expect, it } from 'vitest';
import { CODEX_SAMPLES, codexRequest } from './test-fixtures/codex.js';
import type { GatewayProvider, ResponsesRequest } from './types.js';
import { prepareUpstream } from './upstream.js';

const MODEL_METADATA: Array<{
  id: string;
  contextWindow: number;
  maxTokens: number;
  supportsImages: boolean;
  reasoningEfforts: string[];
}> = [
  {
    id: 'DeepSeek-V4.1-Flash-1214',
    contextWindow: 1048576,
    maxTokens: 384000,
    supportsImages: true,
    reasoningEfforts: ['low', 'high', 'max'],
  },
  {
    id: 'DeepSeek-V4-Pro-0813',
    contextWindow: 655360,
    maxTokens: 384000,
    supportsImages: false,
    reasoningEfforts: ['off', 'high', 'max'],
  },
  {
    id: 'GLM-5.4',
    contextWindow: 1048576,
    maxTokens: 128000,
    supportsImages: true,
    reasoningEfforts: ['low', 'high', 'max'],
  },
  {
    id: 'GLM-5.3-Flash',
    contextWindow: 1048576,
    maxTokens: 128000,
    supportsImages: true,
    reasoningEfforts: ['low', 'high', 'max'],
  },
  {
    id: 'GLM-5.3',
    contextWindow: 524288,
    maxTokens: 128000,
    supportsImages: false,
    reasoningEfforts: ['off', 'low', 'high', 'max'],
  },
  {
    id: 'Kimi K3',
    contextWindow: 1048576,
    maxTokens: 131072,
    supportsImages: true,
    reasoningEfforts: ['off', 'low', 'high', 'max'],
  },
  {
    id: 'MiMo-V2.6-Pro',
    contextWindow: 1048576,
    maxTokens: 131072,
    supportsImages: true,
    reasoningEfforts: ['off', 'high'],
  },
  {
    id: 'MiMo-V2.6-Flash',
    contextWindow: 1048576,
    maxTokens: 131072,
    supportsImages: true,
    reasoningEfforts: ['off', 'high'],
  },
  {
    id: 'Qwen4-35B-A3B-Uncensored',
    contextWindow: 262144,
    maxTokens: 65536,
    supportsImages: true,
    reasoningEfforts: ['off', 'low', 'high', 'max'],
  },
];

const openference = (patch: Partial<GatewayProvider> = {}): GatewayProvider => ({
  id: 'custom',
  kind: 'openai-compatible',
  displayName: 'Openference',
  api: 'openai-completions',
  baseURL: 'https://api.openference.com/v1',
  models: MODEL_METADATA,
  defaultModelId: 'DeepSeek-V4.1-Flash-1214',
  ...patch,
});

const openferenceResponses = (patch: Partial<GatewayProvider> = {}): GatewayProvider =>
  openference({ api: 'openai-responses', ...patch });

function translate(body: ResponsesRequest, provider = openference()) {
  const prepared = prepareUpstream(provider, body);
  if (!prepared.ok) throw new Error(prepared.message);
  return prepared;
}

describe('Openference Chat 参数', () => {
  it('仅对精确官方地址设置 max_completion_tokens，并识别 Openference 推理档位', () => {
    for (const model of MODEL_METADATA) {
      for (const sample of CODEX_SAMPLES) {
        const prepared = translate({
          ...codexRequest(sample).body,
          model: model.id,
          reasoning: { effort: 'high' },
        });
        expect(prepared.url).toBe('https://api.openference.com/v1/chat/completions');
        expect(prepared.payload).toMatchObject({
          model: model.id,
          max_completion_tokens: model.maxTokens,
        });
        const payload = prepared.payload as Record<string, unknown>;
        if (model.id.startsWith('MiMo-')) {
          expect(payload).toHaveProperty('thinking', { type: 'enabled' });
          expect(payload).not.toHaveProperty('reasoning_effort');
        } else expect(payload).toHaveProperty('reasoning_effort', 'high');
      }
    }
    for (const baseURL of [
      'https://openference.com/v1',
      'http://api.openference.com/v1',
      'https://api.openference.com.evil.test/v1',
      'https://api.openference.com/v2',
    ]) {
      const prepared = translate(
        { ...codexRequest('1-first-turn').body, model: 'DeepSeek-V4.1-Flash-1214' },
        openference({ baseURL }),
      );
      expect(prepared.payload).not.toHaveProperty('max_completion_tokens');
      expect(prepared.payload).not.toHaveProperty('max_tokens');
    }
  });

  it('显式预算、compat 字段名和模型目录上限按声明优先级应用', () => {
    const body = {
      ...codexRequest('1-first-turn').body,
      model: 'DeepSeek-V4.1-Flash-1214',
    };
    expect(translate({ ...body, max_output_tokens: 1234 }).payload).toHaveProperty(
      'max_completion_tokens',
      1234,
    );
    expect(
      translate(body, openference({ compat: { maxTokensField: 'max_tokens' } })).payload,
    ).toHaveProperty('max_tokens', 384000);
    expect(
      translate(body, openference({ models: [{ id: body.model, maxTokens: 65536 }] })).payload,
    ).toHaveProperty('max_completion_tokens', 65536);
  });

  it('none 使用显式禁用开关，MiMo 只发 thinking 开关，其他力度原样保留', () => {
    const body = codexRequest('1-first-turn').body;
    const none = translate({
      ...body,
      model: 'DeepSeek-V4-Pro-0813',
      reasoning: { effort: 'none' },
    }).payload;
    expect(none).toHaveProperty('thinking', { type: 'disabled' });
    expect(none).not.toHaveProperty('reasoning_effort');

    const high = translate({
      ...body,
      model: 'MiMo-V2.6-Pro',
      reasoning: { effort: 'high' },
    }).payload;
    expect(high).toHaveProperty('thinking', { type: 'enabled' });
    expect(high).not.toHaveProperty('reasoning_effort');

    const qwen = translate({
      ...body,
      model: 'Qwen4-35B-A3B-Uncensored',
      reasoning: { effort: 'max' },
    }).payload;
    expect(qwen).toHaveProperty('reasoning_effort', 'max');
    expect(qwen).not.toHaveProperty('thinking');
  });

  it('复用 function 工具、schema 与并行参数，不发 Responses 专用工具', () => {
    const body = {
      ...codexRequest('1-first-turn').body,
      model: 'GLM-5.4',
      parallel_tool_calls: false,
      text: { format: { type: 'json_schema', name: 'answer', schema: { type: 'object' } } },
    };
    const prepared = translate(body);
    expect(prepared.payload).not.toHaveProperty('parallel_tool_calls');
    expect(prepared.payload).toHaveProperty('response_format.json_schema.name', 'answer');
    expect(JSON.stringify(prepared.payload)).not.toContain('"type":"namespace"');
    expect(JSON.stringify(prepared.payload)).not.toContain('"type":"custom"');
    expect(body.parallel_tool_calls).toBe(false);
  });
});

describe('Openference Responses 参数', () => {
  it('补齐模型输出上限，并将关闭与 MiMo 开启思考转为官方 toggle', () => {
    const body = codexRequest('1-first-turn').body;
    const prepared = translate(
      { ...body, model: 'DeepSeek-V4.1-Flash-1214' },
      openferenceResponses(),
    );
    expect(prepared.mode).toBe('responses');
    expect(prepared.payload).toHaveProperty('max_output_tokens', 384000);

    const none = translate(
      {
        ...body,
        model: 'DeepSeek-V4-Pro-0813',
        reasoning: { effort: 'none' },
      },
      openferenceResponses(),
    );
    expect(none.payload).toHaveProperty('reasoning.enabled', false);
    expect(none.payload).not.toHaveProperty('reasoning.effort');

    const mimo = translate(
      {
        ...body,
        model: 'MiMo-V2.6-Pro',
        reasoning: { effort: 'high' },
      },
      openferenceResponses(),
    );
    expect(mimo.payload).toHaveProperty('reasoning.enabled', true);
    expect(mimo.payload).not.toHaveProperty('reasoning.effort');
  });

  it('尊重显式输出预算，保留 custom 工具并摊平 namespace', () => {
    const body = {
      ...codexRequest('1-first-turn').body,
      model: 'GLM-5.4',
      max_output_tokens: 4096,
    };
    const prepared = translate(body, openferenceResponses());
    const payload = prepared.payload as ResponsesRequest;
    expect(payload.max_output_tokens).toBe(4096);
    expect(prepared.dialects).toContain('flatten-namespace-tools');
    expect(payload.tools?.some((tool) => tool.type === 'namespace')).toBe(false);
    expect(payload.tools?.some((tool) => tool.type === 'custom')).toBe(true);
  });

  it('未知型号或非官方地址不注入输出预算', () => {
    const body = { ...codexRequest('1-first-turn').body, model: 'Custom-model' };
    expect(
      translate(body, openferenceResponses({ models: [{ id: 'Custom-model' }] })).payload,
    ).not.toHaveProperty('max_output_tokens');
    expect(
      translate(
        { ...body, model: 'DeepSeek-V4.1-Flash-1214' },
        openferenceResponses({ baseURL: 'https://relay.example/v1' }),
      ).payload,
    ).not.toHaveProperty('max_output_tokens');
  });
});
