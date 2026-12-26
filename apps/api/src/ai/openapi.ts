/** OpenAPI 3.1 description of the public API (/v1), served at GET /v1/openapi.json. */
import { config } from '@estraflow/backend';

const errorRef = { $ref: '#/components/responses/Error' };

export function openapiDocument() {
  return {
    openapi: '3.1.0',
    info: {
      title: 'EstraFlow API', version: '1.0.0',
      description: 'Start EstraFlow workflows, read their results and approve steps. Authenticate with an API token from Settings › API tokens: `Authorization: Bearer ef_…`. Tokens need the "run" permission.',
    },
    servers: [{ url: config.publicUrl.replace(/\/+$/, '') }],
    security: [{ bearer: [] }],
    paths: {
      '/v1/workflows': {
        get: {
          operationId: 'listWorkflows', summary: 'List workflows',
          description: 'Workflows available to AI (by default) or all workflows (all=1), with their inputs.',
          parameters: [{ name: 'all', in: 'query', required: false, schema: { type: 'string', enum: ['1'] }, description: 'Set to 1 to list every workflow.' }],
          responses: { 200: { description: 'Workflows', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/Workflow' } } } } }, 401: errorRef, 403: errorRef },
        },
      },
      '/v1/workflows/{id}/runs': {
        post: {
          operationId: 'startRun', summary: 'Start a run of a live workflow',
          description: 'Runs the live (published) version. Returns 409 when the workflow is not live. Pass `wait` (seconds, up to 30) to wait for the result.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: { required: false, content: { 'application/json': { schema: { type: 'object', properties: {
            input: { type: 'object', additionalProperties: true, description: 'Trigger input; see the workflow\'s inputs.' },
            wait: { type: 'integer', minimum: 0, maximum: 30, description: 'Seconds to wait for the run to finish.' },
          } } } } },
          responses: {
            200: { description: 'The run finished within `wait`', content: { 'application/json': { schema: { $ref: '#/components/schemas/RunWithResult' } } } },
            202: { description: 'Run started', content: { 'application/json': { schema: { $ref: '#/components/schemas/Run' } } } },
            400: errorRef, 401: errorRef, 402: errorRef, 403: errorRef, 404: errorRef, 409: errorRef,
          },
        },
      },
      '/v1/runs/{id}': {
        get: {
          operationId: 'getRun', summary: 'Get a run with its steps and result',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { 200: { description: 'The run', content: { 'application/json': { schema: { $ref: '#/components/schemas/RunWithResult' } } } }, 401: errorRef, 403: errorRef, 404: errorRef },
        },
      },
      '/v1/runs/{id}/decision': {
        post: {
          operationId: 'decideRun', summary: 'Approve or reject the step a run is waiting on',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['approved'], properties: { approved: { type: 'boolean' } } } } } },
          responses: {
            200: { description: 'Decision sent', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' }, step: { type: 'string' }, approved: { type: 'boolean' } } } } } },
            400: errorRef, 401: errorRef, 403: errorRef, 404: errorRef, 409: errorRef,
          },
        },
      },
    },
    components: {
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer', description: 'EstraFlow API token (ef_…)' } },
      responses: { Error: { description: 'Error', content: { 'application/json': { schema: { type: 'object', required: ['error'], properties: { error: { type: 'string' } }, additionalProperties: true } } } } },
      schemas: {
        Workflow: { type: 'object', properties: {
          id: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' }, status: { type: 'string', enum: ['draft', 'live', 'paused'] },
          liveVersion: { type: ['integer', 'null'] }, aiEnabled: { type: 'boolean' }, tool: { type: 'string', description: 'Tool name AI apps see' },
          writesTo: { type: 'array', items: { type: 'string' } },
          inputs: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, type: { type: 'string' }, required: { type: 'boolean' }, description: { type: 'string' } } } },
        } },
        Run: { type: 'object', properties: {
          id: { type: 'string' }, workflowId: { type: 'string' }, version: { type: 'integer' }, mode: { type: 'string', enum: ['test', 'live'] }, source: { type: 'string' },
          status: { type: 'string', enum: ['running', 'waiting', 'success', 'failed', 'stopped'] }, startedAt: { type: 'string', format: 'date-time' },
          finishedAt: { type: ['string', 'null'], format: 'date-time' }, ms: { type: ['integer', 'null'] },
        } },
        Step: { type: 'object', properties: {
          seq: { type: 'integer' }, key: { type: 'string' }, type: { type: 'string' }, label: { type: 'string' },
          status: { type: 'string', enum: ['running', 'waiting', 'success', 'error', 'rejected', 'skipped'] }, output: {}, error: { type: ['string', 'null'] }, ms: { type: ['integer', 'null'] },
        } },
        RunWithResult: { allOf: [{ $ref: '#/components/schemas/Run' }, { type: 'object', properties: {
          steps: { type: 'array', items: { $ref: '#/components/schemas/Step' } },
          result: { type: 'object', description: 'Summary: status, last step output, error or the step waiting for approval.', additionalProperties: true },
        } }] },
      },
    },
  };
}
