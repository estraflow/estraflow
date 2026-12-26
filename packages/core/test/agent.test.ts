/** The AI agent contract: tool ids, schemas, the tool catalogue and guardrail helpers. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  agentToolCatalogue, parseToolIds, parseMcpServers, parseToolConfig, stepToolSchema, workflowToolSchema, agentLimits, agentApproval, agentMemoryScope,
  needsApproval, toolWrites, stepWrites, isAgentStepTool, modelToolName, explainStep, STEPS, defaults, type WorkflowDoc,
} from '../src/index.js';

const apiDoc: WorkflowDoc = { nodes: [{ id: 't', type: 'trigger.api', key: 'input', x: 0, y: 0, config: { inputs: 'email, company' } }], edges: [] };
const formDoc: WorkflowDoc = { nodes: [{ id: 't', type: 'trigger.form', key: 'lead', x: 0, y: 0, config: {} }], edges: [] };

test('tool ids: JSON list, old comma list, dedupe', () => {
  assert.deepEqual(parseToolIds('["step:slack.post", "memory:recall", "step:slack.post"]'), ['step:slack.post', 'memory:recall']);
  assert.deepEqual(parseToolIds('estrahq.context, hubspot.upsert'), ['step:estrahq.context', 'step:hubspot.upsert']);
  assert.deepEqual(parseToolIds('workflow:wf_1, mcp:docs:*'), ['workflow:wf_1', 'mcp:docs:*']);
  assert.deepEqual(parseToolIds(''), []);
});

test('MCP servers and fixed tool settings are parsed defensively', () => {
  assert.deepEqual(parseMcpServers('[{"name":"docs","url":"https://mcp.example.com/mcp","headers":{"x-api-key":"k"}},{"name":"bad name","url":"https://x"},{"name":"ftp","url":"ftp://x"}]'),
    [{ name: 'docs', url: 'https://mcp.example.com/mcp', headers: { 'x-api-key': 'k' } }]);
  assert.deepEqual(parseMcpServers('not json'), []);
  assert.deepEqual(parseToolConfig('{"step:slack.post":{"channel":"#sales","n":2}}'), { 'step:slack.post': { channel: '#sales', n: '2' } });
});

test('step tool schemas are strict-ready and leave out pinned and hidden fields', () => {
  const s = stepToolSchema('slack.post', { channel: '#sales' });
  assert.deepEqual(Object.keys(s.properties), ['message']);
  assert.deepEqual(s.required, ['message']);
  assert.equal(s.additionalProperties, false);
  assert.equal(s.properties.message.type, 'string');
  const h = stepToolSchema('http');
  assert.deepEqual(Object.keys(h.properties), ['method', 'url', 'body']);
  assert.deepEqual(h.properties.method.enum, ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', null]);
  assert.deepEqual(h.properties.body.type, ['string', 'null']);
  assert.deepEqual(h.required, ['method', 'url', 'body'], 'strict mode: every property is required, optional ones are nullable');
  assert.deepEqual(workflowToolSchema(apiDoc).required, ['email', 'company']);
});

test('catalogue: actions need an active account; workflows need "Called by AI or API"; MCP and memory tools', () => {
  const list = agentToolCatalogue({
    connections: [{ app: 'slack', status: 'active' }, { app: 'hubspot', status: 'revoked' }],
    workflows: [{ id: 'wf_api', name: 'Enrich lead', status: 'live', doc: apiDoc }, { id: 'wf_form', name: 'Form flow', doc: formDoc }, { id: 'wf_self', name: 'Me', doc: apiDoc }],
    selfWorkflowId: 'wf_self',
    mcp: [{ server: 'orders', tools: [{ name: 'lookup', readOnly: true }, { name: 'refund' }] }],
  });
  const by = Object.fromEntries(list.map(t => [t.id, t]));
  assert.equal(by['step:slack.post'].available, true);
  assert.equal(by['step:slack.post'].writes, true);
  assert.equal(by['step:slack.post'].kind, 'action');
  assert.equal(by['step:hubspot.upsert'].available, false);
  assert.match(by['step:hubspot.upsert'].reason!, /Connect a HubSpot account/);
  assert.equal(by['step:sheets.read'].writes, false);
  assert.equal(by['step:tables.find'].kind, 'table');
  assert.equal(by['step:tables.find'].writes, false);
  assert.equal(by['step:tables.insert'].writes, true);
  assert.equal(by['step:web.read'].kind, 'web');
  assert.equal(by['step:http'].writes, true);
  assert.ok(!by['step:trigger.form'] && !by['step:estrahq.context'] && !by['step:branch'], 'no triggers, soon steps or logic steps');
  assert.equal(by['workflow:wf_api'].kind, 'workflow');
  assert.ok(!by['workflow:wf_form'] && !by['workflow:wf_self']);
  assert.equal(by['mcp:orders:lookup'].writes, false);
  assert.equal(by['mcp:orders:refund'].writes, true);
  assert.ok(by['mcp:orders:*']);
  assert.ok(by['memory:remember'] && by['memory:recall']);
  for (const t of list) assert.ok(t.label && t.description !== undefined && typeof t.available === 'boolean');
});

test('guardrail helpers', () => {
  assert.equal(needsApproval('Before actions that change data', 'action', true), true);
  assert.equal(needsApproval('Before actions that change data', 'table', false), false);
  assert.equal(needsApproval('Before every action', 'web', false), true);
  assert.equal(needsApproval('Before every action', 'memory', false), false);
  assert.equal(needsApproval('Never (not recommended)', 'action', true), false);
  assert.equal(toolWrites({ id: 'step:http', writes: true }, { method: 'get' }), false);
  assert.equal(toolWrites({ id: 'step:http', writes: true }, { method: 'DELETE' }), true);
  assert.equal(stepWrites('airtable.find'), false);
  assert.equal(stepWrites('pipedrive.deal'), true);
  assert.equal(isAgentStepTool('gmail.send'), true);
  assert.deepEqual(agentLimits({ maxSteps: '99' }), { maxSteps: 30, timeLimitMs: 300_000, maxTokens: 8000 });
  assert.equal(agentLimits({}).maxSteps, 8);
  assert.equal(agentApproval({}), 'Before actions that change data');
  assert.equal(agentMemoryScope({ memory: 'Per contact' }), 'Per contact');
  assert.equal(agentMemoryScope({ memory: 'nonsense' }), 'Off');
  assert.equal(modelToolName('step:slack.post'), 'step_slack_post');
  assert.equal(modelToolName('workflow:wf_1', 'Enrich lead!'), 'workflow_enrich_lead');
  assert.equal(modelToolName('mcp:orders:look.up'), 'mcp_orders_look_up');
  assert.ok(modelToolName('mcp:' + 'x'.repeat(100)).length <= 64);
});

test('the agent step: fields, defaults and its explanation', () => {
  const T = STEPS['ai.agent'];
  assert.deepEqual(T.fields.map(f => f.k), ['model', 'goal', 'tools', 'approval', 'maxSteps', 'memory', 'memoryKey', 'mcpServers', 'toolConfig']);
  assert.equal(T.fields.find(f => f.k === 'goal')!.l, 'Instructions');
  const d = defaults('ai.agent');
  assert.equal(d.approval, 'Before actions that change data'); assert.equal(d.maxSteps, '8'); assert.equal(d.memory, 'Off'); assert.equal(d.memoryKey, '{{trigger.sessionId}}');
  assert.equal(T.sub!({ tools: '["a","b"]', memory: 'Per contact' }), '2 tools · memory');
  assert.equal(T.sub!({ tools: 'a, b, c' }), '3 tools');
  const node = { id: 'a', type: 'ai.agent', key: 'agent', x: 0, y: 0, config: { ...d, tools: '["step:slack.post"]', memory: 'Per contact' } };
  assert.match(explainStep({ nodes: [node], edges: [] }, node), /1 tool · approve changes · memory: per contact/);
});
