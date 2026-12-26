/**
 * "Any other AI": any server that speaks the OpenAI Chat Completions API (POST <base>/chat/completions).
 * Covers Mistral, DeepSeek, Groq, Together, OpenRouter, Azure OpenAI (v1 endpoint), and local Ollama / vLLM / LM Studio.
 * Workspace settings: compatible_base_url, compatible_model, and the optional secret "compatible" (API key).
 * The base URL goes through the private-network guard: local servers (Ollama on localhost) need ALLOW_PRIVATE_NETWORK=1.
 */
import { StepError } from '../errors.js';
import { assertPublicUrl } from '../steps/net.js';
import { postJson, parseExtraction, EXTRACT_SYSTEM, extractPrompt, type TextResult } from './http.js';
import type { AgentTurnRequest, AgentTurnResult, AgentToolCallReq } from './agent.js';

const P = 'The AI server';
export interface CompatibleTarget { baseUrl: string; model: string; key: string | null }

/** <base>/chat/completions, keeping a query string (Azure's ?api-version=…) at the end. */
export function chatUrl(base: string): string {
  const [path, query] = base.trim().split('?', 2);
  return `${path.replace(/\/+$/, '').replace(/\/chat\/completions$/, '')}/chat/completions${query ? `?${query}` : ''}`;
}
async function post(t: CompatibleTarget, body: Record<string, unknown>): Promise<any> {
  const url = chatUrl(t.baseUrl);
  await assertPublicUrl(url);
  const headers: Record<string, string> = {};
  if (t.key) { headers.authorization = `Bearer ${t.key}`; if (/\.azure\.com$/i.test(new URL(url).hostname)) headers['api-key'] = t.key; }
  return postJson(P, url, headers, { model: t.model, ...body });
}
function message(res: any): { msg: any; finish: string } {
  if (res?.error?.message) throw new StepError(`${P} could not finish: ${res.error.message}`);
  const c = res?.choices?.[0];
  if (!c) throw new StepError(`${P} returned no answer.`);
  return { msg: c.message ?? {}, finish: String(c.finish_reason ?? '') };
}
const textOf = (msg: any) => (typeof msg.content === 'string' ? msg.content : Array.isArray(msg.content) ? msg.content.map((p: any) => p?.text ?? '').join('') : '').trim();

export async function compatibleText(t: CompatibleTarget, system: string | undefined, prompt: string, maxTokens: number): Promise<TextResult> {
  const res = await post(t, { messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }], max_tokens: maxTokens });
  const { msg, finish } = message(res);
  if (msg.refusal) throw new StepError(`${P} declined this request. ${msg.refusal}`);
  if (finish === 'content_filter') throw new StepError(`${P} declined this request (content filter).`);
  const text = textOf(msg);
  if (!text && finish === 'length') throw new StepError(`${P} ran out of output tokens before answering.`);
  if (!text) throw new StepError(`${P} returned an empty answer.`);
  return { text, model: res.model ?? t.model, usage: res.usage ?? null };
}

/** Structured output with json_schema where the server supports it; otherwise ask for JSON in the prompt and parse it. */
export async function compatibleExtract(t: CompatibleTarget, text: string, keys: string[]): Promise<Record<string, unknown>> {
  const schema = { type: 'object', properties: Object.fromEntries(keys.map(k => [k, { type: ['string', 'null'] }])), required: keys, additionalProperties: false };
  const messages = [{ role: 'system', content: EXTRACT_SYSTEM }, { role: 'user', content: extractPrompt(keys, text) }];
  let res: any;
  try {
    res = await post(t, { messages, max_tokens: 4000, response_format: { type: 'json_schema', json_schema: { name: 'extracted_fields', strict: true, schema } } });
  } catch (e) {
    if (!(e instanceof StepError) || !/could not process the request/.test(e.message)) throw e;
    res = await post(t, { messages: [messages[0], { role: 'user', content: `${extractPrompt(keys, text)}\n\nReply with only a JSON object with exactly these keys: ${keys.join(', ')}.` }], max_tokens: 4000 });
  }
  return parseExtraction(P, textOf(message(res).msg), keys);
}

export function compatibleRequest(req: AgentTurnRequest): Record<string, any> {
  const messages: any[] = [{ role: 'system', content: req.system }];
  for (const m of req.messages) {
    if (m.role === 'user') messages.push({ role: 'user', content: m.text });
    else if (m.role === 'assistant') messages.push({ role: 'assistant', content: m.text || null,
      ...(m.calls.length ? { tool_calls: m.calls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input) } })) } : {}) });
    else for (const r of m.results) messages.push({ role: 'tool', tool_call_id: r.id, content: r.isError ? `ERROR: ${r.content}` : r.content });
  }
  return {
    messages, max_tokens: req.maxTokens,
    // strict is left out: many compatible servers reject it.
    ...(req.tools.length ? { tools: req.tools.map(x => ({ type: 'function', function: { name: x.name, description: x.description, parameters: x.schema } })), tool_choice: 'auto' } : {}),
  };
}
export function compatibleResult(res: any, model: string): AgentTurnResult {
  const { msg, finish } = message(res);
  const calls: AgentToolCallReq[] = (Array.isArray(msg.tool_calls) ? msg.tool_calls : []).filter((c: any) => c?.function?.name).map((c: any, i: number) => {
    let args: unknown = {}; try { args = typeof c.function.arguments === 'string' ? JSON.parse(c.function.arguments || '{}') : c.function.arguments ?? {}; } catch { args = {}; }
    return { id: String(c.id ?? `call_${i + 1}`), name: String(c.function.name), input: args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {} };
  });
  const base = { text: textOf(msg), calls, raw: null, model: res.model ?? model, usage: res.usage ?? null };
  if (msg.refusal) return { ...base, calls: [], stop: 'refusal', text: String(msg.refusal) };
  if (finish === 'content_filter') return { ...base, calls: [], stop: 'refusal', text: `${P} declined this request (content filter).` };
  if (finish === 'length') return { ...base, calls: [], stop: 'max_tokens' }; // a cut-off tool call is never run
  return { ...base, stop: calls.length ? 'tool_use' : 'end' };
}
export async function compatibleTurn(t: CompatibleTarget, req: AgentTurnRequest): Promise<AgentTurnResult> {
  return compatibleResult(await post(t, compatibleRequest(req)), t.model);
}
