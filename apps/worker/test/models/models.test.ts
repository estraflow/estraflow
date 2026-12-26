import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { q, pool, putSecretSetting, putSetting, newId } from '@estraflow/backend';
import { providerOf, resolveModel, canCall, complete, extract, DEFAULT_OPENAI_MODEL, DEFAULT_GEMINI_MODEL } from '../../src/models/index.js';
import { http } from '../../src/models/http.js';
import { StepError } from '../../src/errors.js';

const realFetch = http.fetch;
let calls: { url: string; init: any; body: any }[] = [];
function mockFetch(status: number, body: unknown) {
  http.fetch = async (url: string, init: RequestInit) => {
    calls.push({ url, init, body: JSON.parse(String(init.body)) });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
}
afterEach(() => { http.fetch = realFetch; calls = []; });

const ws = newId('ws');
before(async () => {
  delete process.env.OPENAI_MODEL; delete process.env.GEMINI_MODEL;
  await q(`insert into workspaces (id, name) values ($1, 'Model layer test')`, [ws]);
  await putSecretSetting(ws, 'openai', 'sk-test-not-real');
  await putSecretSetting(ws, 'gemini', 'gm-test-not-real');
});
after(async () => { await q(`delete from workspaces where id=$1`, [ws]); await pool.end(); });

test('providerOf maps ids and the core step labels', () => {
  assert.equal(providerOf('claude-opus-5-5'), 'anthropic');
  assert.equal(providerOf('OpenAI GPT (own key)'), 'openai');
  assert.equal(providerOf('Google Gemini (own key)'), 'gemini');
  assert.equal(providerOf('gpt-5.2'), 'openai');
  assert.equal(providerOf('o3-mini'), 'openai');
  assert.equal(providerOf('o4'), 'openai');
  assert.equal(providerOf('gemini-2.5-pro'), 'gemini');
  assert.equal(providerOf('ollama-llama'), null);
  assert.equal(providerOf('openai'), null);
});

test('labels resolve to the workspace model setting, else the defaults', async () => {
  assert.deepEqual(await resolveModel(ws, 'OpenAI GPT (own key)'), { provider: 'openai', model: DEFAULT_OPENAI_MODEL });
  assert.deepEqual(await resolveModel(ws, 'Google Gemini (own key)'), { provider: 'gemini', model: DEFAULT_GEMINI_MODEL });
  await putSetting(ws, 'openai_model', 'gpt-4.1-mini');
  await putSetting(ws, 'gemini_model', 'gemini-2.5-pro');
  assert.equal((await resolveModel(ws, 'OpenAI GPT (own key)'))!.model, 'gpt-4.1-mini');
  assert.equal((await resolveModel(ws, 'Google Gemini (own key)'))!.model, 'gemini-2.5-pro');
  assert.equal((await resolveModel(ws, 'gpt-5'))!.model, 'gpt-5', 'explicit ids are kept');
});

test('canCall needs the provider key', async () => {
  assert.equal(await canCall(ws, 'OpenAI GPT (own key)'), true);
  assert.equal(await canCall(ws, 'gemini-2.5-pro'), true);
  assert.equal(await canCall(ws, 'mistral-large'), false);
  const other = newId('ws'); await q(`insert into workspaces (id, name) values ($1, 'No keys')`, [other]);
  try {
    assert.equal(await canCall(other, 'OpenAI GPT (own key)'), false);
    await assert.rejects(complete(other, 'OpenAI GPT (own key)', undefined, 'hi'), (e: any) => e instanceof StepError && /No OpenAI key/.test(e.message));
  } finally { await q(`delete from workspaces where id=$1`, [other]); }
});

test('OpenAI complete: Responses API request and output text', async () => {
  mockFetch(200, { model: 'gpt-4.1-mini-2025', status: 'completed', output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: 'Hello ' }, { type: 'output_text', text: 'there' }] }], usage: { input_tokens: 5 } });
  const r = await complete(ws, 'OpenAI GPT (own key)', 'Be brief', 'Say hi', 500);
  assert.equal(r.text, 'Hello there');
  assert.equal(r.model, 'gpt-4.1-mini-2025');
  assert.equal(calls[0].url, 'https://api.openai.com/v1/responses');
  assert.equal(calls[0].init.headers.authorization, 'Bearer sk-test-not-real');
  assert.deepEqual({ model: calls[0].body.model, instructions: calls[0].body.instructions, input: calls[0].body.input, max: calls[0].body.max_output_tokens }, { model: 'gpt-4.1-mini', instructions: 'Be brief', input: 'Say hi', max: 500 });
});

