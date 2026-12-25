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

const entry = catalogEntry('silkcompute');
if (entry?.source?.kind !== 'preset') throw new Error('缺少 Silk Compute 模板');
const preset = entry.source.preset;

describe('Silk Compute 模型服务', () => {
  it('国际目录提供官方 Key、文档与品牌标志，全部语言使用 Silk Compute 名称', async () => {
    expect(entry).toMatchObject({
      group: 'global',
      logo: 'silkcompute',
      keyURL: 'https://platform.silkcompute.com/api-keys',
    });
    expect(providerLogo({ kind: 'openai-compatible', baseURL: preset.baseURL })).toBe(entry.logo);
    expect(
      providerLogo({ kind: 'openai-compatible', baseURL: 'https://api.silkcompute.com/v1' }),
    ).toBe(entry.logo);
    expect(t(preset.name)).toBe('Silk Compute');
    expect(preset.docsURL).toBe('https://silkcompute.com/docs/quickstart');
    for (const locale of LOCALES) {
      expect((await loadCatalog(locale))[preset.name], locale).toBe('Silk Compute');
    }
  });

  it('按官网模型页列出十款模型及其上下文、输出上限、图片能力与思考档位', () => {
    expect(preset.models).toHaveLength(10);
    expect(preset.models[0]).toEqual({
      id: 'deepseek-v4.1-flash-1214-uncensored',
      contextWindow: 1048576,
      maxTokens: 131072,
      supportsImages: true,
      reasoningEfforts: ['off', 'low', 'high', 'max'],
    });
    const hy4 = preset.models.find((m) => m.id === 'hy4-uncensored');
    expect(hy4).toEqual({
      id: 'hy4-uncensored',
      contextWindow: 1048576,
      maxTokens: 65536,
      supportsImages: true,
      reasoningEfforts: ['off', 'low', 'high', 'max'],
    });
    expect(
      preset.models.find((m) => m.id === 'glm-5.3-uncensored')?.supportsImages,
    ).toBeUndefined();
    expect(preset.models.find((m) => m.id === 'ergo-1.0-cyber')?.supportsImages).toBeUndefined();
  });

  it('新建使用 Responses 协议并保存工具摊平 compat，不预填 Key', () => {
    const form = newOpenAIForm(preset, []);
    expect(validateForm(form, [])).toEqual({});
    const created = MethodSchemas['provider.upsert'].params.parse(toUpsertParams(form));
    expect(created).toMatchObject({
      id: 'silkcompute',
      kind: 'openai-compatible',
      displayName: 'Silk Compute',
      api: 'openai-responses',
      baseURL: 'https://api.silkcompute.com',
      defaultModelId: 'deepseek-v4.1-flash-1214-uncensored',
      models: preset.models,
      compat: { supportsCustomTools: false, supportsNamespaceTools: false },
      imageModels: [],
      transcriptionModels: [],
    });
    expect(created).not.toHaveProperty('apiKey');
  });

  it('编辑已有 Chat 自定义配置保留原协议与地址', () => {
    const saved: EditableProvider = {
      id: 'silk-chat',
      kind: 'openai-compatible',
      displayName: 'Silk Chat',
      api: 'openai-completions',
      baseURL: 'https://api.silkcompute.com/v1',
      defaultModelId: 'deepseek-v4.1-flash-1214-uncensored',
      models: [{ id: 'deepseek-v4.1-flash-1214-uncensored', contextWindow: 1048576 }],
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
    });
  });
});
