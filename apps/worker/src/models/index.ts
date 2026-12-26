/**
 * Model layer: one call shape for every AI provider. Owned by the AI workstream.
 * Executors call these; they never call a provider directly.
 *
 * Providers and keys (Settings, stored encrypted per workspace):
 *  - Claude (anthropic): workspace key or ANTHROPIC_API_KEY. Model ids "claude-…".
 *  - OpenAI: workspace key "openai". Step label "OpenAI GPT (own key)" uses the workspace setting "openai_model"
 *    (default DEFAULT_OPENAI_MODEL, or env OPENAI_MODEL). Ids "gpt-…", "o1…", "o3…", "o4…" also work directly.
 *  - Any other AI (OpenAI-compatible Chat Completions): settings "compatible_base_url" + "compatible_model", optional secret
 *    "compatible". Label "Any other AI (from Settings)". The URL passes the private-network guard (local servers: ALLOW_PRIVATE_NETWORK=1).
 *  - Google Gemini: workspace key "gemini". Step label "Google Gemini (own key)" uses the setting "gemini_model"
 *    (default DEFAULT_GEMINI_MODEL, or env GEMINI_MODEL). Ids "gemini-…" also work directly.
 */
import { getSecretSetting, getSetting } from '@estraflow/backend';
import { claudeClient, claudeText, claudeExtract } from '../claude.js';
import { StepError } from '../errors.js';
import { openaiText, openaiExtract } from './openai.js';
import { geminiText, geminiExtract } from './gemini.js';
import { anthropicTurn, openaiTurn, geminiTurn, type AgentTurnRequest, type AgentTurnResult } from './agent.js';
import { compatibleText, compatibleExtract, compatibleTurn, type CompatibleTarget } from './compatible.js';
import { MODEL_PROVIDER_LABELS } from '@estraflow/core';

export type Provider = 'anthropic' | 'openai' | 'gemini' | 'compatible';

/** Defaults when a workspace has not chosen a model. Change here (or with env OPENAI_MODEL / GEMINI_MODEL). */
export const DEFAULT_OPENAI_MODEL = 'gpt-5.2';
/** "gemini-flash-latest" is Google's alias for its newest Flash model, so the default stays current. */
export const DEFAULT_GEMINI_MODEL = 'gemini-flash-latest';

/** Step labels (core MODEL_OPTS) that pick a provider rather than a model. */
export const PROVIDER_LABELS: Record<string, Provider> = MODEL_PROVIDER_LABELS;
const NAME: Record<Provider, string> = { anthropic: 'Claude', openai: 'OpenAI', gemini: 'Google Gemini', compatible: 'The AI server' };

/** Provider of a model id or step label, or null when unknown. */
export function providerOf(modelId: string): Provider | null {
  if (!modelId) return null;
  if (PROVIDER_LABELS[modelId]) return PROVIDER_LABELS[modelId];
  if (modelId.startsWith('claude-')) return 'anthropic';
  if (/^(gpt-|chatgpt-|o[1-9](-|$))/.test(modelId)) return 'openai';
  if (/^(models\/)?gemini-/.test(modelId)) return 'gemini';
  return null;
}

const setting = async (ws: string, k: string) => ((await getSetting<string>(ws, k)) ?? '').trim();

/** The concrete model id to call: provider labels resolve to the workspace's chosen model. */
export async function resolveModel(ws: string, modelId: string): Promise<{ provider: Provider; model: string } | null> {
  const provider = providerOf(modelId); if (!provider) return null;
  if (!PROVIDER_LABELS[modelId]) return { provider, model: modelId };
  if (provider === 'openai') return { provider, model: (await setting(ws, 'openai_model')) || process.env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL };
  if (provider === 'compatible') return { provider, model: await setting(ws, 'compatible_model') };
  return { provider, model: (await setting(ws, 'gemini_model')) || process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL };
}

