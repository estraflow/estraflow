<p align="center">
  <img src="brand/estraflow-logo-light.svg#gh-light-mode-only" alt="EstraFlow" height="56">
  <img src="brand/estraflow-logo-dark.svg#gh-dark-mode-only" alt="EstraFlow" height="56">
</p>

<p align="center"><b>Automations and AI agents that anyone can build: describe it, try it, turn it on.</b></p>

<p align="center">
  <a href="https://github.com/estraflow/estraflow/actions/workflows/ci.yml"><img src="https://github.com/estraflow/estraflow/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue" alt="License: AGPL-3.0"></a>
  <img src="https://img.shields.io/badge/status-v1.0%20beta-orange" alt="Status: v1.0 beta">
</p>

<p align="center"><img src="docs/images/simple-editor.png" alt="An automation in EstraFlow's Easy mode" width="860"></p>

EstraFlow connects the apps a business already uses and does the repetitive work between them: reply to every lead on WhatsApp, log every order and invoice, chase reviews, send the weekly report, and ask you before anything important goes out. It is built for people who are not technical, and it has a full visual canvas, code steps, an API and AI agents for those who are.

## What it does

- **Describe what you want.** Type "when someone fills my contact form, send them a WhatsApp thank-you and add them to my Leads sheet" and EstraFlow builds it. Or start from a recipe picked for your role and type of business.
- **Easy mode: plain steps, not configuration.** Switch on Easy mode and an automation reads like a recipe: *When a Shopify order comes in → Send a WhatsApp to the customer → Add a row to the Orders sheet.* Pick your real sheets, channels and lists from menus, and use earlier data as named chips instead of code.
- **Try it safely.** "Try it" runs the automation with real or sample data and shows exactly what it *would* send, without sending anything. Then one switch turns it on.
- **Sign in with your apps.** One "Connect" per app, using the app's own sign-in, or paste a key with a "Where do I find this?" hint. Demo accounts let you try every app first.
- **Stay in control.** Steps can wait for your OK; approvals arrive by email and in an inbox you can answer from your phone. Every run is described in one sentence, and every problem comes with a fix button ("Reconnect Google").
- **AI built in, any provider.** Ask AI to write, sort or pull out details, or give an AI agent a goal and the tools it may use. Works with Claude, OpenAI, Gemini or any OpenAI-compatible model, with approval before actions, limits, and memory (a Graphiti knowledge graph or the built-in store).
- **Works with AI apps.** An MCP server lets Claude, ChatGPT, Cursor and other AI apps run and build automations. There is also a REST API and a website chat widget.
- **Durable.** Runs execute on [Temporal](https://temporal.io), so they survive restarts, retry failed steps and can wait days for an approval.
- **A full visual canvas.** Automations open on the canvas, with branches, loops, sub-workflows, error paths, code and web requests; Easy mode is one switch away.

## Apps

51 apps, 91 actions and 33 ways to start an automation, plus web requests to anything else.

| Area | Apps |
|---|---|
| Google | Gmail, Sheets, Calendar, Drive, Forms, Docs, Contacts |
| Microsoft 365 | Outlook, Excel, Teams, OneDrive, SharePoint lists, To Do, Forms |
| Messaging | WhatsApp Business, Slack, Telegram, Discord, Twilio (SMS, WhatsApp), MSG91, Exotel |
| CRM and sales | HubSpot, Salesforce, Zoho CRM, Zoho Bigin, Pipedrive, Freshsales, LeadSquared, Apollo |
| Marketing and forms | Mailchimp, Brevo, Meta Lead Ads, Typeform, Jotform, Tally, Calendly, Cal.com |
| Support | Freshdesk, Zendesk, Intercom |
| Shops and payments | Shopify, WooCommerce, Shiprocket, Razorpay, Stripe, Cashfree, PayPal |
| Accounting | QuickBooks, Xero, Zoho Books |
| Work and files | Notion, Airtable, Trello, Asana, ClickUp, monday.com, Jira, GitHub, Dropbox, Zoom |
| Data | Supabase, Postgres, MySQL, built-in lists |

Setup for each app: [docs/connectors-setup.md](docs/connectors-setup.md).

## Run it

**Self-host with Docker** (production): see [docs/self-hosting.md](docs/self-hosting.md).

```bash
cp .env.production.example .env.production      # fill in PUBLIC_URL and the secrets
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
```

**Develop locally** (Node 20+ and Docker):

```bash
cp .env.example .env              # set SECRET_KEY and BETTER_AUTH_SECRET to long random strings
npm install
npm run build:core && npm run build -w @estraflow/backend
npm run dev:infra                 # Postgres (port 15433) and Temporal (7233, UI on http://localhost:8233)
npm run dev:api                   # API on http://localhost:8787
npm run dev:worker                # runs automations
npm run dev:web                   # app on http://localhost:5173
```

Open http://localhost:5173 and create an account. Everything works with demo accounts and demo AI answers; add keys to switch on the real thing:

| Setting | Turns on |
|---|---|
| `SMTP_URL`, `MAIL_FROM` | Real emails (confirmation, password reset, approvals, alerts). Without it, emails go to the API log |
| `GOOGLE_*`, `MICROSOFT_*`, `SLACK_*`, `NOTION_*`, `HUBSPOT_*`, `ZOHO_*`, `SALESFORCE_*`, `QUICKBOOKS_*`, `XERO_*`, `DROPBOX_*`, `ZOOM_*` | Sign-in with those apps ([setup](docs/connectors-setup.md)) |
| An AI key (in the app: Settings → AI) | Real AI answers and agents |
| `GRAPHITI_URL`, `GRAPHITI_OPENAI_API_KEY` | Knowledge-graph memory for AI agents (`docker compose --profile memory up -d`) |

Apps that use a key (WhatsApp, Telegram, Shopify, Razorpay and 30 more) work as soon as someone pastes their key in **Your apps**.

## Documentation

| Doc | What it covers |
|---|---|
| [Self-hosting](docs/self-hosting.md) | Production setup with Docker, HTTPS, backups, upgrades |
| [Architecture](docs/architecture.md) | How EstraFlow is built and how a run executes |
| [Connectors setup](docs/connectors-setup.md) | Developer apps and keys for every connector |
| [AI connectivity](docs/ai-connectivity.md) | MCP server, REST API, chat widget, AI models |
| [UX patterns](docs/ux.md) | How the interface works |
| [Testing apps](docs/testing/README.md) | Plain checklists to test each connector with a real account |
| [Changelog](CHANGELOG.md) | What changed in each version |

## Repository

| Path | What it is |
|---|---|
| `apps/web` | React app: canvas editor and Easy mode, home, activity, approvals, apps, settings |
| `apps/api` | Fastify API: accounts, automations, runs, connections, MCP server, REST API, triggers |
| `apps/worker` | Temporal worker: the interpreter, step executors, connectors, AI agents |
| `packages/core` | Shared step catalogue, help text, recipes, validation and API contract |
| `packages/backend` | Database, sign-in, encryption, app tokens, email |
| `Dockerfile`, `docker-compose.prod.yml`, `deploy/` | Production packaging |

```bash
npm run typecheck
npm test                          # Postgres must be running (npm run dev:infra)
```

## Licence

EstraFlow is free software under the [GNU AGPL-3.0](LICENSE). If you run a modified version as a service, you must share your changes under the same licence. A commercial licence for using EstraFlow without the AGPL obligations is available from Specmatics Technologies: team@specmatics.ai. Contributions need the [CLA](CLA.md); see [CONTRIBUTING.md](CONTRIBUTING.md). "EstraFlow" and the logo are trademarks: see [TRADEMARKS.md](TRADEMARKS.md). Security reports: [SECURITY.md](SECURITY.md).

© 2026 Specmatics Technologies Private Limited.
