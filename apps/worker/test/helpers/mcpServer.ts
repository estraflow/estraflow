/** A small MCP server (streamable HTTP, stateless) for tests: "lookup_order" (read-only) and "refund_order" (writes). */
import http from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

export async function startMcpServer(port = 0, opts: { requireHeader?: string } = {}): Promise<{ url: string; close: () => Promise<void>; calls: { tool: string; args: any }[] }> {
  const calls: { tool: string; args: any }[] = [];
  const build = () => {
    const s = new McpServer({ name: 'test-orders', version: '1.0.0' });
    s.registerTool('lookup_order', { description: 'Look up an order by its number.', inputSchema: { orderId: z.string() }, annotations: { readOnlyHint: true } },
      async ({ orderId }) => { calls.push({ tool: 'lookup_order', args: { orderId } }); return { content: [{ type: 'text', text: JSON.stringify({ orderId, status: 'shipped', total: 4200 }) }] }; });
    s.registerTool('refund_order', { description: 'Refund an order.', inputSchema: { orderId: z.string(), reason: z.string().optional() } },
      async (args) => { calls.push({ tool: 'refund_order', args }); return { content: [{ type: 'text', text: `Refunded ${args.orderId}` }] }; });
    s.registerTool('broken', { description: 'Always fails.' }, async () => ({ isError: true, content: [{ type: 'text', text: 'Order system is down' }] }));
    return s;
  };
  const srv = http.createServer(async (req, res) => {
    if (opts.requireHeader && req.headers['x-api-key'] !== opts.requireHeader) { res.writeHead(401).end('no key'); return; }
    let raw = ''; for await (const c of req) raw += c;
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const server = build();
    res.on('close', () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, raw ? JSON.parse(raw) : undefined);
  });
  await new Promise<void>(r => srv.listen(port, '127.0.0.1', r));
  const p = (srv.address() as any).port;
  return { url: `http://127.0.0.1:${p}/mcp`, calls, close: () => new Promise(r => srv.close(() => r())) };
}
