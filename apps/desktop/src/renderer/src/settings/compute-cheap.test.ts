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

const entry = catalogEntry('compute-cheap');
if (entry?.source?.kind !== 'preset') throw new Error('缺少 Compute Cheap 模板');
const preset = entry.source.preset;

describe('Compute Cheap 模型服务', () => {
  it('国际目录提供官方 Key、文档与品牌标志，全部语言使用 Compute Cheap 名称', async () => {
    expect(entry).toMatchObject({
      group: 'global',
      logo: 'computeCheap',
      keyURL: 'https://compute.cheap/app/api-keys',
    });
    expect(providerLogo({ kind: 'openai-compatible', baseURL: preset.baseURL })).toBe(entry.logo);
    expect(
      providerLogo({
        kind: 'openai-compatible',
        baseURL: 'https://inference.compute.cheap/anthropic',
      }),
    ).toBe(entry.logo);
    expect(t(preset.name)).toBe('Compute Cheap');
    expect(preset.note).toBeUndefined();
    expect(preset.docsURL).toBe('https://compute.cheap/docs');
    for (const locale of LOCALES) {
      expect((await loadCatalog(locale))[preset.name], locale).toBe('Compute Cheap');
    }
  });

  it('预设当前自助可用的 DeepSeek V4.1 Flash 1214，不声明暂不可用的图片输入', () => {
    expect(preset.models).toEqual([
      {
        id: 'deepseek-v4.1-flash-1214-uncensored',
        contextWindow: 1048576,
        maxTokens: 393216,
        reasoningEfforts: ['off', 'low', 'high', 'max'],
      },
    ]);
  });

  it('新建使用 Chat Completions，保存模型能力且不预填 Key', () => {
    const form = newOpenAIForm(preset, []);
    expect(validateForm(form, [])).toEqual({});
    expect(form.apiKey).toBe('');
    const created = MethodSchemas['provider.upsert'].params.parse(toUpsertParams(form));
    expect(created).toMatchObject({
      id: 'compute-cheap',
      kind: 'openai-compatible',
      displayName: 'Compute Cheap',
      api: 'openai-completions',
      baseURL: 'https://inference.compute.cheap/v1',
      defaultModelId: 'deepseek-v4.1-flash-1214-uncensored',
      models: preset.models,
      imageModels: [],
      transcriptionModels: [],
    });
    expect(created).not.toHaveProperty('apiKey');
  });

  it('编辑已有自定义配置保留原协议与模型，不套用新模板', () => {
    const saved: EditableProvider = {
      id: 'my-compute-cheap',
      kind: 'openai-compatible',
      displayName: 'My Compute Cheap',
      api: 'anthropic-messages',
      baseURL: 'https://inference.compute.cheap/anthropic',
      defaultModelId: 'kimi-k3.1-pro',
      models: [{ id: 'kimi-k3.1-pro', contextWindow: 1048576 }],
      hasSecret: true,
      createdAt: '2026-12-25T00:00:00Z',
      updatedAt: '2026-12-25T00:00:00Z',
    };
    const form = editForm(saved);
    expect(form.preset).toBeUndefined();
    expect(toUpsertParams(form)).toMatchObject({
      id: saved.id,
      api: saved.api,
      baseURL: saved.baseURL,
      models: saved.models,
      defaultModelId: saved.defaultModelId,
    });
  });
});
