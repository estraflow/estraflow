import { StepError } from '../errors.js';

/** Parse a JSON field that must be an object, with a clear message naming the field. */
export function parseObject(raw: string | undefined, label: string, example: string, allowEmpty = false): Record<string, unknown> {
  const s = (raw ?? '').trim();
  if (!s) { if (allowEmpty) return {}; throw new StepError(`“${label}” is empty. Write JSON, like ${example}`); }
  let v: unknown;
  try { v = JSON.parse(s); } catch (e: any) {
    throw new StepError(`“${label}” is not valid JSON (${String(e?.message || e).replace(/^JSON\.parse: /, '')}). Write it like ${example}. Put {{ }} values that are text inside quotes.`);
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new StepError(`“${label}” must be a JSON object, like ${example}`);
  return v as Record<string, unknown>;
}
