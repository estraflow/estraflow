/** The HTTP contract between apps/web and apps/api. All JSON. Base path /api. */
import { z } from 'zod';
import type { Workflow, Run, Connection } from './types.js';
import type { Fix, Profile } from './simple.js';
import { OPTION_SOURCES } from './steps.js';

export const NodeSchema = z.object({ id: z.string(), type: z.string(), key: z.string(), x: z.number(), y: z.number(), config: z.record(z.string(), z.string()) });
export const EdgeSchema = z.object({ id: z.string(), from: z.string(), to: z.string(), port: z.string() });
export const DocSchema = z.object({ nodes: z.array(NodeSchema), edges: z.array(EdgeSchema) });
export const AiSchema = z.object({ enabled: z.boolean(), allowBuild: z.boolean(), confirm: z.boolean() });

/** POST /api/workflows */
export const CreateWorkflowBody = z.object({ templateId: z.string().optional(), name: z.string().optional() });
/** PUT /api/workflows/:id (any subset) */
export const UpdateWorkflowBody = z.object({ name: z.string().optional(), description: z.string().optional(), doc: DocSchema.optional(), ai: AiSchema.optional() });
/** POST /api/runs/:id/decision */
export const DecisionBody = z.object({ approved: z.boolean() });
/** PUT /api/settings — send anthropicKey "" to remove it; omit to keep. */
export const AlertsSchema = z.object({ onFailure: z.boolean(), email: z.string(), slackWebhookUrl: z.string() });
export const SettingsBody = z.object({
  anthropicKey: z.string().optional(), openaiKey: z.string().optional(), geminiKey: z.string().optional(), defaultModel: z.string().optional(), alerts: AlertsSchema.optional(),
  /** Models used by "OpenAI GPT (own key)" / "Google Gemini (own key)". "" = the default. */
  openaiModel: z.string().max(200).optional(), geminiModel: z.string().max(200).optional(),
  /** "Any other AI": an OpenAI-compatible Chat Completions server (Mistral, DeepSeek, Groq, Together, OpenRouter, Azure OpenAI, Ollama, vLLM…). */
  compatibleBaseUrl: z.string().max(500).optional(), compatibleModel: z.string().max(200).optional(), compatibleKey: z.string().optional(),
  /** Workspace profile (any subset; missing fields keep their value). */
  profile: z.lazy(() => ProfileSchema.partial()).optional(),
});
/** About the business. timezone is the default for schedules and calendar steps; currency is used in previews. */
export const ProfileSchema = z.object({
  companyName: z.string().max(120), businessType: z.string().max(60), role: z.string().max(60),
  timezone: z.string().max(60), currency: z.string().regex(/^[A-Z]{3}$/, 'Use a 3-letter currency code like INR').or(z.literal('')), language: z.string().max(40),
  whatsappNumber: z.string().max(30).regex(/^[+0-9 ()-]*$/, 'Use digits, spaces and + only'),
});

export interface Settings {
  hasAnthropicKey: boolean; anthropicKeyHint: string | null; hasOpenAIKey: boolean; openaiKeyHint: string | null; hasGeminiKey: boolean; geminiKeyHint: string | null;
  defaultModel: string; envKey: boolean; alerts: z.infer<typeof AlertsSchema>;
  openaiModel: string; geminiModel: string; compatibleBaseUrl: string; compatibleModel: string; hasCompatibleKey: boolean; compatibleKeyHint: string | null;
  profile: Profile;
}

