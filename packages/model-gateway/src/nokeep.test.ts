import { describe, expect, it } from 'vitest';
import { toChatRequest } from './chat/request.js';
import { CODEX_SAMPLES, type CodexSample, codexRequest } from './test-fixtures/codex.js';
import type { ChatRequest, GatewayProvider, ResponsesRequest } from './types.js';
import { prepareUpstream } from './upstream.js';

const DEEPSEEK = 'deepseek-v4.1-flash-1214-uncensored';
const GLM = 'glm-5.3-flash-uncensored';
const QWEN = 'qwen4-35b-a3b-uncensored';
const GEM = 'glistening-gem-31b-v2.2';
const BASE_URL = 'https://nokeep.ai/v1';

const nokeep = (patch: Partial<GatewayProvider> = {}): GatewayProvider => ({
  id: 'nokeepapi',
  kind: 'openai-compatible',
  displayName: 'Nokeep',
  api: 'openai-completions',
  baseURL: BASE_URL,
  models: [{ id: DEEPSEEK }, { id: GLM }, { id: QWEN }, { id: GEM }],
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

function prepare(provider: GatewayProvider, body: ResponsesRequest): ChatRequest {
  const prepared = prepareUpstream(provider, body);
  if (!prepared.ok) throw new Error(prepared.message);
  expect(prepared.mode).toBe('chat');
  return prepared.payload as ChatRequest;
}

describe('Nokeep Chat 参数', () => {
  it.each(CODEX_SAMPLES)('%s 的录制 Codex 请求补 DeepSeek 预算与采样默认，且不改输入', (sample) => {
    const body = request(DEEPSEEK, {}, sample);
    const original = structuredClone(body);
    const upstream = prepare(nokeep(), body);

    expect(upstream.max_tokens).toBe(131072);
    expect(upstream.temperature).toBe(1);
    expect(upstream.top_p).toBe(0.95);
    expect(body).toEqual(original);
  });

  it.each([
    [DEEPSEEK, 131072],
    ['deepseek-v4.1-flash-1214-unbound', 131072],
    ['deepseek-v4.1-flash-uncensored', 131072],
    ['deepseek-v4.1-flash-1017-uncensored', 131072],
    [GLM, 131072],
    [QWEN, 32768],
    ['qwen4-35b-a3b-unbound', 32768],
    [GEM, 16384],
  ])('%s 使用官方型号输出上限 %i', (model, maxTokens) => {
    expect(toChatRequest(request(model), nokeep()).request.max_tokens).toBe(maxTokens);
  });

  it('Provider 模型上限覆盖型号默认，显式 max_output_tokens 优先且遵循 compat 字段', () => {
    const configured = nokeep({ models: [{ id: DEEPSEEK, maxTokens: 90000 }] });
    expect(toChatRequest(request(DEEPSEEK), configured).request.max_tokens).toBe(90000);
    expect(
      toChatRequest(request(DEEPSEEK, { max_output_tokens: 70000 }), configured).request.max_tokens,
    ).toBe(70000);

    const compat = nokeep({
      compat: { maxTokensField: 'max_completion_tokens' },
    });
    expect(toChatRequest(request(DEEPSEEK), compat).request.max_completion_tokens).toBe(131072);
    expect(
      toChatRequest(request(DEEPSEEK, { max_output_tokens: 70000 }), compat).request
        .max_completion_tokens,
    ).toBe(70000);
  });

  it('未知型号没有预算默认，Nokeep 专属参数只在官方地址生效', () => {
    const unknown = toChatRequest(request('custom-model'), nokeep()).request;
    expect(unknown).not.toHaveProperty('max_tokens');
    expect(unknown).not.toHaveProperty('temperature');
    expect(unknown).not.toHaveProperty('top_p');

    for (const baseURL of [
      'https://proxy.example/v1',
      'http://nokeep.ai/v1',
      'https://nokeep.ai/v2',
      'https://nokeep.ai/v1/chat/completions',
      'https://nokeep.ai:8443/v1',
      'https://nokeep.ai.attacker.example/v1',
    ]) {
      const chat = toChatRequest(request(DEEPSEEK), nokeep({ baseURL })).request;
      expect(chat, baseURL).not.toHaveProperty('max_tokens');
      expect(chat, baseURL).not.toHaveProperty('temperature');
      expect(chat, baseURL).not.toHaveProperty('top_p');
    }
  });

  it('只使用标准 reasoning_effort，并按型号修正档位', () => {
    const cases = [
      [DEEPSEEK, 'xhigh', 'xhigh'],
      [DEEPSEEK, 'max', 'max'],
      [GLM, 'none', 'low'],
      [GLM, 'minimal', 'low'],
      [GLM, 'medium', 'high'],
      [GLM, 'xhigh', 'high'],
      [QWEN, 'max', 'high'],
      [GEM, 'high', 'none'],
    ] as const;

    for (const [model, effort, expected] of cases) {
      const chat = toChatRequest(request(model, { reasoning: { effort } }), nokeep()).request;
      expect(chat.reasoning_effort, `${model} / ${effort}`).toBe(expected);
      expect(chat, `${model} / ${effort}`).not.toHaveProperty('thinking');
    }
  });

  it('DeepSeek 显式采样值保留；仅带工具时发送 parallel_tool_calls；prompt_cache_key 只给 GLM', () => {
    const explicitSampling = toChatRequest(
      request(DEEPSEEK, { temperature: 0, top_p: 0.25 }),
      nokeep(),
    ).request;
    expect(explicitSampling.temperature).toBe(0);
    expect(explicitSampling.top_p).toBe(0.25);

    const withToolsBody = request(DEEPSEEK, { parallel_tool_calls: false });
    const withTools = toChatRequest(withToolsBody, nokeep());
    expect(withTools.request.parallel_tool_calls).toBe(false);
    expect(withTools.dropped).not.toContain('field:parallel_tool_calls');

    const withoutTools = toChatRequest(
      request(DEEPSEEK, { tools: [], parallel_tool_calls: true }),
      nokeep(),
    );
    expect(withoutTools.request).not.toHaveProperty('parallel_tool_calls');
    expect(withoutTools.dropped).toContain('field:parallel_tool_calls');

    const gemTools = toChatRequest(
      request(GEM, {
        parallel_tool_calls: false,
        tool_choice: { type: 'function', name: 'read_file' },
      }),
      nokeep(),
    );
    expect(gemTools.request.parallel_tool_calls).toBe(false);
    expect(gemTools.request.tool_choice).toBe('auto');

    const glm = toChatRequest(request(GLM, { prompt_cache_key: 'cache-key' }), nokeep());
    expect(glm.request.prompt_cache_key).toBe('cache-key');
    expect(glm.dropped).not.toContain('field:prompt_cache_key');
    const deepseek = toChatRequest(request(DEEPSEEK, { prompt_cache_key: 'cache-key' }), nokeep());
    expect(deepseek.request).not.toHaveProperty('prompt_cache_key');
    expect(deepseek.dropped).toContain('field:prompt_cache_key');
  });

  it('录制的 custom / namespace 工具与 reasoning history 仍按 Chat 规则转换', () => {
    const first = prepare(nokeep(), request(DEEPSEEK, {}, '1-first-turn'));
    expect(first.tools?.every((tool) => tool.type === 'function')).toBe(true);
    expect(first.tools?.some((tool) => tool.function.name === 'apply_patch')).toBe(true);
    expect(first.tools?.some((tool) => tool.function.name.startsWith('multi_agent_v1__'))).toBe(
      true,
    );

    const second = prepare(nokeep(), request(DEEPSEEK, {}, '2-tool-results'));
    expect(
      second.messages.some(
        (message) =>
          message.role === 'assistant' && message.reasoning_content === '先建文件，再看目录。',
      ),
    ).toBe(true);
  });
});
