/** What each step type does when it runs. Called from the runStep activity. */
import vm from 'node:vm';
import { STEPS, CONNECTORS, MODEL_IDS, modelLabel, compare, matchSwitch, resolveStr, resolveValue, type FlowNode } from '@estraflow/core';
import { listConnections, getDefaultModel, bumpUsage } from '@estraflow/backend';
import { StepError } from './errors.js';
import { canCall, complete, extract, providerOf } from './models/index.js';
import { runRealConnector } from './connectors/index.js';
import { beforeAiCall } from './hooks.js';
import { safeFetch, decodeBody } from './steps/net.js';
import { tablesInsert, tablesFind, tablesUpdate } from './steps/tables.js';
import { webRead } from './steps/web.js';
import { docBuild } from './steps/doc.js';
import { emailSend } from './steps/email.js';
import { simulatedApp, simulatedClassify, simulatedExtract, simulatedText } from './simulated.js';

export interface StepResult { output: unknown; meta?: Record<string, unknown> }
type Ctx = Record<string, unknown>;

/** Run one step. `cfg` is the node config with {{ }} values already resolved (except `raw` fields).
 *  Throw StepError for problems retrying cannot fix; any other error is retried by Temporal. */
export async function execute(ws: string, node: FlowNode, cfg: Record<string, string>, ctx: Ctx, mode: 'test' | 'live', runId: string | null = null): Promise<StepResult> {
  const T = STEPS[node.type];
  if (!T) throw new StepError(`Unknown step type “${node.type}”.`);
  if (T.cat === 'ai') return aiStep(ws, node, cfg, ctx);
  if (T.conn) return appStep(ws, node, cfg, mode);
  switch (node.type) {
    case 'http': return httpStep(cfg);
    case 'branch': {
      const left = resolveValue(node.config.left, ctx), right = resolveStr(node.config.right, ctx);
      return { output: { result: compare(left, cfg.op, right), value: left, condition: cfg.op, compareWith: right } };
    }
    case 'filter': {
      const list = resolveValue(node.config.list, ctx);
      if (!Array.isArray(list)) throw new StepError('“List” is not a list. Point it at an array, like {{sheet.rows}}.');
      const items = list.filter((x: any) => compare(cfg.field ? x?.[cfg.field] : x, cfg.op, cfg.value));
      return { output: { items, count: items.length } };
    }
    case 'transform': {
      try { return { output: JSON.parse(cfg.json) }; } catch { return { output: { value: cfg.json } }; }
    }
    case 'code': return codeStep(node.config.code, ctx);
    case 'switch': {
      const value = resolveValue(node.config.value, ctx), path = matchSwitch(value, cfg.cases);
      return { output: { value, path, matched: path !== 'other' } };
    }
    case 'tables.insert': return tablesInsert(ws, cfg);
    case 'tables.find': return tablesFind(ws, cfg);
    case 'tables.update': return tablesUpdate(ws, cfg);
    case 'web.read': return webRead(cfg);
    case 'doc.build': return docBuild(ws, runId, cfg);
    case 'email.send': return emailSend(cfg);
  }
  throw new StepError(`“${T.label}” cannot run yet.`);
}

const HTTP_MAX_BYTES = 5 * 1024 * 1024;
async function httpStep(c: Record<string, string>): Promise<StepResult> {
  const method = (c.method || 'GET').toUpperCase(), hasBody = method !== 'GET' && method !== 'HEAD' && !!c.body;
  const res = await safeFetch((c.url ?? '').trim(), {
    method, timeoutMs: 15_000, maxBytes: HTTP_MAX_BYTES, maxRedirects: 3,
    headers: hasBody ? { 'content-type': 'application/json', accept: 'application/json, */*' } : { accept: 'application/json, */*' },
    body: hasBody ? c.body : undefined,
  }); // network errors and time-outs are plain errors, so they are retried
  const text = decodeBody(res.body, String(res.headers['content-type'] || ''));
  let body: unknown; try { body = JSON.parse(text); } catch { body = text.slice(0, 5000); }
  if (res.status >= 500) throw new Error(`The server answered ${res.status}.`); // retried
  return { output: { status: res.status, ok: res.status >= 200 && res.status < 300, body, ...(res.truncated ? { truncated: true } : {}) } };
}

