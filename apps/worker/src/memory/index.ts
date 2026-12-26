/** Agent memory: Graphiti when it is set up and healthy, else Postgres. */
import { createHash } from 'node:crypto';
import type { AgentMemoryScope } from '@estraflow/core';
import { GraphitiMemory } from './graphiti.js';
import { PgMemory } from './pg.js';
import { graphitiMissing } from './status.js';
import type { Memory } from './types.js';

export type { Memory } from './types.js';
export { memoryStatus } from './status.js';

const pg = new PgMemory(), graphiti = new GraphitiMemory();
export async function memoryBackend(): Promise<Memory> { return (await graphitiMissing()).length ? pg : graphiti; }
export function memoryByName(name: 'graphiti' | 'postgres'): Memory { return name === 'graphiti' ? graphiti : pg; }

/** The scope string for a run, or null when memory is off or there is no contact to scope to. */
export function memoryScope(mode: AgentMemoryScope, p: { sessionId?: unknown; runId: string; memoryKey?: string }): string | null {
  switch (mode) {
    case 'This conversation': { const s = typeof p.sessionId === 'string' && p.sessionId.trim() ? p.sessionId.trim() : p.runId; return `conversation:${s}`; }
    case 'Per contact': { const k = (p.memoryKey ?? '').trim().toLowerCase(); return k ? `contact:${k}` : null; }
    case 'Whole workspace': return 'workspace';
    default: return null;
  }
}
/** Group id for a workspace + scope. Graphiti allows letters, digits, - and _; the scope is hashed so contacts' emails are not in ids. */
export function groupFor(ws: string, scope: string): string {
  return `ef_${ws.replace(/[^A-Za-z0-9_-]/g, '_')}_${createHash('sha256').update(scope).digest('hex').slice(0, 24)}`;
}