async function providerKey(ws: string, provider: 'openai' | 'gemini' | 'compatible'): Promise<string | null> {
  try { return (await getSecretSetting(ws, provider))?.trim() || null; }
  catch { throw new StepError(`The saved ${provider === 'compatible' ? 'AI server' : NAME[provider]} key cannot be read (the server's SECRET_KEY changed). Save the key again in Settings.`); }
}
/** "Any other AI": base URL and model from Settings; the key is optional (local servers need none). */
async function compatibleTarget(ws: string): Promise<CompatibleTarget | null> {
  const baseUrl = await setting(ws, 'compatible_base_url'), model = await setting(ws, 'compatible_model');
  if (!baseUrl || !model) return null;
  return { baseUrl, model, key: await providerKey(ws, 'compatible') };
}

/** Why a model cannot be called in this workspace, or null when it can. */
export async function whyNot(ws: string, modelId: string): Promise<string | null> {
  const p = providerOf(modelId);
  if (!p) return 'Unknown model.';
  try {
    if (p === 'anthropic') return (await claudeClient(ws)) ? null : 'Add a Claude key in Settings.';
    if (p === 'compatible') return (await compatibleTarget(ws)) ? null : 'Set the server address and model name for "Any other AI" in Settings.';
    return (await providerKey(ws, p)) ? null : `Add your ${NAME[p]} key in Settings.`;
  } catch (e: any) { return String(e?.message || e); }
}
/** Is a live call possible for this model in this workspace? */
export async function canCall(ws: string, modelId: string): Promise<boolean> { return (await whyNot(ws, modelId)) === null; }

type Target = { provider: 'anthropic'; model: string; claude: NonNullable<Awaited<ReturnType<typeof claudeClient>>> }
  | { provider: 'openai' | 'gemini'; model: string; key: string } | { provider: 'compatible'; model: string; c: CompatibleTarget };
async function target(ws: string, modelId: string): Promise<Target> {
  const r = await resolveModel(ws, modelId);
  if (!r) throw new StepError(`Unknown model “${modelId}”. Pick a model in the step or in Settings.`);
  if (r.provider === 'anthropic') {
    const claude = await claudeClient(ws); if (!claude) throw new StepError('No Claude key: add one in Settings.');
    return { provider: 'anthropic', model: r.model, claude };
  }
  if (r.provider === 'compatible') {
    const c = await compatibleTarget(ws);
    if (!c) throw new StepError('"Any other AI" is not set up: add the server address and model name in Settings.');
    return { provider: 'compatible', model: c.model, c };
  }
  const key = await providerKey(ws, r.provider);
  if (!key) throw new StepError(`No ${NAME[r.provider]} key: add your own key in Settings.`);
  return { provider: r.provider, model: r.model, key };
}

export async function complete(ws: string, modelId: string, system: string | undefined, prompt: string, maxTokens = 8000): Promise<{ text: string; model: string; usage: unknown }> {
  const t = await target(ws, modelId);
  if (t.provider === 'anthropic') return claudeText(t.claude, t.model, system, prompt, maxTokens);
  if (t.provider === 'compatible') return compatibleText(t.c, system, prompt, maxTokens);
  if (t.provider === 'openai') return openaiText(t.key, t.model, system, prompt, maxTokens);
  return geminiText(t.key, t.model, system, prompt, maxTokens);
}

export async function extract(ws: string, modelId: string, text: string, keys: string[]): Promise<Record<string, unknown>> {
  const t = await target(ws, modelId);
  if (t.provider === 'anthropic') return claudeExtract(t.claude, t.model, text, keys);
  if (t.provider === 'compatible') return compatibleExtract(t.c, text, keys);
  if (t.provider === 'openai') return openaiExtract(t.key, t.model, text, keys);
  return geminiExtract(t.key, t.model, text, keys);
}

/** One tool-calling turn of the AI agent step (models/agent.ts maps it to each provider). */
export async function agentTurn(ws: string, modelId: string, req: AgentTurnRequest): Promise<AgentTurnResult> {
  const t = await target(ws, modelId);
  if (t.provider === 'anthropic') return anthropicTurn(t.claude, t.model, req);
  if (t.provider === 'compatible') return compatibleTurn(t.c, req);
  if (t.provider === 'openai') return openaiTurn(t.key, t.model, req);
  return geminiTurn(t.key, t.model, req);
}
