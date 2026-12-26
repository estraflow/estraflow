/**
 * Tool calling for the AI agent step: one model turn in one internal format, mapped to each provider.
 *  - Claude: Messages API through the official SDK. tool_choice auto (forced tool use is a 400 on Opus/Sonnet 5.5),
 *    strict tool schemas, stop_reason checked (tool_use, end_turn, max_tokens, refusal). The assistant content is replayed
 *    unchanged (thinking blocks included) and every tool_result of a turn goes back in one user message.
 *  - OpenAI: Responses API function calling (store: false, reasoning items replayed with their encrypted content).
 *  - Gemini: generateContent function calling (model parts replayed as returned, so thought signatures are kept).
 * Messages are plain JSON so they can live in Temporal workflow state.
 */
import type Anthropic from '@anthropic-ai/sdk';
import { StepError } from '../errors.js';
import { explain } from '../claude.js';
import { postJson } from './http.js';

export interface AgentToolDef { name: string; description: string; schema: Record<string, any>; strict: boolean }
export interface AgentToolCallReq { id: string; name: string; input: Record<string, unknown> }
export interface AgentToolResultMsg { id: string; name: string; content: string; isError?: boolean }
export type AgentMsg =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string; calls: AgentToolCallReq[]; raw?: unknown }
  | { role: 'tool'; results: AgentToolResultMsg[] };
export interface AgentTurnRequest { system: string; messages: AgentMsg[]; tools: AgentToolDef[]; maxTokens: number }
export interface AgentTurnResult {
  stop: 'tool_use' | 'end' | 'max_tokens' | 'refusal';
  text: string; calls: AgentToolCallReq[]; raw: unknown; model: string; usage: unknown;
}

const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

// ---------- Claude ----------
export function anthropicRequest(model: string, req: AgentTurnRequest): Record<string, any> {
  const messages: any[] = req.messages.map(m => {
    if (m.role === 'user') return { role: 'user', content: m.text };
    if (m.role === 'assistant') return { role: 'assistant', content: Array.isArray(m.raw) ? m.raw : [
      ...(m.text ? [{ type: 'text', text: m.text }] : []),
      ...m.calls.map(c => ({ type: 'tool_use', id: c.id, name: c.name, input: c.input })),
    ] };
    // All results of one turn in a single user message.
    return { role: 'user', content: m.results.map(r => ({ type: 'tool_result', tool_use_id: r.id, content: r.content, ...(r.isError ? { is_error: true } : {}) })) };
  });
  return {
    model, max_tokens: req.maxTokens, system: req.system, messages,
    ...(req.tools.length ? { tools: req.tools.map(t => ({ name: t.name, description: t.description, input_schema: t.schema, ...(t.strict ? { strict: true } : {}) })), tool_choice: { type: 'auto' } } : {}),
  };
}
export function anthropicResult(res: any, model: string): AgentTurnResult {
  const content: any[] = Array.isArray(res?.content) ? res.content : [];
  const text = content.filter(b => b.type === 'text').map(b => b.text ?? '').join('').trim();
  const calls = content.filter(b => b.type === 'tool_use').map(b => ({ id: String(b.id), name: String(b.name), input: asObject(b.input) }));
  const base = { text, calls, raw: content, model: res?.model ?? model, usage: res?.usage ?? null };
  switch (res?.stop_reason) {
    case 'refusal': return { ...base, calls: [], stop: 'refusal', text: text || ('Claude declined this request.' + (res.stop_details?.explanation ? ` ${res.stop_details.explanation}` : '')) };
    case 'max_tokens': return { ...base, calls: [], stop: 'max_tokens' }; // a cut-off tool call may be incomplete: never run it
    case 'tool_use': return { ...base, stop: calls.length ? 'tool_use' : 'end' };
    default: return { ...base, calls: [], stop: 'end' };
  }
}
export async function anthropicTurn(client: Anthropic, model: string, req: AgentTurnRequest): Promise<AgentTurnResult> {
  const params = anthropicRequest(model, req);
  try {
    // Opus 5.5 and Sonnet 5.5: let the API retry a refused request on a fallback model (same as claude.ts).
    const res: any = model === 'claude-haiku-5-5'
      ? await client.messages.create(params as any)
      : await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } as any);
    return anthropicResult(res, model);
  } catch (e) { return explain(e); }
}

