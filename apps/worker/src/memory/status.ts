/**
 * Which memory backend agents use, and what Graphiti still needs. No database or worker imports,
 * so the API can import this file too (GET /api/agent/memory/status).
 *
 * Graphiti is used when GRAPHITI_URL is set, its /healthcheck answers, and GRAPHITI_OPENAI_API_KEY is set
 * (the key docker-compose gives the Graphiti container as OPENAI_API_KEY: Graphiti's server uses OpenAI for
 * fact extraction and embeddings). Otherwise agents use Postgres memory (memory_facts).
 */
import type { AgentMemoryStatus } from '@estraflow/core';

export const graphitiUrl = () => (process.env.GRAPHITI_URL ?? '').trim().replace(/\/+$/, '');
/** Swappable in tests. */
export const memoryHttp = { fetch: (url: string, init?: RequestInit) => fetch(url, init), cacheMs: 30_000 };

let cache: { url: string; at: number; ok: boolean } | null = null;
export function resetMemoryStatusCache() { cache = null; }

export async function graphitiHealthy(): Promise<boolean> {
  const url = graphitiUrl(); if (!url) return false;
  if (cache && cache.url === url && Date.now() - cache.at < memoryHttp.cacheMs) return cache.ok;
  let ok = false;
  try { const r = await memoryHttp.fetch(`${url}/healthcheck`, { signal: AbortSignal.timeout(2000) }); ok = r.ok; } catch { ok = false; }
  cache = { url, at: Date.now(), ok };
  return ok;
}

/** Missing pieces for Graphiti, in plain words (empty when Graphiti can be used). */
export async function graphitiMissing(): Promise<string[]> {
  const missing: string[] = [];
  if (!graphitiUrl()) missing.push('GRAPHITI_URL (address of the Graphiti service, e.g. http://localhost:18000)');
  else if (!(await graphitiHealthy())) missing.push(`Graphiti service running at ${graphitiUrl()} (docker compose up -d neo4j graphiti)`);
  if (!(process.env.GRAPHITI_OPENAI_API_KEY ?? '').trim()) missing.push('GRAPHITI_OPENAI_API_KEY (OpenAI key Graphiti uses to extract facts and make embeddings)');
  return missing;
}

/** For the UI. `healthy` is about the backend in use; `missing` lists what Graphiti still needs. */
export async function memoryStatus(pgOk: () => Promise<boolean> = async () => true): Promise<AgentMemoryStatus> {
  const missing = await graphitiMissing();
  if (!missing.length) return { backend: 'graphiti', healthy: true };
  return { backend: 'postgres', healthy: await pgOk(), missing };
}
