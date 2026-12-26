/** Google Gemini through the Generative Language REST API (the workspace's own key). */
import { StepError } from '../errors.js';
import { postJson, parseExtraction, EXTRACT_SYSTEM, extractPrompt, type TextResult } from './http.js';

const BASE = () => (process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
const P = 'Google Gemini';
// Gemini answers 400 INVALID_ARGUMENT (reason API_KEY_INVALID) for a bad key.
const badKey = (status: number, msg: string) => status === 400 && /api key not valid|API_KEY_INVALID/i.test(msg);

function answer(res: any): string {
  if (res.promptFeedback?.blockReason) throw new StepError(`Gemini blocked this request (${res.promptFeedback.blockReason}).`);
  const c = res.candidates?.[0];
  if (!c) throw new StepError('Gemini returned no answer.');
  const text = (c.content?.parts ?? []).filter((p: any) => typeof p.text === 'string' && !p.thought).map((p: any) => p.text).join('').trim();
  if (['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII'].includes(c.finishReason)) throw new StepError(`Gemini declined this request (${c.finishReason}).`);
  if (!text && c.finishReason === 'MAX_TOKENS') throw new StepError('Gemini ran out of output tokens before answering. Shorten the prompt or ask for less.');
  if (!text) throw new StepError('Gemini returned an empty answer.');
  return text;
}
const url = (model: string) => `${BASE()}/models/${encodeURIComponent(model.replace(/^models\//, ''))}:generateContent`;

export async function geminiText(key: string, model: string, system: string | undefined, prompt: string, maxTokens: number): Promise<TextResult> {
  const res = await postJson(P, url(model), { 'x-goog-api-key': key }, {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    generationConfig: { maxOutputTokens: maxTokens },
  }, { badKey });
  return { text: answer(res), model: res.modelVersion ?? model, usage: res.usageMetadata ?? null };
}

export async function geminiExtract(key: string, model: string, text: string, keys: string[]): Promise<Record<string, unknown>> {
  const res = await postJson(P, url(model), { 'x-goog-api-key': key }, {
    contents: [{ role: 'user', parts: [{ text: extractPrompt(keys, text) }] }],
    systemInstruction: { parts: [{ text: EXTRACT_SYSTEM }] },
    generationConfig: {
      maxOutputTokens: 4000, responseMimeType: 'application/json',
      responseSchema: { type: 'OBJECT', properties: Object.fromEntries(keys.map(k => [k, { type: 'STRING', nullable: true }])), required: keys },
    },
  }, { badKey });
  return parseExtraction(P, answer(res), keys);
}
