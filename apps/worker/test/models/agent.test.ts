/** Tool calling for the agent step: request and response mapping per provider, with mocked HTTP. */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import { anthropicTurn, anthropicRequest, openaiTurn, geminiTurn, geminiSchema, type AgentMsg, type AgentTurnRequest } from '../../src/models/agent.js';
import { http } from '../../src/models/http.js';
import { StepError } from '../../src/errors.js';

const schema = { type: 'object', properties: { table: { type: 'string', description: 'Table' }, value: { type: ['string', 'null'], description: 'Value' }, op: { type: ['string', 'null'], enum: ['a', 'b', null] } }, required: ['table', 'value', 'op'], additionalProperties: false };
const messages: AgentMsg[] = [
  { role: 'user', text: 'Find the lead' },
  { role: 'assistant', text: 'Looking', calls: [{ id: 'c1', name: 'find', input: { table: 'Leads' } }, { id: 'c2', name: 'web', input: {} }], raw: undefined },
  { role: 'tool', results: [{ id: 'c1', name: 'find', content: '<tool_output>rows</tool_output>' }, { id: 'c2', name: 'web', content: 'failed', isError: true }] },
];
const req: AgentTurnRequest = { system: 'rules', messages, tools: [{ name: 'find', description: 'Find rows', schema, strict: true }], maxTokens: 1000 };

// ---------- Claude (official SDK with a mocked fetch) ----------
function claudeWith(body: unknown, sent: any[]) {
  return new Anthropic({ apiKey: 'sk-ant-test-not-real', maxRetries: 0, fetch: (async (url: any, init: any) => {
    sent.push({ url: String(url), body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as any });
}
const claudeMsg = (content: any[], stop_reason: string, extra: any = {}) => ({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 }, ...extra });

test('Claude: strict tools, tool_choice auto, all tool results of a turn in one user message', async () => {
  const sent: any[] = [];
  const thinking = { type: 'thinking', thinking: '', signature: 'sig' };
  const res = await anthropicTurn(claudeWith(claudeMsg([thinking, { type: 'text', text: 'Checking' }, { type: 'tool_use', id: 'tu_1', name: 'find', input: { table: 'Leads', value: null, op: null } }, { type: 'tool_use', id: 'tu_2', name: 'find', input: { table: 'Deals', value: null, op: null } }], 'tool_use'), sent), 'claude-opus-5-5', req);
  const b = sent[0].body;
  assert.match(sent[0].url, /\/v1\/messages/);
  assert.equal(b.model, 'claude-opus-5-5');
  assert.deepEqual(b.tool_choice, { type: 'auto' });
  assert.equal(b.tools[0].strict, true);
  assert.deepEqual(b.tools[0].input_schema, schema);
  assert.equal(b.system, 'rules');
  assert.equal(b.fallbacks, 'default');
  assert.equal(b.messages.length, 3);
  assert.deepEqual(b.messages[2].content.map((c: any) => [c.type, c.tool_use_id, c.is_error ?? false]), [['tool_result', 'c1', false], ['tool_result', 'c2', true]]);
  assert.equal(res.stop, 'tool_use');
  assert.deepEqual(res.calls.map(c => c.id), ['tu_1', 'tu_2']);
  assert.equal(res.text, 'Checking');
  // The assistant content (thinking included) is replayed unchanged next turn.
  const next = anthropicRequest('claude-opus-5-5', { ...req, messages: [{ role: 'user', text: 'x' }, { role: 'assistant', text: res.text, calls: res.calls, raw: res.raw }] });
  assert.deepEqual(next.messages[1].content[0], thinking);
});

test('Claude: refusal, max_tokens and end_turn', async () => {
  let r = await anthropicTurn(claudeWith(claudeMsg([], 'refusal', { stop_details: { type: 'refusal', category: null, explanation: 'Not allowed.' } }), []), 'claude-opus-5-5', req);
  assert.equal(r.stop, 'refusal'); assert.match(r.text, /declined.*Not allowed/);
  r = await anthropicTurn(claudeWith(claudeMsg([{ type: 'tool_use', id: 't', name: 'find', input: {} }], 'max_tokens'), []), 'claude-opus-5-5', req);
  assert.equal(r.stop, 'max_tokens'); assert.deepEqual(r.calls, [], 'a cut-off tool call is never run');
  const sent: any[] = [];
  r = await anthropicTurn(claudeWith(claudeMsg([{ type: 'text', text: 'Done.' }], 'end_turn'), sent), 'claude-haiku-5-5', req);
  assert.equal(r.stop, 'end'); assert.equal(r.text, 'Done.');
  assert.equal(sent[0].body.fallbacks, undefined, 'Haiku uses the plain endpoint');
});

test('Claude: a bad key is a clear step error', async () => {
  const c = new Anthropic({ apiKey: 'bad', maxRetries: 0, fetch: (async () => new Response(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }), { status: 401, headers: { 'content-type': 'application/json' } })) as any });
  await assert.rejects(anthropicTurn(c, 'claude-opus-5-5', req), (e: any) => e instanceof StepError && /rejected the API key/.test(e.message));
});

// ---------- OpenAI and Gemini (REST through http.fetch) ----------
const realFetch = http.fetch;
let calls: { url: string; body: any }[] = [];
function mockFetch(body: unknown, status = 200) {
  http.fetch = async (url: string, init: RequestInit) => { calls.push({ url, body: JSON.parse(String(init.body)) }); return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }); };
}
afterEach(() => { http.fetch = realFetch; calls = []; });

