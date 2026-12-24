import { MethodSchemas } from '@wevir/protocol';
import { describe, expect, it } from 'vitest';
import { catalogEntry, providerLogo } from './provider-catalog';
import { newOpenAIForm, toUpsertParams, validateForm } from './provider-form';
import catalog from './test-fixtures/openference-models.json';

const entry = catalogEntry('openference');
if (entry?.source?.kind !== 'preset') throw new Error('缺少 Openference 模板');
const preset = entry.source.preset;

const expectedEfforts: Record<string, string[]> = {
  'DeepSeek-V4.1-Flash-1214': ['off', 'low', 'high', 'max'],
  'DeepSeek-V4-Pro-0813': ['off', 'high', 'max'],
  'GLM-5.4': ['low', 'high', 'max'],
  'GLM-5.3-Flash': ['low', 'high', 'max'],
  'GLM-5.3': ['off', 'low', 'high', 'max'],
  'Kimi K3': ['off', 'low', 'high', 'max'],
  'MiMo-V2.6-Pro': ['off', 'high'],
  'MiMo-V2.6-Flash': ['off', 'high'],
  'Qwen4-35B-A3B-Uncensored': ['off', 'low', 'high', 'max'],
};

describe('Openference 模型服务', () => {
  it('目录使用 Openference 名称和官方 Responses 文档，不猜测 Key 地址', () => {
    expect(entry).toMatchObject({ group: 'global', name: 'provider.catalog.openference' });
    expect(entry.logo).toBe('openference');
    expect(providerLogo({ kind: 'openai-compatible', baseURL: preset.baseURL })).toBe(entry.logo);
    expect(entry.keyURL).toBeUndefined();
    expect(preset.docsURL).toBe('https://docs.openference.com/api-reference/responses');
  });

  it('公开目录中的九款模型顺序、限制和图片能力与预设一致', () => {
    expect(catalog.source).toBe('https://api.openference.com/v1/models');
    expect(catalog.data).toHaveLength(9);
    expect(preset.models).toHaveLength(9);
    expect(preset.models.map((model) => model.id)).toEqual(catalog.data.map((model) => model.id));
    for (const model of preset.models) {
      const metadata = catalog.data.find((candidate) => candidate.id === model.id);
      expect(metadata, model.id).toBeDefined();
      expect(model.contextWindow, model.id).toBe(metadata?.context_length);
      expect(model.maxTokens, model.id).toBe(metadata?.max_output_tokens);
      expect(model.supportsImages === true, model.id).toBe(
        metadata?.input_modalities.includes('image'),
      );
      expect(model.reasoningEfforts, model.id).toEqual(expectedEfforts[model.id]);
    }
  });

  it('新建表单以 DeepSeek Flash 为默认并保存 Responses 协议和九款模型元数据', () => {
    const form = newOpenAIForm(preset, []);
    expect(validateForm(form, [])).toEqual({});
    const created = MethodSchemas['provider.upsert'].params.parse(toUpsertParams(form));
    expect(created).toMatchObject({
      id: 'openference',
      kind: 'openai-compatible',
      displayName: 'Openference',
      api: 'openai-responses',
      baseURL: 'https://api.openference.com/v1',
      defaultModelId: 'DeepSeek-V4.1-Flash-1214',
      models: preset.models,
      compat: { maxTokensField: 'max_completion_tokens' },
      imageModels: [],
      transcriptionModels: [],
    });
    expect(created).not.toHaveProperty('apiKey');
  });
});
