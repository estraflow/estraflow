# Architecture

How EstraFlow is built and how a workflow runs. For running it, see the [README](../README.md); for AI apps and the API, see [AI connectivity](ai-connectivity.md); for connecting apps, see [Connectors setup](connectors-setup.md).

## Overview

```mermaid
flowchart LR
  B[Browser<br/>React + React Flow] -->|HTTPS, session cookie| A[API<br/>Fastify]
  AI[AI apps<br/>Claude, ChatGPT, Cursor] -->|MCP, OAuth 2.1| A
  X[Other systems] -->|REST /v1, webhooks, forms, chat| A
  A --> P[(PostgreSQL)]
  A -->|start runs, signals, schedules| T[Temporal]
  T --> W[Worker]
  W --> P
  W -->|connectors| S[Google, Microsoft 365, Slack,<br/>HubSpot, WhatsApp, …]
  W -->|models| M[Claude, OpenAI, Gemini,<br/>any OpenAI-compatible AI]
  W -->|agent memory| G[Graphiti + Neo4j<br/>optional]
```

| Part | Technology | Responsibility |
|---|---|---|
| Web app (`apps/web`) | React 18, React Flow, Vite | Simple and Advanced editors, activity, approvals, apps, settings |
| API (`apps/api`) | Node.js, Fastify, Zod | Accounts and workspaces, workflows and versions, runs and approvals, connections and sign-in with apps, MCP server, REST API `/v1`, webhook, form and chat triggers |
| Worker (`apps/worker`) | Temporal TypeScript SDK | Runs workflows durably: interpreter, step executors, connectors, AI agents, memory |
| Core (`packages/core`) | TypeScript, Zod | Shared step catalogue and help text, `{{ }}` expressions, validation, recipes, plans, API contract |
| Backend (`packages/backend`) | TypeScript, node-postgres | Database schema and queries, sign-in, encryption, app tokens, lists, files, email |
| Database | PostgreSQL 16 | All application data |
| Workflow engine | Temporal | Durable execution, retries, timers, schedules, approvals that wait for days |
| Agent memory (optional) | Graphiti on Neo4j | Time-aware knowledge graph per workspace and contact |

## Workflow model

A workflow is a versioned JSON document of steps and connections:

```json
{
  "nodes": [
    { "id": "n1", "type": "trigger.form", "key": "lead", "config": { "title": "Contact us" } },
    { "id": "n2", "type": "ai.classify", "key": "score", "config": { "text": "{{lead.submission.message}}", "categories": "hot, warm, cold" } },
    { "id": "n3", "type": "switch", "key": "route", "config": { "value": "{{score.category}}", "cases": "hot, warm, cold" } }
  ],
  "edges": [
    { "id": "e1", "from": "n1", "to": "n2", "port": "out" },
    { "id": "e2", "from": "n2", "to": "n3", "port": "out" }
  ]
}
```

- Each step has a type from the catalogue (`packages/core/src/steps.ts`), a `key`, and its settings. Later steps use earlier outputs with `{{key.field}}`; the Simple editor shows these as named chips.
- Output ports depend on the step: `out`; `true`/`false` for if/else; one per path for switch; `each`/`done` for loops; `error` when a step's failure is routed onward.
- Editing changes the draft. Turning a workflow on freezes the draft as a numbered version, which triggers run until it is turned off or replaced. Older versions can be restored.

## How a run executes

1. A trigger arrives: a schedule (Temporal Schedule), a webhook, a form, an email, a chat message, a payment event, an API call, an AI app over MCP, another workflow, or "Try it" in the editor.
2. The API records the run and starts a Temporal workflow with the workflow version and the trigger data.
3. The interpreter walks the graph breadth-first. Each step runs as a Temporal activity with its own retries and time limit, and its input, output, timing and status are recorded.
4. Flow control runs inside the interpreter: branches and switches pick a port; loops repeat their region per item; sub-workflows run as child workflows; approvals wait on a signal (for up to the configured expiry); delays use durable timers.
5. When a step still fails after its retries, its on-error setting decides: stop the run, continue, or follow its error path.
6. The run ends as succeeded, failed or stopped. Failure alerts and usage counting happen in run hooks.

Because runs are Temporal workflows, they survive restarts and deployments, and a run waiting for an approval holds no worker.

**Try it (preview).** A preview run executes reads and AI steps normally, but every step that would send or change data records what it would have done instead, so users can check the result before turning a workflow on.

## Connectors

