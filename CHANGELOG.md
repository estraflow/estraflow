# Changelog

## 1.0.0-beta.1 — 2026-12-26

The first public release.

**Building**
- Easy mode (one switch; the default on phones): automations read as plain sentences; add steps by what they do (Send, Notify, Save, Look up, Ask AI, Wait for my OK, Repeat for each), then pick the app.
- "What should EstraFlow do for you?": describe an automation and it is built for you (any AI provider).
- 19 recipes, suggested by role and type of business.
- Pick real sheets, tabs, columns, channels, calendars, files, databases and tables from menus; earlier data appears as named chips.
- "Write it for me" drafts messages and emails in your business's tone.
- The visual canvas (the default): branches, switches, loops, sub-workflows, error paths, code, web requests, versions.

**Running**
- "Try it" previews what an automation would send, without sending, and checks every app account and permission first.
- One switch turns an automation on; apps that start it (Shopify, Telegram, Trello and others) are connected automatically.
- Durable runs on Temporal with retries, time limits, schedules and approvals that wait for days.
- Activity in plain sentences with time saved; fix buttons on every problem; approvals inbox with email alerts.
- Three-minute onboarding: what you do, a recipe, connect (or demo), try it, turn it on.

**Apps**
- 51 apps, 91 actions and 33 triggers across Google, Microsoft 365, messaging, CRM, marketing, forms, support, shops and payments, accounting, work tools and databases. Demo accounts for all of them.
- One-click sign-in per app; heavier permissions (Gmail inbox, Forms, Docs, Contacts, SharePoint, To Do) are asked for only when a step needs them. Microsoft 365 admin approval link.

**AI**
- AI steps and AI agents with Claude, OpenAI, Gemini or any OpenAI-compatible model; tool approvals, limits and prompt-injection defences; memory with Graphiti or PostgreSQL.
- MCP server with OAuth 2.1 for AI apps, REST API `/v1`, website chat widget.

**Platform**
- Accounts with email, magic link, Google and Microsoft sign-in, two-step login; workspaces, roles, invites, API tokens, audit log, plans and usage limits.
- Production Docker images, Docker Compose with HTTPS and optional agent memory, CI, Dependabot.

**Known limits in this beta**
- Connectors are tested against each provider's documented API with automated tests; testing with live accounts is ongoing. Please report problems.
- The Code step is time-limited but not a full sandbox; allow it only for trusted editors in shared deployments.
- WhatsApp approvals and Hindi are planned.
