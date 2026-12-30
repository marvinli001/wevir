import { MethodSchemas, PUBLIC_MODEL_BASE_URLS, publicModelCatalog } from '@wevir/protocol';
import { describe, expect, it } from 'vitest';
import { discoverPublicModels } from './model-catalog.js';

const chat = {
  id: 'Qwen/Qwen3.8-27B',
  context_length: 262144,
  max_output_length: 65536,
  input_modalities: ['text', 'image'],
  output_modalities: ['text'],
  supported_features: ['tools', 'reasoning', 'structured_outputs'],
};
const catalog =
  (...data: unknown[]) =>
  async () =>
    Response.json({ data });

describe('公开模型目录', () => {
  it.each(Object.values(PUBLIC_MODEL_BASE_URLS))('只允许官方 HTTPS 地址 %s', (base) => {
    expect(publicModelCatalog(`${base}/`)).toBeDefined();
    for (const other of [
      base.replace('https:', 'http:'),
      base.replace('/v1', '.example.net/v1'),
      base.replace('//', '//user@'),
      base.replace('/v1', ':8443/v1'),
      `${base}/other`,
      `${base}?key=x`,
      `${base}#v1`,
    ])
      expect(publicModelCatalog(other)).toBeUndefined();
  });

  it('OpenUncensored 过滤离线和非文本型号，不推断未公布的限制', async () => {
    const model = {
      id: 'deepseek-rsi',
      modality: 'text',
      input_modalities: ['text', 'image'],
      context_length: 1000000,
      available: true,
    };
    const result = await discoverPublicModels(
      'openuncensored',
      undefined,
      catalog(
        model,
        model,
        { ...model, id: 'offline', available: false },
        { ...model, id: 'picture', modality: 'image' },
      ),
    );
    expect(result.models).toHaveLength(1);
    expect(result.models[0]?.model).toEqual({
      id: model.id,
      inputModalities: model.input_modalities,
      contextWindow: 1000000,
      supportsImages: true,
      reasoningEfforts: ['off', 'low', 'high', 'max'],
    });
    expect(result.models[0]?.capabilities).toBeUndefined();
  });

  it.each(['chutes', 'nearai'] as const)(
    '%s 只导入可用的文本工具模型，保留窗口、输出、图片与推理',
    async (key) => {
      const send = catalog(
        chat,
        { ...chat, id: 'unavailable', is_ready: false },
        { ...chat, id: 'text-only', supported_features: [] },
        { ...chat, id: 'image', output_modalities: ['image'] },
        { ...chat, id: 'no-thinking', supported_features: ['tools'] },
      );
      const result = MethodSchemas['provider.discoverModels'].result.parse(
        await discoverPublicModels(key, undefined, send),
      );
      expect(result.models.map(({ model }) => model.id)).toEqual([chat.id, 'no-thinking']);
      expect(result.models[0]?.model).toMatchObject({
        contextWindow: 262144,
        maxTokens: 65536,
        supportsImages: true,
        reasoningEfforts: ['off', 'low', 'medium', 'xhigh'],
      });
      expect(result.models[1]?.model.reasoningEfforts).toEqual([]);
      expect((await discoverPublicModels(key, 'no-thinking', send)).models).toEqual(
        result.models.slice(1),
      );
    },
  );

  it('NEAR AI 导入模型级协议，空输出预算不改写为上下文长度', async () => {
    const result = await discoverPublicModels(
      'nearai',
      undefined,
      catalog(
        { ...chat, id: 'anthropic/claude-sonnet-5-5' },
        { ...chat, id: 'openai/gpt-5.6-sol' },
        { ...chat, id: 'moonshotai/kimi-k3.1-pro', max_output_length: null },
      ),
    );
    expect(result.models.map(({ model }) => model.api)).toEqual([
      'anthropic-messages',
      'openai-responses',
      undefined,
    ]);
    expect(result.models[2]?.model.maxTokens).toBeUndefined();
  });

  it
    .runIf(process.env.WEVIR_TEST_PUBLIC_CATALOGS === '1')
    .each(['openuncensored', 'chutes', 'nearai'] as const)(
    '读取 %s 实际公开目录（无需密钥）',
    async (key) => {
      const result = MethodSchemas['provider.discoverModels'].result.parse(
        await discoverPublicModels(key),
      );
      expect(result.ok, result.reason).toBe(true);
      expect(result.models.length).toBeGreaterThan(0);
      expect(
        result.models.some(
          ({ model }) =>
            model.supportsImages && model.contextWindow && model.reasoningEfforts?.length,
        ),
      ).toBe(true);
    },
    20000,
  );
});