function codeStep(code: string, ctx: Ctx): StepResult {
  // node:vm gives a separate global scope and a time limit. It is NOT a security boundary;
  // the hosted product runs code in an isolated sandbox (docs/architecture.md, section 7).
  try {
    const output = vm.runInNewContext(`(function (ctx) {\n${code}\n})(ctx)`, { ctx: structuredClone(ctx) }, { timeout: 1000 });
    return { output: output === undefined ? null : JSON.parse(JSON.stringify(output)) };
  } catch (e: any) { throw new StepError(`Code error: ${e?.message || e}`); }
}

/** The account checks an app step needs before it can run (also used by "Try it", which sends nothing). */
export async function checkAppAccount(ws: string, node: FlowNode, cfg: Record<string, string>) {
  const T = STEPS[node.type], C = CONNECTORS[T.conn!];
  const conn = (await listConnections(ws)).find(c => c.id === cfg.connection);
  if (!conn) throw new StepError(`No ${C.name} account is chosen for this step.`);
  if (conn.status !== 'active') throw new StepError(`${C.name} access for ${conn.account} was revoked. Reconnect it in Your apps.`);
  if (T.scope && !conn.scopes.includes(T.scope)) throw new StepError(`${C.name} needs one more permission for this step: ${(C.scopes[T.scope] ?? T.scope).replace(/\.$/, '').toLowerCase()}. Reconnect ${C.name} to allow it.`);
  return conn;
}

async function appStep(ws: string, node: FlowNode, cfg: Record<string, string>, mode: 'test' | 'live'): Promise<StepResult> {
  const T = STEPS[node.type], C = CONNECTORS[T.conn!];
  const conn = await checkAppAccount(ws, node, cfg);
  const real = await runRealConnector(ws, node, cfg, conn);
  if (real) return real;
  const output = simulatedApp(node.type, cfg);
  return { output, meta: { auth: { connector: C.name, account: conn.account, permission: T.scope, token: 'demo account' }, mode } };
}

async function aiStep(ws: string, node: FlowNode, c: Record<string, string>, ctx: Ctx): Promise<StepResult> {
  const label = modelLabel(c.model, await getDefaultModel(ws));
  const modelId = MODEL_IDS[label] ?? (providerOf(label) ? label : undefined);
  const live = !!modelId && await canCall(ws, modelId);
  if (live) {
    try { await beforeAiCall(ws); } catch (e: any) { throw new StepError(String(e?.message || e)); } // e.g. the plan's AI limit is used up
    await bumpUsage(ws, 'ai_calls');
  }
  const meta = { ai: { model: label, live, ...(live ? {} : { reason: modelId ? 'No key for this model: add it in Settings.' : 'Unknown model.' }) } };

  switch (node.type) {
    case 'ai.prompt': {
      if (!live) return { output: { text: simulatedText(c.prompt, ctx as any), model: 'simulated' }, meta };
      const r = await complete(ws, modelId!, c.system || undefined, c.prompt);
      return { output: { text: r.text, model: r.model, usage: r.usage }, meta };
    }
    case 'ai.extract': {
      const keys = c.fields.split(',').map(s => s.trim()).filter(Boolean);
      if (!keys.length) throw new StepError('List at least one field to extract.');
      return { output: live ? await extract(ws, modelId!, c.text, keys) : simulatedExtract(c.text, keys), meta };
    }
    case 'ai.classify': {
      const cats = c.categories.split(',').map(s => s.trim()).filter(Boolean);
      if (cats.length < 2) throw new StepError('Give at least two categories.');
      if (!live) return { output: simulatedClassify(c.text, cats), meta };
      const r = await complete(ws, modelId!, undefined,
        `Classify the text into exactly one of these categories: ${cats.join(', ')}.\n${c.guide ? `How to decide: ${c.guide}\n` : ''}Reply with only the category name, then " - ", then one short reason.\n\nText:\n${c.text}`, 2000);
      const low = r.text.toLowerCase();
      const pick = cats.find(x => low.startsWith(x.toLowerCase())) || cats.find(x => low.includes(x.toLowerCase())) || cats[0];
      return { output: { category: pick, reason: r.text.split(/\s[-–—]\s/).slice(1).join(' - ').trim() || r.text }, meta };
    }
    // The agent loop runs in the workflow (workflows.ts + agent/loop.ts) so each model and tool call is its own durable step.
    case 'ai.agent': throw new StepError('The AI agent step runs inside the workflow engine, not as a single step.');
  }
  throw new StepError(`Unknown AI step “${node.type}”.`);
}
