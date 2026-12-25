import { MethodSchemas } from '@wevir/protocol';
import { describe, expect, it } from 'vitest';
import { loadCatalog, t } from '@/i18n';
import { LOCALES } from '@/i18n/locales';
import { catalogEntry, providerLogo } from './provider-catalog';
import { newOpenAIForm, toUpsertParams, validateForm } from './provider-form';
import catalog from './test-fixtures/venice-models.json';

const entry = catalogEntry('venice');
if (entry?.source?.kind !== 'preset') throw new Error('缺少 Venice AI 模板');
const preset = entry.source.preset;

function expectedEfforts(
  options: readonly string[] | null,
  supportsReasoning: boolean,
): string[] | undefined {
  if (!supportsReasoning) return [];
  if (!options) return undefined;
  return options.map((level) => (level === 'none' ? 'off' : level));
}

describe('Venice AI 模型服务', () => {
  it('国际目录提供官方 Key、文档与品牌标志，全部语言使用 Venice AI 名称', async () => {
    expect(entry).toMatchObject({
      group: 'global',
      logo: 'venice',
      keyURL: 'https://venice.ai/settings/api',
    });
    expect(providerLogo({ kind: 'openai-compatible', baseURL: preset.baseURL })).toBe(entry.logo);
    expect(providerLogo({ kind: 'openai-compatible', baseURL: 'https://venice.ai/api/v1' })).toBe(
      undefined,
    );
    expect(t(preset.name)).toBe('Venice AI');
    expect(preset.docsURL).toBe('https://docs.venice.ai/guides/integrations/codex-cli');
    for (const locale of LOCALES) {
      expect((await loadCatalog(locale))[preset.name], locale).toBe('Venice AI');
    }
  });

  it('精选十一款模型顺序、上下文、最大输出、图片与思考档位和实时目录一致', () => {
    expect(catalog.source).toBe('https://api.venice.ai/api/v1/models?type=text');
    expect(preset.models).toHaveLength(11);
    expect(preset.models.map((model) => model.id)).toEqual(catalog.data.map((model) => model.id));
    for (const model of preset.models) {
      const metadata = catalog.data.find((candidate) => candidate.id === model.id);
      expect(metadata, model.id).toBeDefined();
      expect(metadata?.supportsFunctionCalling, model.id).toBe(true);
      expect(model.contextWindow, model.id).toBe(metadata?.availableContextTokens);
      expect(model.maxTokens, model.id).toBe(metadata?.maxCompletionTokens);
      expect(model.supportsImages === true, model.id).toBe(metadata?.supportsVision);
      expect(model.reasoningEfforts, model.id).toEqual(
        expectedEfforts(
          metadata?.reasoningEffortOptions ?? null,
          metadata?.supportsReasoning === true,
        ),
      );
    }
  });

  it('新建使用 Responses 协议与 max_completion_tokens compat，默认模型为 DeepSeek 1214 Unrestricted', () => {
    const form = newOpenAIForm(preset, []);
    expect(validateForm(form, [])).toEqual({});
    const created = MethodSchemas['provider.upsert'].params.parse(toUpsertParams(form));
    expect(created).toMatchObject({
      id: 'venice',
      kind: 'openai-compatible',
      displayName: 'Venice AI',
      api: 'openai-responses',
      baseURL: 'https://api.venice.ai/api/v1',
      defaultModelId: 'deepseek-v4-1-flash-1214-unrestricted',
      models: preset.models,
      compat: { maxTokensField: 'max_completion_tokens' },
      imageModels: [],
      transcriptionModels: [],
    });
    expect(created).not.toHaveProperty('apiKey');
  });
});
