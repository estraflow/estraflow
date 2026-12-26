/** MCP client (agent/mcp.ts) against an in-process MCP server. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { listMcpTools, callMcpTool } from '../src/agent/mcp.js';
import { StepError } from '../src/errors.js';
import { startMcpServer } from './helpers/mcpServer.js';

let srv: Awaited<ReturnType<typeof startMcpServer>>;
const saved = process.env.ALLOW_PRIVATE_NETWORK;
before(async () => { srv = await startMcpServer(0, { requireHeader: 'test-key' }); process.env.ALLOW_PRIVATE_NETWORK = '1'; });
after(async () => { await srv.close(); if (saved === undefined) delete process.env.ALLOW_PRIVATE_NETWORK; else process.env.ALLOW_PRIVATE_NETWORK = saved; });

const server = () => ({ name: 'orders', url: srv.url, headers: { 'x-api-key': 'test-key' } });

test('lists tools with schemas and read-only hints', async () => {
  const tools = await listMcpTools(server());
  assert.deepEqual(tools.map(t => [t.name, t.readOnly]), [['lookup_order', true], ['refund_order', false], ['broken', false]]);
  assert.equal(tools[0].inputSchema.type, 'object');
  assert.ok(tools[0].inputSchema.properties.orderId);
});

test('calls a tool and returns its text; tool errors are reported, not thrown', async () => {
  const r = await callMcpTool(server(), 'lookup_order', { orderId: 'ORD-1001' });
  assert.equal(r.isError, false);
  assert.match(String(r.output), /shipped/);
  assert.deepEqual(srv.calls.at(-1), { tool: 'lookup_order', args: { orderId: 'ORD-1001' } });
  const bad = await callMcpTool(server(), 'broken', {});
  assert.equal(bad.isError, true);
  assert.match(String(bad.output), /down/);
});

test('headers are sent (a missing key fails to connect)', async () => {
  await assert.rejects(listMcpTools({ name: 'orders', url: srv.url }), /Could not connect/);
});

test('private addresses are refused unless ALLOW_PRIVATE_NETWORK=1', async () => {
  delete process.env.ALLOW_PRIVATE_NETWORK;
  try { await assert.rejects(listMcpTools(server()), (e: any) => e instanceof StepError && /private or internal/.test(e.message)); }
  finally { process.env.ALLOW_PRIVATE_NETWORK = '1'; }
});