test('OpenAI Responses: function tools, call outputs, parsed function calls', async () => {
  const reasoning = { type: 'reasoning', id: 'rs_1', encrypted_content: 'enc', summary: [] };
  mockFetch({ model: 'gpt-5.2', status: 'completed', output: [reasoning, { type: 'function_call', call_id: 'call_9', name: 'find', arguments: '{"table":"Leads","value":null,"op":"a"}' }] });
  const r = await openaiTurn('sk-test-not-real', 'gpt-5.2', req);
  const b = calls[0].body;
  assert.match(calls[0].url, /\/responses$/);
  assert.equal(b.instructions, 'rules');
  assert.equal(b.tool_choice, 'auto');
  assert.deepEqual(b.tools[0], { type: 'function', name: 'find', description: 'Find rows', parameters: schema, strict: true });
  assert.equal(b.store, false);
  assert.deepEqual(b.include, ['reasoning.encrypted_content']);
  assert.deepEqual(b.input.filter((i: any) => i.type === 'function_call').map((i: any) => i.call_id), ['c1', 'c2']);
  assert.deepEqual(b.input.filter((i: any) => i.type === 'function_call_output').map((i: any) => [i.call_id, i.output]), [['c1', '<tool_output>rows</tool_output>'], ['c2', 'ERROR: failed']]);
  assert.equal(r.stop, 'tool_use');
  assert.deepEqual(r.calls, [{ id: 'call_9', name: 'find', input: { table: 'Leads', value: null, op: 'a' } }]);
  assert.deepEqual((r.raw as any[])[0], reasoning, 'reasoning items are kept for the next turn');
});

test('OpenAI: refusal and incomplete', async () => {
  mockFetch({ status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'No.' }] }] });
  assert.equal((await openaiTurn('k', 'gpt-5.2', req)).stop, 'refusal');
  mockFetch({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] });
  assert.equal((await openaiTurn('k', 'gpt-5.2', req)).stop, 'max_tokens');
  mockFetch({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'All done.' }] }] });
  const r = await openaiTurn('k', 'gpt-5.2', req);
  assert.equal(r.stop, 'end'); assert.equal(r.text, 'All done.');
});

test('Gemini: function declarations, function responses, parsed calls', async () => {
  const part = { functionCall: { name: 'find', args: { table: 'Leads' } }, thoughtSignature: 'sig' };
  mockFetch({ modelVersion: 'gemini-flash-latest', candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [part] } }] });
  const r = await geminiTurn('gm-test-not-real', 'gemini-flash-latest', req);
  const b = calls[0].body;
  assert.match(calls[0].url, /models\/gemini-flash-latest:generateContent$/);
  assert.deepEqual(b.toolConfig, { functionCallingConfig: { mode: 'AUTO' } });
  const fd = b.tools[0].functionDeclarations[0];
  assert.equal(fd.parameters.type, 'OBJECT');
  assert.deepEqual(fd.parameters.properties.value, { nullable: true, type: 'STRING', description: 'Value' });
  assert.deepEqual(fd.parameters.properties.op.enum, ['a', 'b']);
  assert.equal(fd.parameters.additionalProperties, undefined);
  assert.equal(b.contents[1].role, 'model');
  assert.deepEqual(b.contents[2].parts.map((p: any) => Object.keys(p.functionResponse.response)[0]), ['result', 'error']);
  assert.equal(r.stop, 'tool_use');
  assert.deepEqual(r.calls[0].input, { table: 'Leads' });
  assert.deepEqual((r.raw as any[])[0], part, 'parts (with thought signatures) are replayed');
  mockFetch({ candidates: [{ finishReason: 'SAFETY', content: { parts: [] } }] });
  assert.equal((await geminiTurn('k', 'gemini-flash-latest', req)).stop, 'refusal');
});

test('geminiSchema converts nested JSON Schema', () => {
  assert.deepEqual(geminiSchema({ type: 'object', properties: { tags: { type: 'array', items: { type: 'string' } } }, required: ['tags', 'nope'] }),
    { type: 'OBJECT', properties: { tags: { type: 'ARRAY', items: { type: 'STRING' } } }, required: ['tags'] });
});
