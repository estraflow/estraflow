/**
 * Outside MCP servers for agents: the official MCP client over streamable HTTP.
 * Every request is checked against the private-network guard (no localhost, 10.x, metadata… unless
 * ALLOW_PRIVATE_NETWORK=1) and redirects are refused, so a server URL cannot point the worker at internal hosts.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StepError } from '../errors.js';
import { assertPublicUrl } from '../steps/net.js';

export interface McpServer { name: string; url: string; headers?: Record<string, string> }
export interface McpToolInfo { name: string; description: string; inputSchema: Record<string, any>; readOnly: boolean }
export const MCP_TIMEOUT_MS = 60_000;

const guardedFetch = async (url: string | URL, init?: RequestInit): Promise<Response> => {
  await assertPublicUrl(String(url));
  return fetch(url, { ...init, redirect: 'error' });
};

export async function withMcp<T>(server: McpServer, fn: (c: Client) => Promise<T>): Promise<T> {
  await assertPublicUrl(server.url);
  const client = new Client({ name: 'estraflow-agent', version: '0.1.0' });
  const transport = new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers ?? {} }, fetch: guardedFetch as any });
  try {
    await client.connect(transport, { timeout: 15_000 });
  } catch (e: any) {
    if (e instanceof StepError) throw e;
    throw new Error(`Could not connect to the MCP server “${server.name}”: ${e?.message || e}`); // retried
  }
  try { return await fn(client); } finally { await client.close().catch(() => undefined); }
}

export async function listMcpTools(server: McpServer): Promise<McpToolInfo[]> {
  return withMcp(server, async c => {
    const out: McpToolInfo[] = [];
    let cursor: string | undefined;
    do {
      const r = await c.listTools(cursor ? { cursor } : {}, { timeout: 15_000 });
      for (const t of r.tools) out.push({ name: t.name, description: t.description ?? '', inputSchema: (t.inputSchema as any) ?? { type: 'object', properties: {} }, readOnly: t.annotations?.readOnlyHint === true });
      cursor = r.nextCursor;
    } while (cursor && out.length < 500);
    return out;
  });
}

/** Call one tool. A tool-level error (isError) is returned as an error result, not thrown. */
export async function callMcpTool(server: McpServer, tool: string, args: Record<string, unknown>): Promise<{ output: unknown; isError: boolean }> {
  return withMcp(server, async c => {
    const r: any = await c.callTool({ name: tool, arguments: args }, undefined, { timeout: MCP_TIMEOUT_MS });
    const texts = (Array.isArray(r.content) ? r.content : []).map((b: any) => b.type === 'text' ? b.text : b.type === 'resource' ? (b.resource?.text ?? `[resource ${b.resource?.uri}]`) : `[${b.type}]`);
    const output = r.structuredContent ?? (texts.length === 1 ? texts[0] : texts);
    return { output, isError: !!r.isError };
  });
}
