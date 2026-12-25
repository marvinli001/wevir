import { MethodSchemas } from '@wevir/protocol';
import { describe, expect, it } from 'vitest';
import { loadCatalog, t } from '@/i18n';
import { LOCALES } from '@/i18n/locales';
import { catalogEntry, providerLogo } from './provider-catalog';
import { newOpenAIForm, toUpsertParams, validateForm } from './provider-form';
import catalog from './test-fixtures/routerhub-models.json';

const entry = catalogEntry('routerhub');
if (entry?.source?.kind !== 'preset') throw new Error('缺少 RouterHub 模板');
const preset = entry.source.preset;

describe('RouterHub 模型服务', () => {
  it('国际目录提供官方 Key、文档与品牌标志，全部语言使用 RouterHub 名称', async () => {
    expect(entry).toMatchObject({
      group: 'global',
      logo: 'routerhub',
      keyURL: 'https://routerhub.si/dashboard/keys',
    });
    expect(providerLogo({ kind: 'openai-compatible', baseURL: preset.baseURL })).toBe(entry.logo);
    expect(t(preset.name)).toBe('RouterHub');
    expect(preset.docsURL).toBe('https://routerhub.si/docs');
    for (const locale of LOCALES) {
      expect((await loadCatalog(locale))[preset.name], locale).toBe('RouterHub');
    }
  });

  it('精选模型顺序、协议、上下文、输出上限与图片能力和公开目录一致', () => {
    expect(catalog.source).toBe('https://routerhub.si/models.json');
    expect(preset.models.map((model) => model.id)).toEqual(catalog.data.map((model) => model.id));
    for (const model of preset.models) {
      const metadata = catalog.data.find((candidate) => candidate.id === model.id);
      expect(metadata, model.id).toBeDefined();
      expect(metadata?.capabilities.tools, model.id).toBe(true);
      expect(metadata?.capabilities.streaming, model.id).toBe(true);
      expect(model.contextWindow, model.id).toBe(metadata?.context);
      expect(model.maxTokens, model.id).toBe(metadata?.maxOutputTokens);
      expect(model.supportsImages === true, model.id).toBe(
        metadata?.inputModalities.includes('image'),
      );
      const protocol = metadata?.protocols[0];
      if (protocol === 'responses') expect(model.api, model.id).toBe('openai-responses');
      else if (protocol === 'messages') expect(model.api, model.id).toBe('anthropic-messages');
      else expect(model.api, model.id).toBeUndefined();
    }
  });

  it('新建表单保留多协议模型级 api 与保守 Responses compat', () => {
    const form = newOpenAIForm(preset, []);
    expect(validateForm(form, [])).toEqual({});
    const created = MethodSchemas['provider.upsert'].params.parse(toUpsertParams(form));
    expect(created).toMatchObject({
      id: 'routerhub',
      kind: 'openai-compatible',
      displayName: 'RouterHub',
      api: 'openai-completions',
      baseURL: 'https://routerhub.si/v1',
      defaultModelId: 'deepseek-v4.1-flash-1214-uncensored',
      models: preset.models,
      compat: {
        supportsCustomTools: false,
        supportsNamespaceTools: false,
        toolChoice: 'auto_only',
      },
      imageModels: [],
      transcriptionModels: [],
    });
    expect(created).not.toHaveProperty('apiKey');
  });
});