// ---------- the simple experience ----------
/** POST /api/workflows/:id/runs body. preview: steps that send or change data do not run; useLatest: use the last live run's trigger data. */
export const StartRunBody = z.object({ source: z.string().max(60).optional(), input: z.unknown().optional(), preview: z.boolean().optional(), useLatest: z.boolean().optional() });
/** GET /api/options/:src query. */
export const OptionsQuery = z.object({ connectionId: z.string().optional(), parent: z.string().max(500).optional(), tab: z.string().max(200).optional() });
export const OptionSourceSchema = z.enum(OPTION_SOURCES as unknown as [string, ...string[]]);
/** One choice in a picker. `value` goes into the step field; `hint` is small grey text (or, alone in the list, a tip). */
export interface OptionItem { value: string; label: string; hint?: string }
export interface OptionsResult { options: OptionItem[]; demo: boolean; hint?: string }
/** POST /api/assistant/write body. */
export const WriteBody = z.object({ workflowId: z.string(), nodeId: z.string(), field: z.string(), instructions: z.string().max(2000).optional() });
export interface WriteResult { text: string; note?: string }
export interface ActivityItem { at: string; runId: string; workflowId: string; workflowName: string; status: Run['status']; sentence: string; minutesSaved: number; fix?: Fix | null }
export interface Activity {
  summary: { runs: number; succeeded: number; failed: number; waiting: number; minutesSaved: number };
  byDay: { day: string; runs: number; failed: number }[];
  items: ActivityItem[];
}
export interface ApprovalItem { runId: string; workflowId: string; workflowName: string; step: string; message: string; since: string; agent: boolean }
/** GET /api/models: every model choice and whether this workspace can use it now. */
export interface ModelInfo { id: string; label: string; provider: 'anthropic' | 'openai' | 'gemini' | 'compatible'; live: boolean; reason?: string; /** The model a provider choice resolves to (from Settings), when known. */ model?: string }

