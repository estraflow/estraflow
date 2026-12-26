/** OpenAI through the Responses API (REST, the workspace's own key). */
import { StepError } from '../errors.js';
import { postJson, parseExtraction, EXTRACT_SYSTEM, extractPrompt, type TextResult } from './http.js';

const BASE = () => (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
const P = 'OpenAI';

function outputText(res: any): string {
  if (typeof res.output_text === 'string' && res.output_text) return res.output_text.trim();
  const parts: string[] = [];
  for (const item of res.output ?? []) {
    if (item.type !== 'message') continue;
    for (const c of item.content ?? []) {
      if (c.type === 'refusal') throw new StepError(`OpenAI declined this request.${c.refusal ? ` ${c.refusal}` : ''}`);
      if (c.type === 'output_text' && typeof c.text === 'string') parts.push(c.text);
    }
  }
  return parts.join('').trim();
}
function checkStatus(res: any) {
  if (res.error?.message) throw new StepError(`OpenAI could not finish: ${res.error.message}`);
  if (res.status === 'incomplete') {
    const why = res.incomplete_details?.reason;
    if (why === 'content_filter') throw new StepError('OpenAI declined this request (content filter).');
    if (why === 'max_output_tokens' && !outputText(res)) throw new StepError('OpenAI ran out of output tokens before answering. Shorten the prompt or ask for less.');
  }
}

export async function openaiText(key: string, model: string, system: string | undefined, prompt: string, maxTokens: number): Promise<TextResult> {
  const res = await postJson(P, `${BASE()}/responses`, { authorization: `Bearer ${key}` },
    { model, input: prompt, ...(system ? { instructions: system } : {}), max_output_tokens: maxTokens, store: false });
  checkStatus(res);
  const text = outputText(res);
  if (!text) throw new StepError('OpenAI returned an empty answer.');
  return { text, model: res.model ?? model, usage: res.usage ?? null };
}

export async function openaiExtract(key: string, model: string, text: string, keys: string[]): Promise<Record<string, unknown>> {
  const schema = { type: 'object', properties: Object.fromEntries(keys.map(k => [k, { type: ['string', 'null'] }])), required: keys, additionalProperties: false };
  const res = await postJson(P, `${BASE()}/responses`, { authorization: `Bearer ${key}` }, {
    model, instructions: EXTRACT_SYSTEM, input: extractPrompt(keys, text), max_output_tokens: 4000, store: false,
    text: { format: { type: 'json_schema', name: 'extracted_fields', strict: true, schema } },
  });
  checkStatus(res);
  return parseExtraction(P, outputText(res), keys);
}