// ---------- OpenAI (Responses API) ----------
const OPENAI_BASE = () => (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
export function openaiRequest(model: string, req: AgentTurnRequest): Record<string, any> {
  const input: any[] = [];
  for (const m of req.messages) {
    if (m.role === 'user') input.push({ role: 'user', content: m.text });
    else if (m.role === 'assistant') {
      if (Array.isArray(m.raw)) input.push(...m.raw);
      else {
        if (m.text) input.push({ role: 'assistant', content: m.text });
        for (const c of m.calls) input.push({ type: 'function_call', call_id: c.id, name: c.name, arguments: JSON.stringify(c.input) });
      }
    } else for (const r of m.results) input.push({ type: 'function_call_output', call_id: r.id, output: r.isError ? `ERROR: ${r.content}` : r.content });
  }
  return {
    model, instructions: req.system, input, max_output_tokens: req.maxTokens, store: false, include: ['reasoning.encrypted_content'],
    ...(req.tools.length ? { tools: req.tools.map(t => ({ type: 'function', name: t.name, description: t.description, parameters: t.schema, strict: t.strict })), tool_choice: 'auto' } : {}),
  };
}
export function openaiResult(res: any, model: string): AgentTurnResult {
  if (res?.error?.message) throw new StepError(`OpenAI could not finish: ${res.error.message}`);
  const output: any[] = Array.isArray(res?.output) ? res.output : [];
  const texts: string[] = [], calls: AgentToolCallReq[] = [];
  let refusal = '';
  for (const item of output) {
    if (item.type === 'function_call') {
      let args: unknown = {}; try { args = JSON.parse(item.arguments || '{}'); } catch { args = {}; }
      calls.push({ id: String(item.call_id), name: String(item.name), input: asObject(args) });
    } else if (item.type === 'message') {
      for (const c of item.content ?? []) {
        if (c.type === 'output_text' && typeof c.text === 'string') texts.push(c.text);
        if (c.type === 'refusal') refusal = c.refusal || 'OpenAI declined this request.';
      }
    }
  }
  const base = { text: texts.join('').trim(), calls, raw: output, model: res?.model ?? model, usage: res?.usage ?? null };
  if (refusal) return { ...base, calls: [], stop: 'refusal', text: refusal };
  if (res?.status === 'incomplete') {
    if (res.incomplete_details?.reason === 'content_filter') return { ...base, calls: [], stop: 'refusal', text: 'OpenAI declined this request (content filter).' };
    return { ...base, calls: [], stop: 'max_tokens' };
  }
  return { ...base, stop: calls.length ? 'tool_use' : 'end' };
}
export async function openaiTurn(key: string, model: string, req: AgentTurnRequest): Promise<AgentTurnResult> {
  const res = await postJson('OpenAI', `${OPENAI_BASE()}/responses`, { authorization: `Bearer ${key}` }, openaiRequest(model, req));
  return openaiResult(res, model);
}

// ---------- Gemini ----------
const GEMINI_BASE = () => (process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
/** JSON Schema -> Gemini's OpenAPI-style schema (type arrays become nullable, unsupported keys dropped). */
export function geminiSchema(s: any): any {
  if (!s || typeof s !== 'object') return { type: 'STRING' };
  const out: any = {};
  let type = s.type;
  if (Array.isArray(type)) { if (type.includes('null')) out.nullable = true; type = type.find((t: string) => t !== 'null') ?? 'string'; }
  if (!type) type = s.properties ? 'object' : s.items ? 'array' : 'string';
  out.type = String(type).toUpperCase();
  if (s.description) out.description = String(s.description);
  if (Array.isArray(s.enum)) { const e = s.enum.filter((x: unknown) => x !== null).map(String); if (e.length) { out.enum = e; out.format = 'enum'; } }
  if (out.type === 'OBJECT') {
    const props = s.properties && typeof s.properties === 'object' ? s.properties : {};
    out.properties = Object.fromEntries(Object.entries(props).map(([k, v]) => [k, geminiSchema(v)]));
    const req = Array.isArray(s.required) ? s.required.filter((k: string) => k in props) : [];
    if (req.length) out.required = req;
  }
  if (out.type === 'ARRAY') out.items = geminiSchema(s.items ?? { type: 'string' });
  return out;
}
export function geminiRequest(req: AgentTurnRequest): Record<string, any> {
  const contents: any[] = req.messages.map(m => {
    if (m.role === 'user') return { role: 'user', parts: [{ text: m.text }] };
    if (m.role === 'assistant') return { role: 'model', parts: Array.isArray(m.raw) ? m.raw : [
      ...(m.text ? [{ text: m.text }] : []), ...m.calls.map(c => ({ functionCall: { name: c.name, args: c.input } })),
    ] };
    return { role: 'user', parts: m.results.map(r => ({ functionResponse: { name: r.name, response: r.isError ? { error: r.content } : { result: r.content } } })) };
  });
  return {
    contents, systemInstruction: { parts: [{ text: req.system }] }, generationConfig: { maxOutputTokens: req.maxTokens },
    ...(req.tools.length ? {
      tools: [{ functionDeclarations: req.tools.map(t => {
        const p = geminiSchema(t.schema);
        return { name: t.name, description: t.description, ...(Object.keys(p.properties ?? {}).length ? { parameters: p } : {}) };
      }) }],
      toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
    } : {}),
  };
}
export function geminiResult(res: any, model: string): AgentTurnResult {
  if (res?.promptFeedback?.blockReason) return { stop: 'refusal', text: `Gemini blocked this request (${res.promptFeedback.blockReason}).`, calls: [], raw: [], model, usage: res.usageMetadata ?? null };
  const c = res?.candidates?.[0];
  if (!c) throw new StepError('Gemini returned no answer.');
  const parts: any[] = c.content?.parts ?? [];
  const text = parts.filter(p => typeof p.text === 'string' && !p.thought).map(p => p.text).join('').trim();
  const calls = parts.filter(p => p.functionCall).map((p, i) => ({ id: String(p.functionCall.id ?? `call_${i + 1}`), name: String(p.functionCall.name), input: asObject(p.functionCall.args) }));
  const base = { text, calls, raw: parts, model: res.modelVersion ?? model, usage: res.usageMetadata ?? null };
  if (['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII'].includes(c.finishReason)) return { ...base, calls: [], stop: 'refusal', text: `Gemini declined this request (${c.finishReason}).` };
  if (c.finishReason === 'MAX_TOKENS' && !calls.length) return { ...base, stop: 'max_tokens' };
  if (c.finishReason === 'MALFORMED_FUNCTION_CALL') return { ...base, calls: [], stop: 'end', text: text || 'Gemini produced a tool call it could not finish.' };
  return { ...base, stop: calls.length ? 'tool_use' : 'end' };
}
export async function geminiTurn(key: string, model: string, req: AgentTurnRequest): Promise<AgentTurnResult> {
  const url = `${GEMINI_BASE()}/models/${encodeURIComponent(model.replace(/^models\//, ''))}:generateContent`;
  const badKey = (status: number, msg: string) => status === 400 && /api key not valid|API_KEY_INVALID/i.test(msg);
  const res = await postJson('Google Gemini', url, { 'x-goog-api-key': key }, geminiRequest(req), { badKey });
  return geminiResult(res, model);
}
