# AI connectivity

EstraFlow works with the AI tools people already use, in both directions:

- **AI tools use EstraFlow**: an MCP server (Claude, ChatGPT, Cursor, Claude Code and any MCP client), a public REST API, and a website chat widget.
- **EstraFlow uses AI**: AI steps call Claude, OpenAI or Google Gemini through one model layer, and an in-app assistant drafts and fixes workflows.

Addresses below use `https://api.estraflow.com` for the API (`PUBLIC_URL`) and `https://app.estraflow.com` for the web app (`WEB_URL`).
In development they are `http://localhost:8787` and `http://localhost:5173`.

## 1. Before you connect an AI app

1. Open a workflow, then turn on **Available to AI**. Only these workflows become tools.
2. Optional: turn on **AI may build** on a workflow so an AI app with "Run and build" access may change and test its draft.
3. **Confirm before writes** is on by default. A workflow that sends or changes data in an app asks the AI to get your confirmation first.

## 2. Connect an AI app

The MCP server address is `https://api.estraflow.com/mcp` (streamable HTTP). The "Use with AI" page shows it.

### Claude (claude.ai, desktop and mobile)

1. Settings › Connectors › **Add custom connector**.
2. Name: `EstraFlow`. URL: `https://api.estraflow.com/mcp`. Leave the OAuth client fields empty (Claude registers itself).
3. Claude opens EstraFlow. Sign in, pick the workspace, choose **Run only** or **Run and build**, and press **Allow**.

### Claude Code

With an API token (Settings › API tokens, permission "run", add "build" to let it build):

```sh
claude mcp add --transport http estraflow https://api.estraflow.com/mcp --header "Authorization: Bearer ef_your_token"
```

Without `--header`, Claude Code uses the same OAuth sign-in as Claude (run `/mcp` in Claude Code and pick EstraFlow to sign in).

### ChatGPT

In ChatGPT, open Settings › Apps and connectors, turn on developer mode if your plan needs it, and create a connector with the URL
`https://api.estraflow.com/mcp` and OAuth authentication. ChatGPT registers itself and opens the same EstraFlow consent page.
Where a plan does not offer MCP connectors, use a custom GPT Action with the public API (section 5): import `https://api.estraflow.com/v1/openapi.json`
and set API key authentication, type Bearer, with an EstraFlow token.

### Cursor, VS Code and other MCP clients

Add a remote (HTTP) server. Example for Cursor (`~/.cursor/mcp.json`):

```json
{ "mcpServers": { "estraflow": { "url": "https://api.estraflow.com/mcp", "headers": { "Authorization": "Bearer ef_your_token" } } } }
```

Clients that support MCP OAuth can leave out `headers` and sign in instead.

Client support and plan requirements change often; test each client before telling customers it works.

## 3. Permission levels and safety

| Level | Token scopes | Tools |
|---|---|---|
| Run only (default) | `run` | one tool per workflow with **Available to AI** on, `list_workflows`, `get_run`, `list_runs`, `approve_step`, `reject_step` |
| Run and build | `run build` | the above, plus `list_connectors`, `list_connections`, `create_workflow`, `update_workflow`, `test_run`, `publish_workflow` |

Design decisions:

- **Build tools need the `build` scope only.** We did not also require a workspace-wide "allow build" switch, because the person granting
  "Run and build" already chose it on the consent page. Each workflow is still protected: `update_workflow` and `test_run` only work on workflows
  with **AI may build** on. Workflows made with `create_workflow` have it on, start as drafts and are not available to AI as tools until a person turns that on.
- **AI never publishes.** `publish_workflow` returns a link (`<WEB_URL>/#/w/<id>?publish=1`) where a person reviews and publishes.
- **Confirmation gate.** When a workflow has **Confirm before writes** on and sends or changes data in an app (core `writesTo()`), its tool gets a
  `confirmed` argument. Without `confirmed: true` the tool runs nothing and tells the AI to ask the user first.
