import { MethodSchemas, PUBLIC_MODEL_BASE_URLS, publicProviderModel } from '@wevir/protocol';
import { describe, expect, it } from 'vitest';
import { loadCatalog } from '../i18n';
import { LOCALES } from '../i18n/locales';
import { toggleDiscoveredModel } from './ollama-model';
import { catalogEntry, providerLogo } from './provider-catalog';
import { newOpenAIForm, toUpsertParams, validateForm } from './provider-form';

const presets = [
  [
    'openuncensored',
    'OpenUncensored',
    'deepseek-v4.1-flash-1214-uncensored',
    1000000,
    'https://openuncensored.com/credits',
  ],
  [
    'chutes',
    'Chutes',
    'deepseek-ai/DeepSeek-V4.1-Flash-1214-TEE',
    1048576,
    'https://chutes.ai/account/access/',
  ],
  [
    'nearai',
    'NEAR AI',
    'z-ai/glm-5.3-flash',
    1048576,
    'https://cloud.near.ai/dashboard/organizations',
  ],
] as const;

describe('国际 API 供应商', () => {
  it.each(presets)(
    '%s 的模板、图标、文案和新建表单一致',
    async (id, name, defaultModelId, contextWindow, keyURL) => {
      const entry = catalogEntry(id);
      if (entry?.source?.kind !== 'preset') throw Error(id);
      const { preset } = entry.source;
      expect(entry).toMatchObject({ group: 'global', logo: id, keyURL });
      expect(preset.docsURL).toMatch(/^https:\/\//);
      const baseURL = PUBLIC_MODEL_BASE_URLS[id];
      expect(providerLogo({ kind: 'openai-compatible', baseURL })).toBe(id);
      expect(
        providerLogo({
          kind: 'openai-compatible',
          baseURL: baseURL.replace('/v1', '.example.net/v1'),
        }),
      ).toBeUndefined();
      for (const locale of LOCALES)
        expect(await loadCatalog(locale), locale).toHaveProperty([preset.name], name);
      const form = newOpenAIForm(preset, []);
      expect(validateForm(form, [])).toEqual({});
      const created = MethodSchemas['provider.upsert'].params.parse(toUpsertParams(form));
      expect(created).toMatchObject({
        id,
        displayName: name,
        baseURL,
        api: 'openai-completions',
        defaultModelId,
        models: preset.models,
      });
      expect(preset.models[0]).toMatchObject({
        id: defaultModelId,
        contextWindow,
        supportsImages: true,
      });
      expect(created).not.toHaveProperty('apiKey');
    },
  );

  it('保留模型级协议和推理档位，勾选公开目录中的其他型号不改变默认值', () => {
    const entry = catalogEntry('nearai');
    if (entry?.source?.kind !== 'preset') throw Error('NEAR AI');
    const form = newOpenAIForm(entry.source.preset, []);
    const model = publicProviderModel('nearai', {
      id: 'anthropic/claude-haiku-5-5',
      maxTokens: 128000,
      contextWindow: 1000000,
    });
    const saved = toUpsertParams({ ...form, ...toggleDiscoveredModel(form, { model }) });
    expect(saved.defaultModelId).toBe('z-ai/glm-5.3-flash');
    expect(saved.models.at(-1)).toMatchObject({
      api: 'anthropic-messages',
      maxTokens: 128000,
      reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    });
    expect(saved.models.find((m) => m.id === 'openai/gpt-5.6-sol')?.api).toBe('openai-responses');
  });
});
