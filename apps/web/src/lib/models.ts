/**
 * AI models for every model picker. GET /api/models lists each model with whether it can be used now;
 * until that endpoint exists the pickers fall back to the step catalogue's MODEL_OPTS.
 */
import { useEffect, useState } from 'react';
import { MODEL_IDS, MODEL_OPTS, type Settings } from '@estraflow/core';
import { api } from '../api';
import { useStore } from '../state/store';

export interface ModelInfo { id: string; label: string; provider: string; live: boolean; reason?: string }

/** Settings fields added for any-provider AI (optional until the backend sends them). */
export interface AiSettingsExtra {
  openaiModel?: string; geminiModel?: string; compatibleBaseUrl?: string; compatibleModel?: string; hasCompatibleKey?: boolean;
}
export const aiExtra = (s: Settings | null): AiSettingsExtra => (s ?? {}) as unknown as AiSettingsExtra;

/** Is any AI provider usable (so AI steps give live answers)? */
export function aiLive(s: Settings | null, models?: ModelInfo[] | null): boolean {
  if (models?.length) return models.some(m => m.live);
  if (!s) return false;
  const x = aiExtra(s);
  return !!(s.hasAnthropicKey || s.envKey || s.hasOpenAIKey || s.hasGeminiKey || (x.compatibleBaseUrl && x.compatibleModel));
}

const providerOf = (label: string): string => (/claude/i.test(label) ? 'anthropic' : /openai/i.test(label) ? 'openai' : /gemini/i.test(label) ? 'gemini' : /other/i.test(label) ? 'compatible' : 'default');

/** Step-level fallback: MODEL_OPTS labels (the value AI steps store). */
function fallback(s: Settings | null): ModelInfo[] {
  const x = aiExtra(s);
  const live: Record<string, boolean> = {
    default: aiLive(s), anthropic: !!(s?.hasAnthropicKey || s?.envKey), openai: !!s?.hasOpenAIKey, gemini: !!s?.hasGeminiKey,
    compatible: !!(x.compatibleBaseUrl && x.compatibleModel),
  };
  return (MODEL_OPTS as readonly string[]).map(label => {
    const provider = providerOf(label);
    return { id: label, label, provider, live: live[provider] ?? false, reason: live[provider] ? undefined : 'Add a key in Settings → AI models' };
  });
}

let cache: { key: string; p: Promise<ModelInfo[] | null> } | null = null;

/** Models for pickers. `live` is false while falling back to the built-in list. */
export function useModels(): { models: ModelInfo[]; fromApi: boolean } {
  const settings = useStore(s => s.settings);
  const ws = useStore(s => s.me?.workspace.id ?? '');
  const [list, setList] = useState<ModelInfo[] | null>(null);
  // Refetch when settings change (a new key makes models live).
  const x = aiExtra(settings);
  const key = [ws, settings?.defaultModel, settings?.hasAnthropicKey, settings?.hasOpenAIKey, settings?.hasGeminiKey, x.hasCompatibleKey, x.compatibleModel, x.openaiModel, x.geminiModel].join('|');
  useEffect(() => {
    if (!cache || cache.key !== key) cache = { key, p: api.models().then(m => (Array.isArray(m) && m.length ? m : null)).catch(() => null) };
    let alive = true;
    void cache.p.then(m => { if (alive) setList(m); });
    return () => { alive = false; };
  }, [key]);
  return list ? { models: list, fromApi: true } : { models: fallback(settings), fromApi: false };
}

/** Choices for the workspace default model (stored as a model id). */
export function defaultModelChoices(models: ModelInfo[], fromApi: boolean, current: string): ModelInfo[] {
  const out = fromApi
    ? models.filter(m => !/^default/i.test(m.id) && !/^default/i.test(m.label))
    : Object.entries(MODEL_IDS).map(([label, id]) => ({ id, label, provider: 'anthropic', live: true }));
  if (current && !out.some(m => m.id === current)) out.push({ id: current, label: current, provider: '', live: true });
  return out;
}