- **What a tool runs.** A workflow tool runs the live (published) version when the workflow is live, otherwise a test run of the draft. Paused workflows do not run.
  It waits up to 60 seconds and returns the status, the last step's output and the `runId`, or "still running, use get_run".
- **Visibility.** MCP tools only see runs of workflows that are available to AI or open to AI building.
- **Audit.** Every tool call is written to the audit log (`mcp.call`, with the tool, argument names and whether it worked; argument values are not stored).
  OAuth consent and token issue are logged as `ai.connection.authorized` and `ai.connection.created`. Runs record their source as `MCP: <connection name>`.
- **Untrusted content.** Tool results say that step outputs are data, not instructions.
- **Roles.** Connecting an AI app with OAuth needs the editor role or higher in the chosen workspace.
- **Revoking.** Each AI connection appears in Settings › API tokens as `AI app: <client name>`. Revoking it disconnects the AI app (its refresh token stops working).

## 4. OAuth for AI apps (how it works)

EstraFlow implements the MCP authorization spec (OAuth 2.1):

| Endpoint | Purpose |
|---|---|
| `GET /.well-known/oauth-protected-resource` (also `/mcp` suffix) | Protected resource metadata (RFC 9728) |
| `GET /.well-known/oauth-authorization-server` | Authorization server metadata (RFC 8414) |
| `POST /oauth/register` | Dynamic client registration (RFC 7591). Public clients (`none`) or `client_secret_post` / `client_secret_basic`. Redirect URIs must be https or http on localhost. |
| `GET /oauth/authorize` | Needs an EstraFlow session; otherwise redirects to `<WEB_URL>/#/login?next=<authorize URL>`. Shows the consent page. |
| `POST /oauth/authorize` | The consent form (CSRF-protected, not frameable). Redirects back with `code`, `state` and `iss`. |
| `POST /oauth/token` | `authorization_code` with PKCE S256 (required), and `refresh_token` (rotating). |

- Calling `/mcp` without a token returns `401` with `WWW-Authenticate: Bearer resource_metadata="<PUBLIC_URL>/.well-known/oauth-protected-resource/mcp"`.
- Access tokens are EstraFlow API tokens tied to the workspace. They expire after 1 hour; refresh tokens last 90 days and rotate on each use.
- Codes are single use and expire after 10 minutes. Client registrations, codes and grants live in `ai_oauth_clients`, `ai_oauth_codes` and `ai_oauth_grants`
  (created at API start-up by `apps/api/src/ai/schema.ts`).
- The authorize page reads the Better Auth session cookie, so in production the API must be on the same site as the web app
  (for example `app.estraflow.com` proxying `/oauth/*`, or a shared parent domain).

## 5. Public REST API

Authenticate with `Authorization: Bearer ef_…` (scope `run`). The OpenAPI 3.1 document is at `GET /v1/openapi.json`.

| Method and path | What it does |
|---|---|
| `GET /v1/workflows` | Workflows available to AI, with their inputs. `?all=1` lists every workflow. |
| `POST /v1/workflows/:id/runs` | `{ input, wait? }`. Starts the live version; `409` when not live. `wait` (seconds, up to 30) returns the finished run. |
| `GET /v1/runs/:id` | The run, its steps, `error`, and a `result` summary. |
| `POST /v1/runs/:id/decision` | `{ approved }`: approve or reject the step the run is waiting on (`409` if none). |

Unlike MCP, the API can start any live workflow in the workspace: the token is the permission.

```sh
curl -X POST https://api.estraflow.com/v1/workflows/wf_123/runs \
  -H "Authorization: Bearer ef_your_token" -H "Content-Type: application/json" \
  -d '{"input": {"text": "Hello"}, "wait": 20}'
```

### Tool inputs

Inputs come from the workflow's trigger: "Called by AI or API" uses its input list; forms and webhooks use the keys of their sample data;
email triggers take `from`, `subject` and `body`; chat takes `message`; schedules and manual triggers take none.

## 6. Website chat widget

Make a workflow that starts with the **Chat message** trigger, end it with a step whose output has `reply` or `text` (for example Ask Claude), and publish it.
Then add this to your website:

