/**
 * Graphiti memory through the Graphiti REST service (getzep/graphiti, server/ folder; image zepai/graphiti).
 *  POST /messages {group_id, messages:[{content, role_type, role, name, source_description, timestamp}]} -> 202 (queued; Graphiti
 *       extracts entities and facts in the background with its LLM)
 *  POST /search   {group_ids:[…], query, max_facts} -> {facts:[{fact, valid_at, invalid_at, expired_at, …}]}
 * Each workspace + scope is its own group_id, so tenants never share facts.
 */
import { StepError } from '../errors.js';
import { graphitiUrl, memoryHttp } from './status.js';
import type { Memory, Turn } from './types.js';

async function call(path: string, body: unknown): Promise<any> {
  let res: Response;
  try {
    res = await memoryHttp.fetch(`${graphitiUrl()}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  } catch (e: any) { throw new Error(`Graphiti is not reachable: ${e?.message || e}`); } // retried
  const text = await res.text();
  if (res.status >= 500) throw new Error(`Graphiti had a server error (${res.status}).`);
  if (!res.ok) throw new StepError(`Graphiti could not process the request (${res.status}): ${text.slice(0, 200)}`);
  try { return JSON.parse(text); } catch { return {}; }
}

export class GraphitiMemory implements Memory {
  readonly backend = 'graphiti' as const;
  async recall(_ws: string, group: string, query: string, limit = 8): Promise<string[]> {
    if (!query.trim()) return [];
    const r = await call('/search', { group_ids: [group], query: query.slice(0, 2000), max_facts: limit });
    return (Array.isArray(r?.facts) ? r.facts : []).filter((f: any) => !f.invalid_at && !f.expired_at).map((f: any) => String(f.fact)).filter(Boolean);
  }
  async remember(_ws: string, group: string, fact: string, runId: string | null): Promise<number> {
    const f = fact.replace(/\s+/g, ' ').trim().slice(0, 2000); if (!f) return 0;
    await call('/messages', { group_id: group, messages: [{ content: f, role_type: 'system', role: 'agent memory', name: `fact${runId ? `-${runId}` : ''}`, source_description: 'Fact kept by an EstraFlow agent' }] });
    return 1;
  }
  async storeTurn(_ws: string, group: string, turn: Turn, runId: string | null): Promise<number> {
    const ts = new Date().toISOString();
    await call('/messages', { group_id: group, messages: [
      { content: turn.request.slice(0, 8000), role_type: 'user', role: 'person', name: `turn${runId ? `-${runId}` : ''}-user`, source_description: 'EstraFlow agent conversation', timestamp: ts },
      { content: turn.result.slice(0, 8000), role_type: 'assistant', role: 'EstraFlow agent', name: `turn${runId ? `-${runId}` : ''}-agent`, source_description: 'EstraFlow agent conversation', timestamp: ts },
    ] });
    return 1;
  }
}
