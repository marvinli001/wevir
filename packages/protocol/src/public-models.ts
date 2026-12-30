import type { ProviderModel, ProviderReasoningLevel } from './entities.js';
import { inferredReasoningEfforts } from './provider-models.js';

export const PUBLIC_MODEL_BASE_URLS = {
  openuncensored: 'https://api.openuncensored.com/v1',
  chutes: 'https://llm.chutes.ai/v1',
  nearai: 'https://cloud-api.near.ai/v1',
} as const;
type Catalog = keyof typeof PUBLIC_MODEL_BASE_URLS;

export function publicModelCatalog(baseURL: string): Catalog | undefined {
  const base = baseURL.trim().replace(/\/+$/, '');
  return (Object.keys(PUBLIC_MODEL_BASE_URLS) as Catalog[]).find(
    (key) => PUBLIC_MODEL_BASE_URLS[key] === base,
  );
}

// Public catalogs report reasoning support but not the template's accepted effort values.
function efforts(catalog: Catalog, id: string): ProviderReasoningLevel[] {
  if (catalog === 'openuncensored') {
    if (/^(deepseek-v4\.1-flash|deepseek-rsi|kimi-k3\.1-pro|glm-5\.3-flash)/i.test(id))
      return ['off', 'low', 'high', 'max'];
    if (/^qwen4-35b-a3b-uncensored/i.test(id)) return ['off', 'low', 'high', 'xhigh'];
    if (/^inkling-2-small/i.test(id)) return ['off', 'medium'];
    return [];
  }
  if (catalog === 'nearai') {
    if (id === 'z-ai/glm-5.3-flash') return ['low', 'medium', 'high', 'max'];
    if (/^openai\/gpt-5\.6-/.test(id)) return ['low', 'medium', 'high', 'xhigh'];
    if (/^(?:x-ai\/grok|google\/gemini)/i.test(id)) return ['low', 'medium', 'high'];
    const known = inferredReasoningEfforts(id);
    if (known) return known;
  }
  const name = id.split('/').at(-1) ?? id;
  if (/^DeepSeek-V4/i.test(name)) return ['off', 'low', 'high', 'max'];
  if (/^(?:Kimi-K3|GLM-5\.[34])/i.test(name)) return ['low', 'high', 'max'];
  if (/^GLM-5\.2/i.test(name)) return ['off', 'high', 'max'];
  if (/^Qwen3\.8-27B/i.test(name)) return ['off', 'low', 'medium', 'xhigh'];
  if (/^Qwen4-/i.test(name)) return ['off', 'low', 'high', 'xhigh'];
  if (/^gpt-oss-/i.test(name)) return ['low', 'medium', 'high'];
  if (/^(?:Qwen3\.[56]|GLM-5\.1|DeepSeek-V3\.2|Kimi-K2\.7|gemma-4)/i.test(name))
    return ['off', 'medium'];
  return [];
}

/** Keep the desktop starter list and models selected later from Host on the same protocol. */
export function publicProviderModel(catalog: Catalog, model: ProviderModel): ProviderModel {
  const { id, capabilities } = model;
  return {
    ...model,
    ...(catalog === 'nearai' && id.startsWith('openai/') && { api: 'openai-responses' }),
    ...(catalog === 'nearai' && id.startsWith('anthropic/') && { api: 'anthropic-messages' }),
    reasoningEfforts:
      capabilities && !capabilities.includes('reasoning') ? [] : efforts(catalog, id),
  };
}