```html
<script src="https://api.estraflow.com/chat/wf_123/widget.js" async></script>
```

- The trigger output is `{ message, sessionId, history }` with the last 10 messages of the conversation.
- `POST /chat/:workflowId/messages` `{ sessionId, message }` waits up to 30 seconds and returns `{ reply, runId, status, pending }`.
  Slower runs return `pending: true`; the reply is stored when it arrives and the widget picks it up from `GET /chat/:workflowId/messages?sessionId=…`.
- Limits: 30 messages per minute per IP and 10 per minute per conversation, 2,000 characters per message.

## 7. In-app assistant

- `POST /api/assistant/build` `{ prompt, workflowId? }` returns `{ doc, name, description, notes[] }`. Claude drafts a workflow using only the step catalogue,
  EstraFlow validates it (known types, unique keys, valid edges and ports), lays it out left to right and picks connected accounts. One automatic retry fixes invalid drafts.
- `POST /api/assistant/fix` `{ runId }` returns `{ explanation, suggestion? }` for the failed step.
- Both use the workspace's Claude key (or `ANTHROPIC_API_KEY`) and the workspace default model when it is a Claude model, else `claude-opus-5-5`.
  Live calls count toward the plan's monthly AI calls and stop with `402` at the limit.
- Without a key the assistant answers in simulated mode: build returns the closest template and fix uses common error patterns; the notes say so.

## 8. Model layer (AI steps)

`apps/worker/src/models/` gives every AI step one call shape: `canCall`, `complete` (text) and `extract` (JSON fields).

| Step model | Provider | Key (Settings) | Model id |
|---|---|---|---|
| Claude Opus / Sonnet / Haiku 5.5 | Anthropic SDK | workspace Claude key or `ANTHROPIC_API_KEY` | as chosen |
| OpenAI GPT (own key) | OpenAI Responses API (REST) | workspace OpenAI key | setting `openai_model`, else `OPENAI_MODEL`, else `gpt-5.2` |
| Google Gemini (own key) | Gemini `generateContent` (REST) | workspace Gemini key | setting `gemini_model`, else `GEMINI_MODEL`, else `gemini-flash-latest` |
| Any other AI (from Settings) | Any OpenAI-compatible Chat Completions server: Mistral, DeepSeek, Groq, Together, OpenRouter, Azure OpenAI (v1), Ollama, vLLM | optional workspace key `compatible` | settings `compatible_base_url` + `compatible_model` |

- Change the defaults in `apps/worker/src/models/index.ts` (`DEFAULT_OPENAI_MODEL`, `DEFAULT_GEMINI_MODEL`) or per environment with `OPENAI_MODEL` / `GEMINI_MODEL`.
  A workspace picks its own with the settings keys `openai_model` and `gemini_model`. Model ids such as `gpt-4.1` or `gemini-2.5-pro` also work directly.
- Extraction uses strict JSON schema output (OpenAI) and `responseSchema` (Gemini). Numeric strings become numbers, as with Claude.
- "Any other AI": extraction asks for `json_schema` output and falls back to plain JSON in the prompt when the server does not support it.
  The server address passes the private-network guard, so a local Ollama (`http://localhost:11434/v1`) needs `ALLOW_PRIVATE_NETWORK=1` (development only).
  Settings: `PUT /api/settings {compatibleBaseUrl, compatibleModel, compatibleKey}`; `GET /api/models` lists every choice and whether the workspace can use it.
- The AI agent step adds tool calling for all four providers (`models/agent.ts`, `models/compatible.ts`); see architecture section 6b.
- A rejected key, unknown model or refused request is a clear step error (not retried). Rate limits, server errors and network errors are retried.

## 9. Dependencies

| Package | Licence | Used for |
|---|---|---|
| `@modelcontextprotocol/sdk` | MIT | MCP server (and the test client) |
| `@anthropic-ai/sdk` | MIT | Assistant (already used by the worker) |

OpenAI and Gemini are called over plain HTTPS, with no extra packages.