- A **connector** is EstraFlow's code for one app: how to sign in, its actions and triggers, and the permissions each needs. A **connection** is one signed-in account in a workspace; steps refer to a connection by id.
- **Sign-in with the app (OAuth 2.0):** one sign-in requests every permission the app's steps need. PKCE is used where the provider supports it. Access and refresh tokens are stored encrypted, refreshed automatically under a per-connection database lock, and marked for reconnection if refresh fails. Microsoft 365 work accounts can be approved once for a whole organisation by an IT admin.
- **API-key apps** (WhatsApp Business, Airtable, Pipedrive, Razorpay, Stripe, Typeform, Calendly, Meta Lead Ads) store the key encrypted and show only its last characters.
- **Webhooks from apps** are verified with the provider's signature and de-duplicated by event id.
- **Demo accounts** let anyone try a workflow end to end without real sign-in; nothing is sent.
- Any API without a connector is reachable with the HTTP step.

Supported apps and their setup are listed in [Connectors setup](connectors-setup.md).

## AI

- **Models:** each AI step and agent chooses a model, or uses the workspace default. Providers: Claude, OpenAI, Google Gemini, and any OpenAI-compatible service (Mistral, DeepSeek, Groq, Together, OpenRouter, Azure OpenAI, local Ollama or vLLM). Each workspace adds its own keys; without one, AI steps return demo answers.
- **AI steps:** ask, extract structured fields, classify, summarise and draft.
- **AI agents:** the agent step gives a model instructions and a set of tools, and the model decides which tools to call, turn by turn, until it has an answer. Tools are connector actions on connected accounts, lists, the web reader, HTTP, other workflows, outside MCP servers, and memory. Each model turn and each tool call is its own recorded activity.
- **Guardrails:** only the tools chosen for the agent are offered; actions that send or change data wait for a person's approval by default; limits on tool calls, working time and output; content from tools, apps, memory and messages is passed to the model as data, never as instructions.
- **Memory:** per conversation, per contact or per workspace. With Graphiti configured, memory is a time-aware knowledge graph on Neo4j (facts keep when they were true and where they came from); otherwise a built-in PostgreSQL memory is used. Memory is partitioned by workspace and scope.

## AI apps and the API

- **MCP server** (`/mcp`, streamable HTTP): AI apps sign in with OAuth 2.1 (dynamic client registration, PKCE) and get a permission level, run-only or run-and-build. Workflows marked "Available to AI" appear as tools; other tools check runs, approve steps, and create or change drafts. Drafts made by AI apps are never turned on without a person.
- **REST API** (`/v1`, OpenAPI 3.1 at `/v1/openapi.json`): start runs, read results, answer approvals, with workspace API tokens.
- **Chat widget:** an embeddable script that starts a workflow from a website chat and returns its answer.

Details: [AI connectivity](ai-connectivity.md).

## Accounts, workspaces and permissions

- **Sign-in** (Better Auth): email and password, magic link, Google, Microsoft, optional two-step login, email confirmation, password reset, and rate limits on sign-in attempts.
- **Workspaces** isolate everything: every workflow, run, connection, list, file and setting belongs to one workspace, and every query is scoped to it.
- **Roles:** viewer, editor, admin, owner. Editors build and run; admins manage members, settings and API tokens.
- **Plans** limit runs, AI calls, workflows that are on, and members per month.

## Security

- **Encryption:** connection tokens, API keys and model keys are encrypted at rest with AES-256-GCM, decrypted only on the server, and never sent to the browser. Production deployments should hold the encryption key in a secret manager.
- **Network safety:** HTTP, web-reading, MCP and custom-AI requests refuse private, loopback and cloud-metadata addresses (checked at connection time and on every redirect).
- **Code step:** user code runs in a separate JavaScript context with a time limit and no access to the server's modules or environment. It is not a full security sandbox; restrict the code step to trusted editors, or disable it, in multi-tenant deployments.
- **Webhooks:** each workflow's address contains an unguessable id; app webhooks are signature-checked.
- **Audit log:** sign-in-sensitive and workspace changes, publishing, connections, approvals, API tokens and AI-app calls are recorded.
- **Prompt injection:** see the AI guardrails above.

Report vulnerabilities as described in [SECURITY.md](../SECURITY.md).

## Data model

Main PostgreSQL tables (created by `packages/backend/src/db.ts` and Better Auth):

| Area | Tables |
|---|---|
| Accounts | `user`, `session`, `account`, `verification`, `twoFactor`, `workspaces`, `memberships`, `invites`, `api_tokens` |
| Workflows | `workflows`, `workflow_versions` |
| Runs | `runs`, `step_runs`, `chat_messages` |
| Apps | `connections`, `oauth_states`, `webhook_events` |
| Data | `data_tables`, `data_rows`, `files`, `memory_facts` |
| Operations | `settings`, `usage`, `audit_log`, `alert_throttle`, `subscriptions`, `billing_events` |

## Extending EstraFlow

- **A new step or connector:** add its definition to the catalogue in `packages/core` (fields, ports, help text) and its executor in `apps/worker` (connectors live in `apps/worker/src/connectors`). The editors, validation, agent tools and MCP tools pick it up from the catalogue.
- **A new AI provider:** add it to the model layer in `apps/worker/src/models`.

See [CONTRIBUTING.md](../CONTRIBUTING.md).