test('OpenAI extract: strict JSON schema, numbers converted, refusals are step errors', async () => {
  mockFetch(200, { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '{"vendor":"Northwind","amount":"68500","due":null}' }] }] });
  const r = await extract(ws, 'OpenAI GPT (own key)', 'Invoice text', ['vendor', 'amount', 'due']);
  assert.deepEqual(r, { vendor: 'Northwind', amount: 68500, due: null });
  const fmt = calls[0].body.text.format;
  assert.equal(fmt.type, 'json_schema'); assert.equal(fmt.strict, true);
  assert.deepEqual(fmt.schema.required, ['vendor', 'amount', 'due']);
  assert.equal(fmt.schema.additionalProperties, false);
  mockFetch(200, { status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'No.' }] }] });
  await assert.rejects(complete(ws, 'gpt-5', undefined, 'x'), (e: any) => e instanceof StepError && /declined/.test(e.message));
});

test('OpenAI errors: bad key and unknown model are step errors; rate limits and 5xx are retryable', async () => {
  mockFetch(401, { error: { message: 'Incorrect API key provided' } });
  await assert.rejects(complete(ws, 'gpt-5', undefined, 'x'), (e: any) => e instanceof StepError && /rejected the API key/.test(e.message));
  mockFetch(404, { error: { message: 'The model gpt-x does not exist' } });
  await assert.rejects(complete(ws, 'gpt-x', undefined, 'x'), (e: any) => e instanceof StepError && /could not find that model/.test(e.message));
  mockFetch(429, { error: { message: 'Rate limit' } });
  await assert.rejects(complete(ws, 'gpt-5', undefined, 'x'), (e: any) => !(e instanceof StepError) && /rate limit/i.test(e.message));
  mockFetch(503, 'upstream down');
  await assert.rejects(complete(ws, 'gpt-5', undefined, 'x'), (e: any) => !(e instanceof StepError));
  mockFetch(400, { error: { message: 'Bad param' } });
  await assert.rejects(complete(ws, 'gpt-5', undefined, 'x'), (e: any) => e instanceof StepError && /Bad param/.test(e.message));
});

test('Gemini complete: generateContent with the key header; thoughts are skipped', async () => {
  mockFetch(200, { modelVersion: 'gemini-2.5-pro-001', candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'thinking…', thought: true }, { text: 'Namaste' }] } }], usageMetadata: { totalTokenCount: 9 } });
  const r = await complete(ws, 'Google Gemini (own key)', 'Be kind', 'Greet me', 300);
  assert.equal(r.text, 'Namaste');
  assert.equal(r.model, 'gemini-2.5-pro-001');
  assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent');
  assert.equal(calls[0].init.headers['x-goog-api-key'], 'gm-test-not-real');
  assert.equal(calls[0].body.systemInstruction.parts[0].text, 'Be kind');
  assert.equal(calls[0].body.generationConfig.maxOutputTokens, 300);
});

test('Gemini extract and errors', async () => {
  mockFetch(200, { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"name":"Priya","amount":"12.5"}' }] } }] });
  assert.deepEqual(await extract(ws, 'gemini-2.5-flash', 'text', ['name', 'amount', 'date']), { name: 'Priya', amount: 12.5, date: null });
  assert.equal(calls[0].body.generationConfig.responseMimeType, 'application/json');
  assert.deepEqual(calls[0].body.generationConfig.responseSchema.required, ['name', 'amount', 'date']);
  mockFetch(400, { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } });
  await assert.rejects(complete(ws, 'gemini-2.5-flash', undefined, 'x'), (e: any) => e instanceof StepError && /Google Gemini rejected the API key/.test(e.message));
  mockFetch(200, { promptFeedback: { blockReason: 'SAFETY' } });
  await assert.rejects(complete(ws, 'gemini-2.5-flash', undefined, 'x'), (e: any) => e instanceof StepError && /blocked/.test(e.message));
  mockFetch(200, { candidates: [{ finishReason: 'SAFETY', content: { parts: [] } }] });
  await assert.rejects(complete(ws, 'gemini-2.5-flash', undefined, 'x'), (e: any) => e instanceof StepError && /declined/.test(e.message));
  mockFetch(200, { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'not json' }] } }] });
  await assert.rejects(extract(ws, 'gemini-2.5-flash', 't', ['a']), (e: any) => e instanceof StepError && /expected format/.test(e.message));
});

test('network failures are retryable errors', async () => {
  http.fetch = async () => { throw new TypeError('fetch failed'); };
  await assert.rejects(complete(ws, 'gpt-5', undefined, 'x'), (e: any) => !(e instanceof StepError) && /not reachable/.test(e.message));
});
