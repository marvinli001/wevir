import { MethodSchemas } from '@wevir/protocol';
import { describe, expect, it } from 'vitest';
import { loadCatalog, t } from '@/i18n';
import { LOCALES } from '@/i18n/locales';
import { catalogEntry, providerLogo } from './provider-catalog';
import {
  type EditableProvider,
  editForm,
  newOpenAIForm,
  toUpsertParams,
  validateForm,
} from './provider-form';

const entry = catalogEntry('nokeep');
if (entry?.source?.kind !== 'preset') throw new Error('缺少 nokeep 模板');
const preset = entry.source.preset;

describe('nokeep 模型服务', () => {
  it('国际目录提供官方 Key 与文档入口，全部语言使用 nokeep 名称', async () => {
    expect(entry).toMatchObject({ group: 'global', keyURL: 'https://nokeep.ai/console' });
    expect(entry.logo).toBeUndefined();
    expect(providerLogo({ kind: 'openai-compatible', baseURL: preset.baseURL })).toBeUndefined();
    expect(t(preset.name)).toBe('nokeep');
    expect(preset.note).toBeUndefined();
    expect(preset.docsURL).toBe('https://nokeep.ai/zh/docs');
    for (const locale of LOCALES) {
      expect((await loadCatalog(locale))[preset.name], locale).toBe('nokeep');
    }
  });

  it('按官方顺序列出四款模型，保留上下文、输出限制、图片输入与推理档位', () => {
    expect(preset.models).toEqual([
      {
        id: 'deepseek-v4.1-flash-1214-uncensored',
        contextWindow: 1000000,
        maxTokens: 131072,
        supportsImages: true,
        reasoningEfforts: ['off', 'low', 'high', 'xhigh', 'max'],
      },
      {
        id: 'glm-5.3-flash-uncensored',
        contextWindow: 1000000,
        maxTokens: 131072,
        supportsImages: true,
        reasoningEfforts: ['low', 'high', 'max'],
      },
      {
        id: 'qwen4-35b-a3b-uncensored',
        contextWindow: 262144,
        maxTokens: 32768,
        supportsImages: true,
        reasoningEfforts: ['off', 'low', 'high'],
      },
      {
        id: 'glistening-gem-31b-v2.2',
        contextWindow: 65536,
        maxTokens: 16384,
        supportsImages: true,
        reasoningEfforts: [],
      },
    ]);
  });

  it('新建使用 Chat Completions，保存模型能力，不预填 Key、生图或转写模型', () => {
    const form = newOpenAIForm(preset, []);
    expect(validateForm(form, [])).toEqual({});
    expect(preset.placeholderKey).toBeUndefined();
    expect(preset.imageModels).toBeUndefined();
    expect(form.apiKey).toBe('');
    const created = MethodSchemas['provider.upsert'].params.parse(toUpsertParams(form));
    expect(created).toMatchObject({
      id: 'nokeep',
      kind: 'openai-compatible',
      displayName: 'nokeep',
      api: 'openai-completions',
      baseURL: 'https://nokeep.ai/v1',
      defaultModelId: 'deepseek-v4.1-flash-1214-uncensored',
      models: preset.models,
      imageModels: [],
      transcriptionModels: [],
    });
    expect(created).not.toHaveProperty('apiKey');
  });

  it('编辑已有 nokeepapi 保留原协议、模型与能力，不套用新模板', () => {
    const saved: EditableProvider = {
      id: 'nokeepapi',
      kind: 'openai-compatible',
      displayName: 'nokeepapi',
      api: 'openai-responses',
      baseURL: 'https://nokeep.ai/v1',
      defaultModelId: 'custom-model',
      models: [{ id: 'custom-model', contextWindow: 65536, reasoningEfforts: ['off', 'high'] }],
      compat: { supportsCustomTools: false, toolChoice: 'auto_only' },
      hasSecret: true,
      createdAt: '2026-12-23T00:00:00Z',
      updatedAt: '2026-12-23T00:00:00Z',
    };
    const form = editForm(saved);
    expect(form.preset).toBeUndefined();
    const updated = toUpsertParams(form);
    expect(updated).toMatchObject({
      id: saved.id,
      api: saved.api,
      baseURL: saved.baseURL,
      models: saved.models,
      defaultModelId: saved.defaultModelId,
      compat: saved.compat,
    });
    expect(updated).not.toHaveProperty('apiKey');
  });
});
