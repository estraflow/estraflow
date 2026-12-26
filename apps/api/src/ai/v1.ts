/**
 * Public REST API (Bearer API token). For developers and AI tools without MCP (for example a custom GPT Action).
 * Unlike MCP, /v1 can start any LIVE workflow in the workspace: the token itself is the permission.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import * as db from '@estraflow/backend';
import type { AuthContext } from '@estraflow/backend';
import { HttpError, parseBody } from '../context.js';
import { workflowTools, startWorkflowRun, decide, runSource, summarizeRun, waitForRun } from './workflowTools.js';
import { openapiDocument } from './openapi.js';

/** The token's context, requiring a scope. */
export function needScope(req: FastifyRequest, scope: 'run' | 'build'): AuthContext {
  const c = req.ctx;
  if (!c || c.via !== 'token') throw new HttpError(401, 'Send an EstraFlow API token: Authorization: Bearer ef_…');
  if (!c.tokenScopes?.includes(scope)) throw new HttpError(403, `This token does not have the “${scope}” permission.`);
  return c;
}

const RunBody = z.object({ input: z.record(z.string(), z.unknown()).optional(), wait: z.number().int().min(0).max(30).optional() });
const DecisionBody = z.object({ approved: z.boolean() });

const publicRun = (r: NonNullable<Awaited<ReturnType<typeof db.getRun>>>) => { const { temporalId, workspaceId, parentRunId, ...pub } = r; return pub; };

export default async function v1Routes(app: FastifyInstance) {
  app.get('/v1/openapi.json', async () => openapiDocument());

  app.get<{ Querystring: { all?: string } }>('/v1/workflows', async req => {
    const c = needScope(req, 'run');
    const all = req.query.all === '1' || req.query.all === 'true';
    return (await workflowTools(c.workspaceId, all)).map(t => ({
      id: t.wf.id, name: t.wf.name, description: t.wf.description, status: t.wf.status, liveVersion: t.wf.liveVersion,
      aiEnabled: !!t.wf.ai?.enabled, tool: t.name, writesTo: t.writes,
      inputs: t.spec.fields.map(f => ({ name: f.name, type: f.kind === 'string' ? 'string' : 'any', required: f.required, description: f.description })),
    }));
  });

  app.post<{ Params: { id: string } }>('/v1/workflows/:id/runs', async (req, reply) => {
    const c = needScope(req, 'run');
    const b = parseBody(RunBody, req.body);
    const wf = await db.getWorkflow(c.workspaceId, req.params.id);
    if (!wf) throw new HttpError(404, 'Workflow not found');
    const live = wf.status === 'live' ? await db.getLiveDoc(c.workspaceId, wf.id) : null;
    if (wf.status === 'paused') throw new HttpError(409, 'This workflow is paused');
    if (!live) throw new HttpError(409, 'This workflow is not live. Publish it in EstraFlow first.');
    const run = await startWorkflowRun(c, { wf, doc: live.doc, version: live.version, live: true }, b.input ?? {}, runSource(c, 'API'), { allowDraft: false });
    await db.audit(c.workspaceId, c.actor, 'api.run.started', run.id, { workflowId: wf.id });
    if (b.wait) {
      const done = await waitForRun(c.workspaceId, run.id, b.wait * 1000);
      if (done) return reply.code(200).send({ ...done, result: summarizeRun(done) });
    }
    return reply.code(202).send(run);
  });

  app.get<{ Params: { id: string } }>('/v1/runs/:id', async req => {
    const c = needScope(req, 'run');
    const r = await db.getRun(c.workspaceId, req.params.id, true);
    if (!r) throw new HttpError(404, 'Run not found');
    const pub = publicRun(r);
    return { ...pub, result: summarizeRun(pub) };
  });

  app.post<{ Params: { id: string } }>('/v1/runs/:id/decision', async req => {
    const c = needScope(req, 'run');
    const b = parseBody(DecisionBody, req.body);
    const r = await db.getRun(c.workspaceId, req.params.id);
    if (!r) throw new HttpError(404, 'Run not found');
    return decide(c, r, b.approved, 'API');
  });
}
