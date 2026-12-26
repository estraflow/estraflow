/** Postgres memory: short facts in memory_facts, recalled by keyword overlap, newest first. No AI calls. */
import { q } from '@estraflow/backend';
import type { Memory, Turn } from './types.js';

const STOP = new Set('the and for with that this from what have has was were are you your our their they them his her about into over under then than when which who whom will would could should can not but any all how why where there here just also only very more most some such each other been being does did doing done'.split(' '));
export const keywords = (s: string) => [...new Set((s.toLowerCase().match(/[\p{L}\p{N}@._-]+/gu) ?? []).map(w => w.replace(/^[._-]+|[._-]+$/g, '')).filter(w => w.length > 2 && !STOP.has(w)))];

/** Rank facts: more shared keywords first, then newer. With no overlap, the newest few. */
export function rank(facts: { fact: string; at: number }[], query: string, limit: number): string[] {
  const kw = keywords(query);
  const scored = facts.map(f => { const words = new Set(keywords(f.fact)); return { ...f, score: kw.filter(k => words.has(k)).length }; });
  const hits = scored.filter(f => f.score > 0).sort((a, b) => b.score - a.score || b.at - a.at);
  if (hits.length) return hits.slice(0, limit).map(f => f.fact);
  return scored.sort((a, b) => b.at - a.at).slice(0, Math.min(limit, 3)).map(f => f.fact);
}

const ABOUT_THEM = /\b(i am|i'm|my|we are|we're|our|prefer|name is|call me|budget|deadline|need|want|looking for)\b/i;
/** Short facts from one turn: sentences where the person says something about themselves, plus a summary line. */
export function factsFromTurn(t: Turn, day: string): string[] {
  const clip = (s: string, n: number) => { const x = s.replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n - 1) + '…' : x; };
  const said = (t.request.match(/[^.!?\n]+[.!?]?/g) ?? []).map(s => s.trim()).filter(s => s.length > 8 && ABOUT_THEM.test(s)).slice(0, 3).map(s => `They said: "${clip(s, 200)}"`);
  return [...said, `On ${day} they asked: "${clip(t.request, 200)}". The agent answered: "${clip(t.result, 300)}"`];
}

export class PgMemory implements Memory {
  readonly backend = 'postgres' as const;
  async recall(ws: string, group: string, query: string, limit = 8): Promise<string[]> {
    const rows = (await q(`select fact, created_at from memory_facts where workspace_id=$1 and scope_key=$2 order by created_at desc, id desc limit 200`, [ws, group])).rows;
    return rank(rows.map((r: any) => ({ fact: r.fact, at: new Date(r.created_at).getTime() })), query, limit);
  }
  async remember(ws: string, group: string, fact: string, runId: string | null): Promise<number> {
    const f = fact.replace(/\s+/g, ' ').trim().slice(0, 1000); if (!f) return 0;
    await q(`insert into memory_facts (workspace_id, scope_key, fact, source_run_id) values ($1,$2,$3,$4)`, [ws, group, f, runId]);
    return 1;
  }
  async storeTurn(ws: string, group: string, turn: Turn, runId: string | null): Promise<number> {
    let n = 0;
    for (const f of factsFromTurn(turn, new Date().toISOString().slice(0, 10))) n += await this.remember(ws, group, f, runId);
    return n;
  }
}
