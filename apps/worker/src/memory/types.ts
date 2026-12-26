import type { MemoryBackend } from '@estraflow/core';

export interface Turn { request: string; result: string }
/** Agent memory. `group` is one tenant + scope (see groupFor): facts never cross groups. */
export interface Memory {
  readonly backend: MemoryBackend;
  recall(ws: string, group: string, query: string, limit?: number): Promise<string[]>;
  remember(ws: string, group: string, fact: string, runId: string | null): Promise<number>;
  /** After a run: keep what happened (Graphiti: an episode; Postgres: short facts). Returns how many items were stored. */
  storeTurn(ws: string, group: string, turn: Turn, runId: string | null): Promise<number>;
}
