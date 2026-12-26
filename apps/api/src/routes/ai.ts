/**
 * AI connectivity routes. Owned by the AI workstream (docs/ai-connectivity.md).
 *  - MCP server:          POST /mcp (GET/DELETE answer 405: stateless server, no SSE stream or sessions)
 *  - OAuth 2.1 for MCP:   /.well-known/*, /oauth/register, /oauth/authorize, /oauth/token
 *  - Public API:          /v1/* and GET /v1/openapi.json
 *  - "Use with AI" page:  GET /api/mcp/info
 *  - Assistant:           POST /api/assistant/build, POST /api/assistant/fix
 *  - Chat trigger:        /chat/:workflowId/*
 */
import type { FastifyInstance } from 'fastify';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { need, parseBody, HttpError } from '../context.js';
import { audit } from './_shared.js';
import { ensureAiSchema } from '../ai/schema.js';
import oauthRoutes, { wwwAuthenticate, oauthTokenExpired, resourceUrl } from '../ai/oauth.js';
import v1Routes from '../ai/v1.js';
import chatRoutes from '../ai/chat.js';
import { buildMcpServer, toolInfo } from '../ai/mcp.js';
import { BuildBody, FixBody, buildWorkflow, explainFailure } from '../ai/assistant.js';

const isTokenPath = (url: string) => { const p = url.split('?')[0]; return p === '/mcp' || p.startsWith('/mcp/') || p.startsWith('/v1/'); };

export default async function routes(app: FastifyInstance) {
  // Tables are created once the core schema exists (server.ts migrates before listening); handlers also ensure them lazily.
  app.addHook('onReady', async () => { await ensureAiSchema(); });

  // 401s on /mcp and /v1 tell AI apps where to find the OAuth metadata (MCP authorization spec, RFC 9728).
  app.addHook('onSend', async (req, reply, payload) => {
    if (reply.statusCode === 401 && isTokenPath(req.url) && !reply.getHeader('www-authenticate')) reply.header('www-authenticate', wwwAuthenticate(req.headers.authorization ? 'invalid_token' : undefined));
    return payload;
  });
  // OAuth access tokens expire after an hour (the AI app refreshes them); plain API tokens do not expire.
  app.addHook('preHandler', async req => {
    if (!isTokenPath(req.url) || req.ctx?.via !== 'token') return;
    const bearer = req.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
    if (bearer && await oauthTokenExpired(bearer)) throw new HttpError(401, 'The access token has expired. Refresh it or connect again.');
  });

  await app.register(oauthRoutes);
  await app.register(v1Routes);
  await app.register(chatRoutes);

  // ---------- MCP (streamable HTTP, stateless: a fresh server per request) ----------
  app.post('/mcp', async (req, reply) => {
    const ctx = req.ctx;
    if (!ctx || ctx.via !== 'token') throw new HttpError(401, 'Send an EstraFlow API token: Authorization: Bearer ef_…');
    const server = await buildMcpServer(ctx);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    reply.hijack();
    reply.raw.on('close', () => { void transport.close(); void server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req.raw, reply.raw, req.body);
    } catch (e) {
      req.log.error(e, 'MCP request failed');
      if (!reply.raw.headersSent) reply.raw.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null }));
    }
  });
  const notAllowed = async (_req: unknown, reply: any) => reply.code(405).header('allow', 'POST')
    .send({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed: this MCP server is stateless; send requests with POST.' }, id: null });
  app.get('/mcp', notAllowed);
  app.delete('/mcp', notAllowed);

  // ---------- "Use with AI" page ----------
  app.get('/api/mcp/info', async req => {
    const c = need(req);
    if (c.via !== 'session') throw new HttpError(400, 'Use a browser session for this endpoint.');
    return { url: resourceUrl(), oauth: true, tools: await toolInfo(c.workspaceId) };
  });

  // ---------- assistant ----------
  app.post('/api/assistant/build', async req => {
    const c = need(req, 'editor'); const b = parseBody(BuildBody, req.body);
    const r = await buildWorkflow(c.workspaceId, b.prompt, b.workflowId);
    await audit(c, 'assistant.build', b.workflowId ?? null, { nodes: r.doc.nodes.length, simulated: r.notes.some(n => n.startsWith('Simulated')) });
    return r;
  });
  app.post('/api/assistant/fix', async req => {
    const c = need(req); const b = parseBody(FixBody, req.body);
    return explainFailure(c.workspaceId, b.runId);
  });
}
