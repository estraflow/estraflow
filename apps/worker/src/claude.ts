/** Claude calls for AI steps. Uses the workspace's own key (Settings) or ANTHROPIC_API_KEY. */
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { getAnthropicKey } from '@estraflow/backend';
import { StepError } from './errors.js';

export async function claudeClient(ws: string): Promise<Anthropic | null> {
  const key = await getAnthropicKey(ws);
  return key ? new Anthropic({ apiKey: key }) : null;
}

/** Turn API errors into clear step errors; keep transient ones retryable. */
export function explain(err: unknown): never {
  if (err instanceof Anthropic.AuthenticationError) throw new StepError('Claude rejected the API key. Update it in Settings.');
  if (err instanceof Anthropic.PermissionDeniedError) throw new StepError('This Claude key is not allowed to use that model.');
  if (err instanceof Anthropic.NotFoundError) throw new StepError('Claude could not find that model.');
  if (err instanceof Anthropic.BadRequestError) throw new StepError(`Claude could not process the request: ${err.message}`);
  if (err instanceof Anthropic.RateLimitError) throw err; // retried by Temporal
  if (err instanceof Anthropic.APIError) throw err;       // 5xx and network: retried
  throw err;
}

function textOf(res: { content: Array<{ type: string; text?: string }> }): string {
  return res.content.filter(b => b.type === 'text').map(b => b.text ?? '').join('').trim();
}
function checkRefusal(res: any): void {
  if (res.stop_reason === 'refusal') throw new StepError('Claude declined this request.' + (res.stop_details?.explanation ? ` ${res.stop_details.explanation}` : ''));
}

export async function claudeText(client: Anthropic, model: string, system: string | undefined, prompt: string, maxTokens = 8000): Promise<{ text: string; model: string; usage: unknown }> {
  const params: any = { model, max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }], ...(system ? { system } : {}) };
  try {
    // Opus 5.5 and Sonnet 5.5: let the API retry a refused request on a fallback model.
    const res: any = model === 'claude-haiku-5-5'
      ? await client.messages.create(params)
      : await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
    checkRefusal(res);
    return { text: textOf(res), model: res.model, usage: res.usage };
  } catch (e) { return explain(e); }
}

/** Structured extraction: one nullable string per field; numbers converted after. */
export async function claudeExtract(client: Anthropic, model: string, text: string, keys: string[]): Promise<Record<string, unknown>> {
  const schema = z.object(Object.fromEntries(keys.map(k => [k, z.string().nullable()])));
  try {
    const res: any = await client.messages.parse({
      model, max_tokens: 4000,
      system: 'You extract data from text. Use null when a field is missing. Write amounts as plain digits with no currency symbol or separators.',
      messages: [{ role: 'user', content: `Extract these fields: ${keys.join(', ')}.\n\nText:\n${text}` }],
      output_config: { format: zodOutputFormat(schema) },
    } as any);
    checkRefusal(res);
    const out: Record<string, unknown> = { ...(res.parsed_output ?? {}) };
    for (const [k, v] of Object.entries(out)) if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) out[k] = Number(v);
    if (!res.parsed_output) throw new StepError('Claude did not return the fields in the expected format.');
    return out;
  } catch (e) { if (e instanceof StepError) throw e; return explain(e); }
}
