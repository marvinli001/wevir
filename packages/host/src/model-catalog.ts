import {
  type MethodResult,
  ProviderModelSchema,
  PUBLIC_MODEL_BASE_URLS,
  publicProviderModel,
} from '@wevir/protocol';

type Discovery = MethodResult<'provider.discoverModels'>;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

export async function fetchModelCatalog(
  url: string,
  doFetch: typeof fetch,
  credentials?: { apiKey: string; signal?: AbortSignal },
): Promise<{ ok: true; data: unknown[] } | (Discovery & { ok: false })> {
  const signal = AbortSignal.timeout(15_000);
  try {
    const response = await doFetch(url, {
      headers: {
        accept: 'application/json',
        ...(credentials && { authorization: `Bearer ${credentials.apiKey}` }),
      },
      redirect: 'error',
      credentials: 'omit',
      signal: credentials?.signal ? AbortSignal.any([signal, credentials.signal]) : signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      return {
        ok: false,
        models: [],
        reason:
          response.status === 429
            ? 'rate_limited'
            : [401, 403].includes(response.status)
              ? 'auth'
              : 'server',
      };
    }
    if (!response.body) return { ok: false, models: [], reason: 'protocol' };
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > MAX_BODY_BYTES) return { ok: false, models: [], reason: 'protocol' };
      chunks.push(chunk);
    }
    let payload: unknown;
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return { ok: false, models: [], reason: 'protocol' };
    }
    if (!isObject(payload) || !Array.isArray(payload.data))
      return { ok: false, models: [], reason: 'protocol' };
    return { ok: true, data: payload.data };
  } catch {
    return { ok: false, models: [], reason: signal.aborted ? 'timeout' : 'network' };
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function discoverPublicModels(
  catalog: keyof typeof PUBLIC_MODEL_BASE_URLS,
  modelId?: string,
  doFetch: typeof fetch = fetch,
): Promise<Discovery> {
  const result = await fetchModelCatalog(`${PUBLIC_MODEL_BASE_URLS[catalog]}/models`, doFetch);
  if (!result.ok) return result;
  if (result.data.length > 2000) return { ok: false, models: [], reason: 'protocol' };
  const models: Discovery['models'] = [];
  const seen = new Set<string>();
  for (const item of result.data) {
    if (!isObject(item) || typeof item.id !== 'string' || !item.id.trim() || item.id.length > 256)
      return { ok: false, models: [], reason: 'protocol' };
    if (seen.has(item.id) || (modelId !== undefined && modelId !== item.id)) continue;
    if (item.available === false || item.is_ready === false) continue;
    if (catalog === 'openuncensored') {
      if (item.modality !== 'text') continue;
    } else if (
      !Array.isArray(item.output_modalities) ||
      !item.output_modalities.includes('text') ||
      !Array.isArray(item.supported_features) ||
      !item.supported_features.includes('tools')
    )
      continue;
    const parsed = ProviderModelSchema.safeParse({
      id: item.id,
      displayName: item.name,
      contextWindow: item.context_length ?? item.max_model_len ?? undefined,
      maxTokens: item.max_output_length ?? undefined,
      inputModalities: item.input_modalities,
      outputModalities: item.output_modalities,
      capabilities: item.supported_features,
      supportsImages:
        Array.isArray(item.input_modalities) && item.input_modalities.includes('image'),
    });
    if (!parsed.success) return { ok: false, models: [], reason: 'protocol' };
    const model = publicProviderModel(catalog, parsed.data);
    seen.add(model.id);
    models.push({ model, capabilities: model.capabilities, detailsAvailable: true });
  }
  return { ok: true, models };
}
