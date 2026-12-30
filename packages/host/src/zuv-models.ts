import {
  type MethodResult,
  type ProviderApi,
  type ProviderModel,
  ProviderModelSchema,
} from '@wevir/protocol';
import { fetchModelCatalog } from './model-catalog.js';

const CATALOG_URL = 'https://zuv.wevir.si/api/public/models';
const PROTOCOLS: Record<string, ProviderApi> = {
  responses: 'openai-responses',
  chat: 'openai-completions',
  messages: 'anthropic-messages',
  gemini: 'google-gemini',
};

export function isZuvApiBaseURL(baseURL: string): boolean {
  try {
    const url = new URL(baseURL);
    return (
      url.origin === 'https://zuv.wevir.si' &&
      /^\/v1\/?$/.test(url.pathname) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

function reasoningEfforts(item: Record<string, unknown>): unknown {
  const efforts = item.reasoningEfforts ?? item.reasoning_efforts ?? [];
  return Array.isArray(efforts)
    ? efforts.map((effort) => (effort === 'none' ? 'off' : effort))
    : efforts;
}

export function parseZuvSubscriptionModels(value: unknown): ProviderModel[] {
  if (
    !isObject(value) ||
    value.object !== 'list' ||
    !Array.isArray(value.data) ||
    value.data.length > 2000
  )
    throw new Error('invalid model catalog');
  const models = new Map<string, ProviderModel>();
  for (const item of value.data as unknown[]) {
    if (!isObject(item)) throw new Error('invalid model');
    const model = ProviderModelSchema.parse({
      id: item.id,
      reasoningEfforts: reasoningEfforts(item),
    });
    if (model.id.length > 256) throw new Error('invalid model id');
    if (!models.has(model.id)) models.set(model.id, model);
  }
  return [...models.values()];
}

export async function discoverZuvModels(
  modelId?: string,
  doFetch: typeof fetch = fetch,
  credentials?: { apiKey: string; origin?: string; signal?: AbortSignal },
): Promise<MethodResult<'provider.discoverModels'>> {
  const result = await fetchModelCatalog(
    credentials
      ? `${credentials.origin ?? 'https://zuv.wevir.si'}/v1/models?protocol=all`
      : CATALOG_URL,
    doFetch,
    credentials,
  );
  if (!result.ok) return result;
  const models: MethodResult<'provider.discoverModels'>['models'] = [];
  const seen = new Set<string>();
  for (const item of result.data) {
    if (!isObject(item)) return { ok: false, models: [], reason: 'protocol' };
    const protocols = item.protocols;
    if (!Array.isArray(protocols) || !protocols.every((value) => typeof value === 'string'))
      return { ok: false, models: [], reason: 'protocol' };
    const api = Object.keys(PROTOCOLS).find((protocol) => protocols.includes(protocol));
    const inputModalities = item.inputModalities ?? item.input_modalities;
    const parsed = ProviderModelSchema.safeParse({
      id: item.id,
      displayName: item.name,
      api: api === undefined ? undefined : PROTOCOLS[api],
      protocols,
      vendor: item.vendor ?? item.owned_by,
      contextWindow: item.contextLength ?? item.context_length ?? undefined,
      maxTokens: item.maxOutput ?? item.max_output_tokens ?? undefined,
      inputModalities,
      outputModalities: item.outputModalities ?? item.output_modalities,
      capabilities: item.capabilities,
      families: item.families ?? item.endpoints,
      supportsImages: Array.isArray(inputModalities) && inputModalities.includes('image'),
      reasoningEfforts: reasoningEfforts(item),
    });
    if (!parsed.success || api === undefined) return { ok: false, models: [], reason: 'protocol' };
    const model = parsed.data;
    if (model.families && !model.families.includes('chat')) continue;
    if (seen.has(model.id)) continue;
    seen.add(model.id);
    if (modelId === undefined || model.id === modelId)
      models.push({ model, capabilities: model.capabilities });
  }
  return { ok: true, models };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