/**
 * Endpoints. Auth: browser session cookie (ef_session) for /api/*, except the PUBLIC ones;
 * API token (Authorization: Bearer ef_…) for /v1/* and /mcp. Errors: { error, ...extra } with 4xx/5xx.
 * Roles: viewer < editor < admin < owner. Writes to workflows need editor; settings, members, tokens need admin.
 *
 * Accounts (owner: foundation)
 *  POST   /api/auth/signup        {email,name,password,workspaceName?,invite?} -> Me   (PUBLIC; sets cookie)
 *  POST   /api/auth/login         {email,password} -> Me                               (PUBLIC; sets cookie)
 *  POST   /api/auth/logout        -> {ok}
 *  GET    /api/auth/me            -> Me            401 when not logged in
 *  POST   /api/auth/switch        {workspaceId} -> Me
 *  POST   /api/workspaces         {name} -> Me     (create and switch)
 *  PATCH  /api/workspace          {name} -> Workspace
 *  GET    /api/members            -> Member[]
 *  PATCH  /api/members/:userId    {role} -> Member[]
 *  DELETE /api/members/:userId    -> {ok}
 *  POST   /api/invites            {email,role} -> {link, expiresInDays}
 *  GET    /api/invites/:token     -> {workspaceName,email,role}                        (PUBLIC)
 *  POST   /api/invites/:token/accept -> Me
 *  GET    /api/tokens             -> ApiToken[]
 *  POST   /api/tokens             {name, scopes:("run"|"build")[]} -> {token, info}    (token shown once)
 *  DELETE /api/tokens/:id         -> {ok}
 *
 * Workflows and runs (owner: foundation)
 *  GET    /api/health                          -> { ok, temporal: boolean, db: boolean }   (PUBLIC)
 *  GET    /api/templates                       -> Template[]
 *  GET    /api/workflows                       -> Workflow[]
 *  POST   /api/workflows                       -> Workflow              body CreateWorkflowBody
 *  GET    /api/workflows/:id                   -> Workflow
 *  PUT    /api/workflows/:id                   -> Workflow              body UpdateWorkflowBody
 *  DELETE /api/workflows/:id                   -> { ok: true }
 *  POST   /api/workflows/:id/duplicate         -> Workflow
 *  POST   /api/workflows/:id/publish           -> Workflow              400 { error, issues } | 402 plan limit
 *  POST   /api/workflows/:id/pause | /resume   -> Workflow
 *  POST   /api/workflows/:id/runs              -> Run                   body StartRunBody {source?, input?, preview?, useLatest?}; TEST run on the draft. 400 {error, issues, fix} | 402 run limit
 *  GET    /api/workflows/:id/runs              -> Run[]
 *  GET    /api/runs/:id                        -> Run & { steps: StepRun[] }
 *  POST   /api/runs/:id/decision               -> { ok: true }          body DecisionBody
 *  POST   /api/runs/:id/cancel                 -> { ok: true }
 *  GET    /api/connections                     -> (Connection & {real:boolean, tokenExpiresAt:string|null})[]
 *  POST   /api/connections                     -> Connection            body { app, account, scopes }   (SIMULATED account)
 *  DELETE /api/connections/:id                 -> { ok: true }
 *  POST   /api/connections/:id/revoke          -> Connection
 *  POST   /api/connections/:id/reconnect       -> Connection            body { scopes } (simulated); real apps reconnect via OAuth below
 *  GET    /api/settings | PUT /api/settings    -> Settings              body SettingsBody (keys are write-only; "" removes)
 *  GET    /api/models                          -> ModelInfo[]           model choices for steps; live = this workspace has the key/URL it needs
 *
 * Real connectors (owner: connectors workstream, routes/oauth.ts)
 *  GET    /api/oauth/apps                      -> { app, configured: boolean, auth: "oauth"|"token" }[]  which apps have client ids in .env
 *  POST   /api/oauth/:app/start                {scopes, reconnectId?, returnTo?} -> { url }   open url in a popup/tab
 *  GET    /oauth/callback/:app                 (PUBLIC) provider redirect; stores encrypted tokens; shows "Connected, you can close this tab" and postMessage to opener
 *  POST   /api/connections/token               {app, account, secret: Record<string,string>} -> Connection   real API-key apps (WhatsApp, Razorpay, Stripe, Airtable…)
 *  POST   /api/connections/:id/test            -> { ok, detail }
 *
 * Platform (owner: platform workstream, routes/platform.ts)
 *  GET    /api/usage                           -> Usage
 *  GET    /api/billing                         -> { plan, subscription|null, providers: { razorpay: boolean, stripe: boolean } }
 *  POST   /api/billing/checkout                {plan, provider} -> { url } | { simulated: true }
 *  POST   /billing/webhook/:provider           (PUBLIC) Razorpay/Stripe subscription webhooks (signature verified)
 *  GET    /api/audit?limit&before              -> AuditEntry[]
 *  GET    /api/workflows/:id/versions          -> { version, publishedAt, publishedBy }[]
 *  GET    /api/workflows/:id/versions/:v       -> { version, doc }
 *  POST   /api/workflows/:id/versions/:v/restore -> Workflow (restores that version into the draft)
 *  GET    /api/runs?status&workflowId&q&mode&limit&before -> (Run & {workflowName})[]   workspace-wide run history
 *  GET    /api/tables | POST /api/tables {name, columns?} | GET /api/tables/:id/rows | POST rows | PATCH/DELETE rows/:rowId | DELETE /api/tables/:id
 *  GET    /api/files/:id                       -> file download (session); GET /files/public/:id/:sig (PUBLIC signed link)
 *  Alerts on failure: settings.alerts; sent by the worker when a LIVE run fails.
 *
 * AI (owner: AI workstream, routes/ai.ts)
 *  POST   /mcp                                 MCP server (streamable HTTP), Bearer API token; tools per docs/architecture.md 6a
 *  GET    /api/mcp/info                        -> { url, tools: {name, description, enabled}[] } for the "Use with AI" page
 *  POST   /api/assistant/build                 {prompt, workflowId?} -> { doc, name, description, notes[] }   AI drafts a workflow
 *  POST   /api/assistant/fix                   {runId} -> { explanation, suggestion? }
 *  /v1/*  public REST API (Bearer token): GET /v1/workflows, POST /v1/workflows/:id/runs {input}, GET /v1/runs/:id, POST /v1/runs/:id/decision
 *  GET    /chat/:workflowId/widget.js, POST /chat/:workflowId/messages {sessionId, message}, GET /chat/:workflowId/messages?sessionId  (PUBLIC, live chat trigger)
 *
 * AI agent step (routes/agent.ts; types in agent.ts)
 *  GET    /api/agent/tools?workflowId&nodeId   -> AgentToolInfo[]   (with workflowId+nodeId, that agent's MCP servers' tools are listed)
 *  POST   /api/agent/test                      body AgentTestBody -> { runId, sessionId }   TEST run of just that agent step; poll GET /api/runs/:id
 *  GET    /api/agent/memory/status             -> AgentMemoryStatus { backend: 'graphiti'|'postgres', healthy, missing? }
 *  Agent tool calls are sub-steps "Agent › <tool>"; approvals are sub-steps "Approve: <tool>" (status waiting) decided with POST /api/runs/:id/decision.
 *
 * Simple experience (routes/simple.ts)
 *  GET    /api/options/:src?connectionId&parent&tab -> OptionsResult  real choices for a step field with `src` (FieldDef.src):
 *         sheets | sheetTabs (parent = the sheet link or id) | sheetColumns (parent = sheet, tab = tab name, default first tab) | slackChannels |
 *         calendars | teamsChannels (parent = team name, optional) | excelFiles | notionDatabases | airtableBases | airtableTables (parent = base id or name).
 *         connectionId optional (first active account of that app). Simulated accounts get demo choices (demo: true).
 *         If listing is not allowed (e.g. Google Sheets without Drive access): options [] and hint 'Paste the sheet link instead'. 400 { error, fix? } in plain English.
 *  POST   /api/workflows/:id/runs {preview: true, useLatest?: true} -> Run (source "Preview"). In a preview, steps that send or change data
 *         (app writes, email, HTTP other than GET, data table add/update, Run another workflow, AI agent write tools) do not run; their output is
 *         { preview: true, wouldDo: "Send a WhatsApp to …: “Hi Priya…”", details: {resolved settings} } and meta.preview = true. Approvals pass on their own.
 *         Read steps and AI steps run normally. useLatest: the trigger data of the workflow's last LIVE run (else the sample).
 *  POST   /api/assistant/write             WriteBody -> WriteResult   drafts a message/email/body field; uses {{tokens}} from earlier steps.
 *         Without an AI key: a simulated draft and a note saying so. 402 when the month's AI calls are used up.
 *  GET    /api/activity?days=7             -> Activity    LIVE runs only (1–90 days). sentence: one plain sentence per run.
 *         minutesSaved: recipe estimate per successful run, or per-step estimates for custom workflows.
 *  GET    /api/approvals                   -> ApprovalItem[]   every step waiting for approval (incl. AI agent approvals), oldest first.
 *         Decide with POST /api/runs/:id/decision. Owners and admins get an email (link WEB_URL/#/approvals) when a LIVE run starts waiting.
 *  Fix buttons: a failed step has meta.fix and a failed run has fix: Fix { action: 'reconnect'|'choose-again'|'upgrade'|'add-ai-key'|'open-step', app?, label }.
 *         400s from run/publish (missing setup) and 402s (plan limits) also carry fix.
 *  Settings: GET/PUT /api/settings include profile: Profile (companyName, businessType, role, timezone, currency, language, whatsappNumber).
 *         profile.timezone is the default time zone for new schedule triggers and calendar steps.
 *  GET    /api/templates                   -> Template[] with benefit, roles, businesses, minutesSaved, apps (recipes).
 *
 * Triggers for LIVE workflows (owner: foundation, routes/triggers.ts)
 *  POST   /hooks/:workflowId                   webhook / API trigger; JSON body becomes the trigger output
 *  GET    /forms/:workflowId                   hosted form (HTML); POST submits and starts a run
 *  Schedules: publishing a workflow with a Schedule trigger creates a Temporal Schedule.
 */
export type { Workflow, Run, Connection };
