/** "Any other AI" (OpenAI-compatible Chat Completions): settings, text, extraction, tool calling and the network guard. */
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { q, pool, putSecretSetting, putSetting, newId } from '@estraflow/backend';
import { providerOf, resolveModel, canCall, whyNot, complete, extract, agentTurn } from '../../src/models/index.js';
import { http } from '../../src/models/http.js';
import { chatUrl, compatibleRequest } from '../../src/models/compatible.js';
import { StepError } from '../../src/errors.js';

const LABEL = 'Any other AI (from Settings)';
const realFetch = http.fetch;
let calls: { url: string; headers: any; body: any }[] = [];
function mockFetch(...replies: { status?: number; body: unknown }[]) {
  http.fetch = async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(String(init.body)) });
    const r = replies.length > 1 ? replies.shift()! : replies[0];
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  };
}
const saved = process.env.ALLOW_PRIVATE_NETWORK;
afterEach(() => { http.fetch = realFetch; calls = []; process.env.ALLOW_PRIVATE_NETWORK = '1'; });
const ws = newId('ws'), empty = newId('ws');
before(async () => {
  process.env.ALLOW_PRIVATE_NETWORK = '1';
  await q(`insert into workspaces (id, name) values ($1, 'Compatible test'), ($2, 'Empty')`, [ws, empty]);
  await putSetting(ws, 'compatible_base_url', 'http://127.0.0.1:11434/v1');
  await putSetting(ws, 'compatible_model', 'llama3.3');
  await putSecretSetting(ws, 'compatible', 'local-test-not-real');
});
after(async () => {
  await q(`delete from workspaces where id = any($1)`, [[ws, empty]]); await pool.end();
  if (saved === undefined) delete process.env.ALLOW_PRIVATE_NETWORK; else process.env.ALLOW_PRIVATE_NETWORK = saved;
});
const reply = (message: any, finish_reason = 'stop') => ({ body: { model: 'llama3.3', choices: [{ index: 0, message, finish_reason }], usage: { total_tokens: 3 } } });

test('the label maps to the compatible provider and its settings', async () => {
  assert.equal(providerOf(LABEL), 'compatible');
  assert.deepEqual(await resolveModel(ws, LABEL), { provider: 'compatible', model: 'llama3.3' });
  assert.equal(await canCall(ws, LABEL), true);
  assert.equal(await canCall(empty, LABEL), false);
  assert.match((await whyNot(empty, LABEL))!, /server address and model name/);
  await assert.rejects(complete(empty, LABEL, undefined, 'hi'), (e: any) => e instanceof StepError && /not set up/.test(e.message));
});

test('chat URL keeps a query string (Azure api-version)', () => {
  assert.equal(chatUrl('https://api.mistral.ai/v1/'), 'https://api.mistral.ai/v1/chat/completions');
  assert.equal(chatUrl('https://x.openai.azure.com/openai/v1?api-version=preview'), 'https://x.openai.azure.com/openai/v1/chat/completions?api-version=preview');
  assert.equal(chatUrl('http://localhost:11434/v1/chat/completions'), 'http://localhost:11434/v1/chat/completions');
});

test('complete: system + user messages, bearer key, model from settings', async () => {
  mockFetch(reply({ role: 'assistant', content: 'Namaste!' }));
  const r = await complete(ws, LABEL, 'Be brief', 'Say hi');
  assert.equal(r.text, 'Namaste!');
  assert.equal(calls[0].url, 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(calls[0].headers.authorization, 'Bearer local-test-not-real');
  assert.equal(calls[0].body.model, 'llama3.3');
  assert.deepEqual(calls[0].body.messages, [{ role: 'system', content: 'Be brief' }, { role: 'user', content: 'Say hi' }]);
});

test('extract: json_schema first, then plain JSON when the server does not support it', async () => {
  mockFetch(reply({ role: 'assistant', content: '{"name":"Priya","amount":"4200"}' }));
  assert.deepEqual(await extract(ws, LABEL, 'Priya paid 4200', ['name', 'amount']), { name: 'Priya', amount: 4200 });
  assert.equal(calls[0].body.response_format.type, 'json_schema');
  calls = [];
  mockFetch({ status: 400, body: { error: { message: 'response_format json_schema is not supported' } } }, reply({ role: 'assistant', content: '```json\n{"name":"Rohan","amount":null}\n```' }));
  assert.deepEqual(await extract(ws, LABEL, 'Rohan', ['name', 'amount']), { name: 'Rohan', amount: null });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.response_format, undefined);
  assert.match(calls[1].body.messages[1].content, /Reply with only a JSON object/);
});

test('tool calling: function tools out, tool_calls in, tool results as role "tool"', async () => {
  mockFetch(reply({ role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'find', arguments: '{"table":"Leads"}' } }] }, 'tool_calls'));
  const req = { system: 'rules', maxTokens: 500, tools: [{ name: 'find', description: 'Find rows', schema: { type: 'object', properties: { table: { type: 'string' } }, required: ['table'], additionalProperties: false }, strict: true }],
    messages: [{ role: 'user' as const, text: 'go' }] };
  const r = await agentTurn(ws, LABEL, req);
  assert.equal(r.stop, 'tool_use');
  assert.deepEqual(r.calls, [{ id: 'call_1', name: 'find', input: { table: 'Leads' } }]);
  const b = calls[0].body;
  assert.deepEqual(b.tools[0], { type: 'function', function: { name: 'find', description: 'Find rows', parameters: req.tools[0].schema } });
  assert.equal(b.tool_choice, 'auto');
  const next = compatibleRequest({ ...req, messages: [...req.messages, { role: 'assistant', text: '', calls: r.calls }, { role: 'tool', results: [{ id: 'call_1', name: 'find', content: 'rows' }, { id: 'call_2', name: 'find', content: 'bad', isError: true }] }] });
  assert.deepEqual(next.messages.slice(2), [
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'find', arguments: '{"table":"Leads"}' } }] },
    { role: 'tool', tool_call_id: 'call_1', content: 'rows' }, { role: 'tool', tool_call_id: 'call_2', content: 'ERROR: bad' },
  ]);
  mockFetch(reply({ role: 'assistant', content: 'cut', tool_calls: [{ id: 'x', function: { name: 'find', arguments: '{"tab' } }] }, 'length'));
  const cut = await agentTurn(ws, LABEL, req);
  assert.equal(cut.stop, 'max_tokens'); assert.deepEqual(cut.calls, []);
});

test('private addresses are refused unless ALLOW_PRIVATE_NETWORK=1', async () => {
  delete process.env.ALLOW_PRIVATE_NETWORK;
  mockFetch(reply({ role: 'assistant', content: 'should not be reached' }));
  await assert.rejects(complete(ws, LABEL, undefined, 'hi'), (e: any) => e instanceof StepError && /private or internal/.test(e.message));
  assert.equal(calls.length, 0);
});
