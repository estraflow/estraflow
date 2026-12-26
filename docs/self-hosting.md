# Self-hosting EstraFlow

Run EstraFlow on your own server with Docker Compose. One machine with 2 CPUs and 4 GB of memory is enough for a small team; add the optional agent memory and you want 8 GB.

## What runs

| Container | Purpose |
|---|---|
| `web` | The app (static files) behind nginx, which also forwards API paths to `api`. Listens on port 8080 |
| `api` | Accounts, automations, runs, connections, triggers, MCP server and REST API |
| `worker` | Runs automations (Temporal worker) |
| `postgres` | All EstraFlow data, and Temporal's own tables |
| `temporal` | Durable execution: retries, timers, schedules, approvals that wait for days |
| `caddy` (optional, `--profile https`) | HTTPS with automatic certificates |
| `neo4j`, `graphiti` (optional, `--profile memory`) | Knowledge-graph memory for AI agents |

## 1. Prepare

You need Docker with Compose, a domain name pointing at the server (for HTTPS and for apps to reach your webhooks), and the repository:

```bash
git clone https://github.com/estraflow/estraflow.git && cd estraflow
cp .env.production.example .env.production
```

Fill in `.env.production`:

| Setting | Value |
|---|---|
| `PUBLIC_URL` | The address people use, e.g. `https://flow.example.com`. Sign-in links, webhook and form addresses are built from it |
| `SECRET_KEY` | `openssl rand -hex 32`. Encrypts app tokens and keys. **Back it up**: changing it breaks every saved connection |
| `BETTER_AUTH_SECRET` | `openssl rand -hex 32`. Signs sign-in sessions |
| `POSTGRES_PASSWORD` | A strong password |
| `DOMAIN` | Your domain, if you use the bundled Caddy for HTTPS |
| `SMTP_URL`, `MAIL_FROM` | Your email provider (needed for sign-up confirmation, password reset and approval emails) |

EstraFlow refuses to start in production with missing or development secrets.

## 2. Start

With the bundled HTTPS (Caddy gets a certificate for `DOMAIN` automatically; ports 80 and 443 must be open):

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production --profile https up -d --build
```

Behind your own load balancer or reverse proxy instead: start without `--profile https` and send traffic to port 8080 (change it with `WEB_PORT`). Forward `X-Forwarded-Proto` and do not buffer responses (the MCP server and chat stream).

Check it is healthy:

```bash
curl https://flow.example.com/api/health      # {"ok":true,"db":true,"temporal":true}
```

Open the address and create the first account.

## 3. Connect apps

- **Apps that use a key** (WhatsApp, Telegram, Shopify, Razorpay and more) need nothing on the server: users paste their keys in **Your apps**.
- **Apps with "Sign in with…"** (Google, Microsoft 365, Slack, Notion, HubSpot, Zoho, Salesforce, QuickBooks, Xero, Dropbox, Zoom) need a developer app each. Create it as described in [connectors-setup.md](connectors-setup.md) with the redirect address `<PUBLIC_URL>/oauth/callback/<app>`, put its client ID and secret in `.env.production`, and restart:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production up -d
```

- **Triggers from other apps** (Shopify orders, Telegram messages, Trello cards…) need `PUBLIC_URL` to be reachable from the internet. EstraFlow registers the webhook with the app when an automation is turned on.

## 4. AI

Each workspace adds its own AI key in **Settings → AI** (Claude, OpenAI, Gemini or any OpenAI-compatible service, including a local model). To give every workspace a default Claude key, set `ANTHROPIC_API_KEY`.

For agent memory as a knowledge graph, set `GRAPHITI_OPENAI_API_KEY` and `NEO4J_PASSWORD`, and add `--profile memory`. Without it, agents use the built-in memory in PostgreSQL.

## Backups

Everything is in PostgreSQL. Back up the database and your `.env.production` (above all `SECRET_KEY`):

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production exec -T postgres \
  pg_dump -U estraflow -Fc estraflow > estraflow-$(date +%F).dump
```

Restore into an empty database with `pg_restore -U estraflow -d estraflow --clean`. Schedule the dump daily and keep copies off the server.

## Upgrading

```bash
git pull
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
```

Database changes are applied automatically when the API starts. Read [CHANGELOG.md](../CHANGELOG.md) before upgrading across versions. Runs in progress continue after the upgrade, because Temporal keeps their state.

## Scaling and managed services

- Run more `worker` containers to run more automations at once; run more `api` containers behind a load balancer for more traffic.
- For larger deployments use a managed PostgreSQL and [Temporal Cloud](https://temporal.io/cloud): point `DATABASE_URL` and `TEMPORAL_ADDRESS` at them and remove the `postgres` and `temporal` services.

## Security checklist

- Serve EstraFlow only over HTTPS.
- Keep `SECRET_KEY`, `BETTER_AUTH_SECRET` and the database password in a secret manager or a file only root can read.
- Keep PostgreSQL, Temporal, Neo4j and Graphiti off the public internet (the compose file does not publish their ports).
- The **Code** step runs JavaScript in a separate context with a time limit, which is not a full sandbox. In a deployment shared by organisations that do not trust each other, allow it only for trusted editors.
- Turn on two-step login for owners and admins.
- See [SECURITY.md](../SECURITY.md) for reporting vulnerabilities.
