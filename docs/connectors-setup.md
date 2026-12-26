# Connectors setup

How to create the developer apps EstraFlow needs for real connections, which redirect URIs to register, and which `.env` variables to fill.
Without these, every app still works with **simulated** accounts.

Console menus change from time to time. The names below are the ones in use in December 2026; older names are in brackets.

## 0. Before you start

- **`PUBLIC_URL`** is the address where the EstraFlow API is reachable (in development `http://localhost:8787`). Every OAuth app uses the redirect URI
  **`<PUBLIC_URL>/oauth/callback/<app>`**, for example `http://localhost:8787/oauth/callback/google`. In production use your real HTTPS address, for example `https://app.estraflow.com/oauth/callback/google`.
- **`BETTER_AUTH_URL`** is the address of the web app (in development `http://localhost:5173`). Google and Microsoft sign-in use **`<BETTER_AUTH_URL>/api/auth/callback/google`** and **`…/microsoft`**.
- Google and Microsoft use **one app each** for both sign-in and connectors, so they get two redirect URIs.
- **Webhooks** (Razorpay, Stripe, Typeform, Calendly, Meta) must reach `PUBLIC_URL` from the internet. In development, use a tunnel (for example `cloudflared tunnel --url http://localhost:8787`) and set `PUBLIC_URL` to the tunnel address while testing.
- After editing `.env`, restart the API and the worker. `GET /api/oauth/apps` shows which apps are set up (`configured: true`) and the exact redirect URI for each.
- Keep `CONNECTORS_MOCK_URL` empty outside development and tests.

| App | Kind | Redirect URI / webhook address | `.env` |
|---|---|---|---|
| Google (Sheets, Gmail, Calendar) | OAuth | `<PUBLIC_URL>/oauth/callback/google` and `<BETTER_AUTH_URL>/api/auth/callback/google` | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| Microsoft 365 | OAuth | `<PUBLIC_URL>/oauth/callback/microsoft` and `<BETTER_AUTH_URL>/api/auth/callback/microsoft` | `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_TENANT_ID=common` |
| Slack | OAuth | `<PUBLIC_URL>/oauth/callback/slack` | `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` |
| Notion | OAuth | `<PUBLIC_URL>/oauth/callback/notion` | `NOTION_CLIENT_ID`, `NOTION_CLIENT_SECRET` |
| HubSpot | OAuth | `<PUBLIC_URL>/oauth/callback/hubspot` | `HUBSPOT_CLIENT_ID`, `HUBSPOT_CLIENT_SECRET` |
| Zoho CRM | OAuth | `<PUBLIC_URL>/oauth/callback/zoho` | `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`, `ZOHO_ACCOUNTS_URL` |
| WhatsApp Business | API key (per workspace) | none | none |
| Airtable, Pipedrive | API key (per workspace) | none | none |
| Razorpay | Webhook secret (per workspace) | `<PUBLIC_URL>/hooks/razorpay/<workflowId>` | none |
| Stripe | Webhook secret (per workspace) | `<PUBLIC_URL>/hooks/stripe/<workflowId>` | none |
| Typeform | Webhook secret (per workspace) | `<PUBLIC_URL>/hooks/typeform/<workflowId>` | none |
| Calendly | Signing key (per workspace) | `<PUBLIC_URL>/hooks/calendly/<workflowId>` | none |
| Meta Lead Ads | App secret + verify token + Page token (per workspace) | `<PUBLIC_URL>/hooks/meta/<workflowId>` | none |

## 1. Google (sign-in, Sheets, Gmail send, Calendar)

1. Open **console.cloud.google.com**, click the project picker, then **New project**. Name it `EstraFlow` (one project for dev, one for production is best).
2. Go to **APIs & Services › Library** and enable: **Google Sheets API**, **Google Drive API**, **Gmail API**, **Google Calendar API**.
3. Go to **Google Auth Platform** (formerly **APIs & Services › OAuth consent screen**) and click **Get started**.
   1. **Branding** (App information): app name `EstraFlow`, user support email, logo, **App domain** links (home page, privacy policy, terms), **Authorised domains** (your production domain, e.g. `estraflow.com`), developer contact email.
   2. **Audience**: user type **External**. While the app is in **Testing**, add your team under **Test users** (only they can sign in, max 100).
   3. **Data access** (Scopes) › **Add or remove scopes**, add:
      - `openid`, `.../auth/userinfo.email` (sign-in and the account label)
      - `https://www.googleapis.com/auth/drive.file` — non-sensitive (Sheets read/append on files the user picks or EstraFlow created)
      - `https://www.googleapis.com/auth/gmail.send` — sensitive
      - `https://www.googleapis.com/auth/calendar.readonly` — sensitive
      - Do **not** add `gmail.readonly` until the CASA security assessment is planned (restricted scope; see docs/architecture.md 5.5).
4. Go to **Clients** (formerly **Credentials › Create credentials › OAuth client ID**) › **Create client**.
   1. Application type: **Web application**. Name: `EstraFlow web`.
   2. **Authorised JavaScript origins**: `http://localhost:5173` (dev) and your production web origin.
   3. **Authorised redirect URIs** — add all of:
      - `<BETTER_AUTH_URL>/api/auth/callback/google` (sign-in), e.g. `http://localhost:5173/api/auth/callback/google`
      - `<PUBLIC_URL>/oauth/callback/google` (connectors), e.g. `http://localhost:8787/oauth/callback/google`
   4. Click **Create** and copy the **Client ID** and **Client secret** into `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
5. Before launch: **Google Auth Platform › Audience › Publish app**, then **Verification centre** › submit for verification (privacy policy, a demo video showing each sensitive scope in use, domain ownership in Search Console). Expect a few weeks for sensitive scopes.

Notes: EstraFlow asks for `access_type=offline` and `prompt=consent` (so it always gets a refresh token) and `include_granted_scopes=true` (adding a permission later keeps the old ones). With `drive.file`, a spreadsheet must be picked in EstraFlow or pasted as a link; searching by name only finds files EstraFlow may open.

## 2. Microsoft 365 (sign-in, Outlook, Excel, Teams, OneDrive)

1. Open **entra.microsoft.com** › **Identity › Applications › App registrations** › **New registration**.
   1. Name: `EstraFlow`.
   2. **Supported account types**: **Accounts in any organizational directory (Any Microsoft Entra ID tenant – Multitenant) and personal Microsoft accounts**.
   3. **Redirect URI**: platform **Web**, value `<PUBLIC_URL>/oauth/callback/microsoft`. Click **Register**.
2. **Authentication** › under **Web** › **Add URI**: `<BETTER_AUTH_URL>/api/auth/callback/microsoft` (sign-in). Leave implicit grant off. Save.
3. **Certificates & secrets** › **Client secrets** › **New client secret** (24 months). Copy the **Value** (not the ID) into `MICROSOFT_CLIENT_SECRET`. Put a reminder in the calendar to rotate it.
4. **Overview**: copy **Application (client) ID** into `MICROSOFT_CLIENT_ID`. Keep `MICROSOFT_TENANT_ID=common`.
5. **API permissions** › **Add a permission** › **Microsoft Graph** › **Delegated permissions**, add:
   `openid`, `email`, `profile`, `offline_access`, `User.Read`, `Mail.Send`, `Mail.Read`, `Calendars.Read`, `Files.ReadWrite`, `ChannelMessage.Send`, `Team.ReadBasic.All`, `Channel.ReadBasic.All`.
   Do **not** click "Grant admin consent" for your own tenant unless you want to pre-approve it there; customers consent in their own tenants.
6. **Publisher verification** (needed so customers see a verified publisher, and so many tenants allow user consent at all):
   1. Join the **Microsoft AI Cloud Partner Program** and complete verification of your company to get a **Partner ID** (formerly MPN ID).
   2. In the app: **Branding & properties** › set **Publisher domain** to your verified domain (DNS or file check), then **Add Partner ID to verify publisher**.
7. Tenants that block user consent: send the admin consent link
   `https://login.microsoftonline.com/<customer-tenant-or-organizations>/adminconsent?client_id=<MICROSOFT_CLIENT_ID>&redirect_uri=<PUBLIC_URL>/oauth/callback/microsoft`.
   The EstraFlow UI shows the note from the Microsoft connector for this case.

## 3. Slack

1. Open **api.slack.com/apps** › **Create New App** › **From scratch**. Name `EstraFlow`, pick a development workspace.
2. **OAuth & Permissions**:
   1. **Redirect URLs** › **Add New Redirect URL**: `<PUBLIC_URL>/oauth/callback/slack` › **Save URLs**. (Slack requires HTTPS for distributed apps: use your production URL or a tunnel.)
   2. **Scopes › Bot Token Scopes**: `chat:write`, `channels:read`, `groups:read`.
3. **Basic Information › App Credentials**: copy **Client ID** and **Client Secret** into `SLACK_CLIENT_ID` and `SLACK_CLIENT_SECRET`. Under **Display Information** add the icon and description.
4. Optional: **OAuth & Permissions › Advanced token security via token rotation** › **Opt in**. EstraFlow refreshes rotating tokens automatically.
5. **Manage Distribution** › complete the checklist › **Activate Public Distribution** so other workspaces can install it. Submit to the Slack Marketplace later.

Users must invite the app to private channels (`/invite @EstraFlow`); EstraFlow shows that message when Slack answers `not_in_channel`.

## 4. Notion

1. Open **notion.so/profile/integrations** (formerly *My integrations*) › **New integration**.
2. Type **Public**. Name `EstraFlow`, associated workspace, logo, company name, website, privacy policy and terms URLs.
3. **Capabilities**: **Read content** (needed to find databases by name) and **Insert content**. User capabilities: **No user information**.
4. **OAuth domain & URIs** › **Redirect URIs**: `<PUBLIC_URL>/oauth/callback/notion`.
5. Save, then open **Configuration** (or **Secrets**) and copy **OAuth client ID** and **OAuth client secret** into `NOTION_CLIENT_ID` and `NOTION_CLIENT_SECRET`.

During sign-in the user picks which pages and databases to share. To add one later: in Notion open the database › **•••** › **Connections** › add EstraFlow.

## 5. HubSpot

1. Open **developers.hubspot.com** and create a free **developer account**.
2. **Apps** › **Create app** (public app). Fill **App info** (name, logo, description).
3. **Auth** tab:
   1. **Redirect URLs**: `<PUBLIC_URL>/oauth/callback/hubspot`.
   2. **Scopes** › **Add new scope**: `crm.objects.contacts.read`, `crm.objects.contacts.write` (required). `oauth` is added automatically.
4. Copy **Client ID** and **Client secret** from the **Auth** tab into `HUBSPOT_CLIENT_ID` and `HUBSPOT_CLIENT_SECRET`.
5. Test with a **developer test account** (Test accounts in the left menu). App Marketplace listing is optional and needs 3 active installs.

## 6. Zoho CRM

1. Open the API console for your data centre: **api-console.zoho.in** (India), `.com` (US), `.eu`, `.com.au`, `.jp`, `.ca`.
2. **Add Client** › **Server-based Applications**.
   1. Client name `EstraFlow`, homepage URL.
   2. **Authorized Redirect URIs**: `<PUBLIC_URL>/oauth/callback/zoho`.
   3. **Create**.
3. Copy **Client ID** and **Client Secret** into `ZOHO_CLIENT_ID` and `ZOHO_CLIENT_SECRET`. Set `ZOHO_ACCOUNTS_URL` to the accounts server of the console you used (default `https://accounts.zoho.in`).
4. **Settings** tab › enable **Multi-DC** so customers in other data centres can connect. EstraFlow uses the `accounts-server` the callback reports and the `api_domain` from the token response.

Scopes requested: `ZohoCRM.modules.leads.ALL` and `ZohoCRM.users.READ` (account label).

## 7. WhatsApp Business (Cloud API) — per workspace

Each customer connects their own number; nothing goes in `.env`.

1. **developers.facebook.com** › **My Apps** › **Create app** › use case **Other** › type **Business**. Link the customer's Business portfolio.
2. **Add product** › **WhatsApp** › **API Setup**: add and verify the business phone number. Copy the **Phone number ID**.
3. **business.facebook.com** › **Settings** › **Users › System users** › **Add** (Admin). **Assign assets**: the app (full control) and the WhatsApp account.
4. **Generate new token** for the system user, choose the app, permissions `whatsapp_business_messaging` and `whatsapp_business_management`, expiry **Never**.
5. In EstraFlow: **Connections › WhatsApp Business › Connect** and enter the **Phone number ID** and **Access token**. EstraFlow checks them with a read call.

Free-form text only works within 24 hours of the customer's last message; outside that window WhatsApp needs an approved template.

## 8. Airtable and Pipedrive — per workspace

- **Airtable**: **airtable.com/create/tokens** › **Create new token** › scopes `data.records:read`, `data.records:write`, `schema.bases:read` › **Access**: only the bases you need › copy the token into **Connections › Airtable**.
- **Pipedrive**: **Personal preferences › API** › copy **Your personal API token**. Optional: the company domain (the `yourco` in `yourco.pipedrive.com`).

## 9. Payment and form webhooks — per workflow

Publish the workflow first; its id is in the address bar (`/workflows/<workflowId>`). Choose the matching connection on the trigger step, holding the secret below. EstraFlow rejects events whose signature does not match.

**Razorpay**
1. **Dashboard › Account & Settings › Webhooks** (under *Website and app settings*) › **Add new webhook**.
2. **Webhook URL**: `<PUBLIC_URL>/hooks/razorpay/<workflowId>`. **Secret**: a long random string. **Active events**: the event the trigger uses (e.g. `payment.captured`). Save.
3. In EstraFlow: **Connections › Razorpay** › paste the same **Webhook secret** (Key ID and Key secret are optional).

**Stripe**
1. **Dashboard › Developers › Webhooks** (Workbench) › **Add destination** (Add endpoint) › **Webhook endpoint**.
2. **Endpoint URL**: `<PUBLIC_URL>/hooks/stripe/<workflowId>`. Select the events (e.g. `invoice.paid`). Create.
3. **Signing secret** › **Reveal** › copy the `whsec_…` value into **Connections › Stripe**. Optional: a **restricted key** with read access for the connection test.

**Typeform**: open the form › **Connect** › **Webhooks** › **Add a webhook** with `<PUBLIC_URL>/hooks/typeform/<workflowId>` › **Edit** › set a **Secret** › turn it on. Put the same secret in **Connections › Typeform**.

**Calendly** (Standard plan or higher): webhooks are created through the API. With a personal access token (**Integrations › API & Webhooks**), call
`POST https://api.calendly.com/webhook_subscriptions` with `{"url": "<PUBLIC_URL>/hooks/calendly/<workflowId>", "events": ["invitee.created","invitee.canceled"], "organization": "<org uri>", "scope": "organization", "signing_key": "<random string>"}`.
Put the same signing key in **Connections › Calendly**.

**Meta Lead Ads**
1. In your Meta app (**developers.facebook.com › My Apps**), add the **Webhooks** product. Choose **Page** › **Subscribe to this object**.
2. **Callback URL**: `<PUBLIC_URL>/hooks/meta/<workflowId>`. **Verify token**: any text you choose. Click **Verify and save**, then subscribe to the **leadgen** field.
3. **App settings › Basic** › copy the **App secret**.
4. Get a long-lived **Page access token** (system user token with `leads_retrieval`, `pages_show_list`, `pages_read_engagement`, `pages_manage_metadata`) and subscribe the app to the page (`POST /<page-id>/subscribed_apps?subscribed_fields=leadgen`).
5. In EstraFlow: **Connections › Meta Lead Ads** › enter **App secret**, **Verify token** and **Page access token**. Public use needs **App Review** for `leads_retrieval`.

## 10. Checking it works

1. Restart the API and worker. `GET /api/oauth/apps` lists each app with `configured: true` and its `redirectUri`.
2. In **Connections**, click **Connect** on the app; a tab opens with the provider's sign-in; after you approve it says "Connected — you can close this tab".
3. Click **Test** on the connection (`POST /api/connections/:id/test`).
4. If a refresh fails (the user removed access or changed their password), the connection becomes **revoked** with a clear message, and steps ask the user to reconnect.

## Group A

Telegram, Discord, Twilio, MSG91, Exotel, Freshsales, Zoho Bigin, Apollo, LeadSquared, Mailchimp, Brevo, Jotform, Tally, Cal.com, Freshdesk, Zendesk and Intercom all connect with an API key or token in **Your apps** (no server set-up, no client ids). Each key is checked with one cheap read-only call when it is saved. A plain test checklist per app is in `docs/testing/group-a.md`.

**Triggers need an internet address.** Set `PUBLIC_URL` to the https address of the API. Then, after the workflow is live, call `POST /api/connectors-a/setup/<workflowId>` (signed-in editor). It:
- **Telegram**: calls `setWebhook` for the bot with `<PUBLIC_URL>/hooks/telegram/<workflowId>` and a secret token (checked on every update in `X-Telegram-Bot-Api-Secret-Token`). One bot feeds one workflow.
- **Jotform**: adds `<PUBLIC_URL>/hooks/jotform/<workflowId>?key=…` to the form's webhooks (`POST /form/{id}/webhooks`). The `key` is a per-workflow secret derived from `SECRET_KEY`. The API key needs **Full Access**.
- **Tally**: returns `<PUBLIC_URL>/hooks/tally/<workflowId>` and the steps to paste it (Form › Integrations › Webhooks). Tally signs each response (`Tally-Signature`, base64 HMAC-SHA256) with the signing secret saved on the connection.
- **Cal.com**: returns `<PUBLIC_URL>/hooks/calcom/<workflowId>` and the steps (Settings › Developer › Webhooks). Cal.com signs with `X-Cal-Signature-256` (hex HMAC-SHA256) using the webhook secret saved on the connection. `PING` test events are accepted without starting a run.
- **Freshdesk**: returns a keyed address and the JSON body to paste into an automation rule (Admin › Workflows › Automations › Ticket creation › Trigger webhook).

Duplicate deliveries (same Telegram update id, Jotform submission id, Tally event id, Cal.com booking event, Freshdesk ticket id) start only one run.

**Zoho Bigin** uses a Zoho *Self Client* (api-console.zoho.com, or .in/.eu… for other data centres): the user pastes the client id, client secret and a fresh *Generate Code* code (scope `ZohoBigin.modules.ALL,ZohoBigin.users.READ`); EstraFlow swaps the code for a lasting refresh token when the connection is saved.

**Development**: with `CONNECTORS_MOCK_URL` set, every group-A call (including key checks and webhook set-up) goes to the mock server instead of the provider.

## Group B: project tools, shops and payments, databases

All of these connect with keys the customer pastes in **Connections** (each field has a "Where do I find this?" hint). Nothing goes in `.env`.
Every key is checked with one cheap call when it is saved.

| App | What the customer pastes | Trigger address (`<PUBLIC_URL>/hooks/…`) | How the webhook is added |
|---|---|---|---|
| Trello | API key + token (from a Power-Up's API key page); API secret for the trigger | `/hooks/trello/<workflowId>` | EstraFlow adds it (Trello first checks the address with a HEAD request) |
| Asana | Personal access token | `/hooks/asana/<workflowId>` | EstraFlow adds it; Asana's X-Hook-Secret handshake is answered within a 60-second window |
| ClickUp | API token (`pk_…`) | `/hooks/clickup/<workflowId>` | EstraFlow adds it and keeps the secret ClickUp returns |
| monday.com | API token | `/hooks/monday/<workflowId>?t=<token>` | EstraFlow adds it; the challenge is answered |
| Jira Cloud | Site, email, API token | `/hooks/jira/<workflowId>?t=<token>` | A Jira admin adds it (Settings › System › Webhooks, event Issue created) |
| GitHub | Fine-grained token (Issues, Pull requests, Webhooks: read and write) | `/hooks/github/<workflowId>` | EstraFlow adds it with a per-workflow secret |
| Shopify | Shop address + Admin API access token of a custom app (`read_orders`, `write_orders`, `write_discounts`); API secret key for the trigger | `/hooks/shopify/<workflowId>` | EstraFlow adds it (Admin GraphQL API 2026-10, topic ORDERS_CREATE) |
| WooCommerce | Store address (https) + Read/Write REST key and secret | `/hooks/woocommerce/<workflowId>` | EstraFlow adds it with a per-workflow secret |
| Shiprocket | API user email + password (Settings › API) | none | none (actions only) |
| Cashfree | App ID + secret key, test or live | `/hooks/cashfree/<workflowId>` | The customer adds it in the Cashfree dashboard (Developers › Webhooks) |
| PayPal | Client ID + secret, sandbox or live | `/hooks/paypal/<workflowId>` | EstraFlow adds it and keeps its webhook ID (or the customer pastes a webhook ID) |
| Supabase | Project URL + secret key | none | none |
| Postgres, MySQL | Connection address, or server/port/database/user/password, and SSL yes/no | none | none |

**Adding the webhook**: `POST /api/connectors-b/hooks/:workflowId` (editor) adds it in the app for the trigger on the workflow and its chosen account;
`GET` shows the address and whether it is added (for Jira and Cashfree it returns plain instructions instead); `DELETE` removes it.
The web app needs a "Connect" button on these triggers that calls it.

**Signatures**: Trello (HMAC-SHA1 over body + address with the API secret), Asana (X-Hook-Signature), ClickUp (X-Signature), GitHub (X-Hub-Signature-256),
Shopify (X-Shopify-Hmac-Sha256 with the API secret key), WooCommerce (X-WC-Webhook-Signature), Cashfree (x-webhook-signature over timestamp + body with the secret key),
PayPal (PayPal's verify-webhook-signature API). monday.com and Jira do not sign token-created webhooks, so their address carries a secret token.
Repeated deliveries start only one run.

**Databases**: queries only read data unless the step's "Allow changes" is Yes (Postgres: READ ONLY transaction through a cursor; MySQL: read-only session and
transaction), one statement per step, values passed separately ($1 / ?), 30-second time limit, at most 5,000 rows (200 by default). Hosts must resolve to
public addresses (checked once, then connected to by address) unless `ALLOW_PRIVATE_NETWORK=1`. SSL is on by default and encrypts the connection, but does
not check the server certificate (many hosted databases use their own certificate authority).

**Development**: with `CONNECTORS_MOCK_URL` set, every group-B call (key checks, actions, adding webhooks, PayPal's signature check) goes to the mock server,
and customer-hosted addresses (WooCommerce, Supabase) are not looked up.

## Group C: Google and Microsoft extras, Salesforce, accounting, Dropbox, Zoom

Every app here connects with one **Connect** sign-in. Until an app's client id and secret are in `.env`, it offers a demo account (nothing is sent).
Redirect URI for every app: `<PUBLIC_URL>/oauth/callback/<app>` (dev: `http://localhost:8787/oauth/callback/<app>`).
How to test each one, with ready recipes: `docs/testing/group-c.md`.

| App | Env vars | Redirect URI | Webhook URL | Review / approval |
|---|---|---|---|---|
| Google Forms, Docs, Contacts | `GOOGLE_*` (existing) | `…/oauth/callback/google` | none (Forms: use after a Schedule) | Sensitive scopes: Google verification |
| SharePoint lists, To Do, Microsoft Forms | `MICROSOFT_*` (existing) | `…/oauth/callback/microsoft` | none (Forms: use after a Schedule) | Some tenants need IT admin consent |
| Salesforce | `SALESFORCE_CLIENT_ID/SECRET`, `SALESFORCE_LOGIN_URL` | `…/oauth/callback/salesforce` | none | Org admin may need to allow the app |
| QuickBooks | `QUICKBOOKS_CLIENT_ID/SECRET`, `QUICKBOOKS_SANDBOX`, `QUICKBOOKS_WEBHOOK_VERIFIER` | `…/oauth/callback/quickbooks` | `<PUBLIC_URL>/hooks/quickbooks` | Intuit production review |
| Xero | `XERO_CLIENT_ID/SECRET`, `XERO_WEBHOOK_KEY` | `…/oauth/callback/xero` | `<PUBLIC_URL>/hooks/xero` | Xero App Store certification past 25 connections |
| Zoho Books | `ZOHO_BOOKS_CLIENT_ID/SECRET` (or reuse `ZOHO_*`), `ZOHO_ACCOUNTS_URL` | `…/oauth/callback/zohobooks` | none | none |
| Dropbox | `DROPBOX_CLIENT_ID/SECRET` | `…/oauth/callback/dropbox` | `<PUBLIC_URL>/hooks/dropbox` | Production approval past 500 users |
| Zoom | `ZOOM_CLIENT_ID/SECRET`, `ZOOM_WEBHOOK_SECRET_TOKEN` | `…/oauth/callback/zoom` | `<PUBLIC_URL>/hooks/zoom` | Zoom Marketplace review to publish |

QuickBooks, Xero, Dropbox and Zoom send **one** webhook address per developer app (not one per workflow). EstraFlow finds the live
workflows whose trigger uses a connection for that company, organisation or account, starts one run each, and ignores repeated deliveries.

### Google Forms, Docs and Contacts (existing Google app)

1. **console.cloud.google.com › APIs & Services › Library**: enable **Google Forms API**, **Google Docs API** and **People API** (Drive API is already on).
2. **Google Auth Platform › Data access › Add or remove scopes**, add (all *sensitive*, none restricted):
   - `https://www.googleapis.com/auth/forms.responses.readonly` and `…/auth/forms.body.readonly` — read answers and question titles
   - `https://www.googleapis.com/auth/documents` — read a template and fill a copy
   - `https://www.googleapis.com/auth/contacts` — create and look up contacts
3. These permissions are **not** asked for at the first Google sign-in. They are asked for only when a workflow uses one of these steps
   ("Google needs one more permission for this step"), with incremental consent, so the usual Connect screen stays short.
4. Verification: each sensitive scope needs a line in the verification request and a demo video showing the step in use. Until then, only
   **Test users** can connect. We deliberately avoid the restricted `drive` scope (it needs a yearly security assessment). Effect:
   "Create from template" makes a true copy when EstraFlow may open the template (`drive.file`); otherwise it reads the template with the
   Docs permission and rebuilds its text with headings, bold, italic, underline and links (tables become plain lines, images are not copied).

### SharePoint lists, To Do and Microsoft Forms (existing Microsoft app)

1. **entra.microsoft.com › App registrations › EstraFlow › API permissions › Add a permission › Microsoft Graph › Delegated**:
   add `Sites.ReadWrite.All` (SharePoint lists) and `Tasks.ReadWrite` (To Do). Microsoft Forms uses the existing `Files.ReadWrite`.
2. Both are asked for only when a workflow uses the step. `Sites.ReadWrite.All` (delegated) does not require admin consent by Microsoft's
   rules, but many companies only let IT approve apps; then the user sees the "Ask your IT admin" message and the admin link from section 2.
   We do not use `Sites.Selected`: it gives no access until an admin grants each site separately, which is too heavy for small teams.
   SharePoint lists need a work or school account; To Do also works with personal Microsoft accounts.
3. **Microsoft Forms has no public API.** The supported way: in Forms open **Responses › Open results in Excel**. For forms made in
   OneDrive for work or school, SharePoint, Excel for the web or Teams, that Excel file updates by itself. The
   "Microsoft Forms: get new responses" step reads that file's table after a **Schedule** trigger and remembers where it stopped.

### Salesforce

1. In Salesforce (a Developer Edition org is free): **Setup › Apps › External Client App Manager › New External Client App**
   (new Connected Apps are off by default since Spring '26; an existing Connected App also works).
2. Name `EstraFlow`, contact email. **Enable OAuth**. Callback URL `<PUBLIC_URL>/oauth/callback/salesforce`.
   OAuth scopes: **Manage user data via APIs (api)**, **Perform requests at any time (refresh_token, offline_access)**, **Access the identity URL service (id)**.
   Keep **Require Proof Key for Code Exchange (PKCE)** on. Leave "Require secret for Web Server Flow" on.
3. Save, then **Settings › OAuth Settings › Consumer Key and Secret**: copy into `SALESFORCE_CLIENT_ID` and `SALESFORCE_CLIENT_SECRET`.
4. **Policies**: Permitted users "All users may self-authorize" (or "Admin approved users are pre-authorized" plus a permission set).
   Refresh token policy "valid until revoked" is simplest.
5. Sandboxes: set `SALESFORCE_LOGIN_URL=https://test.salesforce.com` (or the sandbox My Domain URL). Salesforce gives no token expiry;
   EstraFlow refreshes when Salesforce refuses a token. API version used: v68.0 (Winter '27).

### QuickBooks Online

1. **developer.intuit.com › Dashboard › Create an app › QuickBooks Online and Payments**. Name `EstraFlow`, scope **Accounting**.
2. **Keys & credentials › Development** (sandbox): add redirect URI `<PUBLIC_URL>/oauth/callback/quickbooks`. Copy Client ID and Client Secret
   into `QUICKBOOKS_CLIENT_ID/SECRET` and set `QUICKBOOKS_SANDBOX=1`. A sandbox company is created for you under **Sandbox**.
3. **Webhooks** (Development): endpoint `<PUBLIC_URL>/hooks/quickbooks` (must be public HTTPS; use a tunnel in dev), tick **Invoice** and
   **Payment** (Create). Copy the **Verifier token** into `QUICKBOOKS_WEBHOOK_VERIFIER`. Both payload formats (CloudEvents and the older
   `eventNotifications`) are understood.
4. Production: complete the app assessment questionnaire, then use the **Production** keys (`QUICKBOOKS_SANDBOX` empty) and the
   production verifier token.
5. Intuit sends the company id (`realmId`) on the sign-in callback. EstraFlow saves it on the new connection and names the connection after
   the company. QuickBooks needs at least one product or service; invoices use the one named in the step, or the first service.

### Xero

1. **developer.xero.com › My Apps › New app**: integration type **Web app**, company URL, redirect URI `<PUBLIC_URL>/oauth/callback/xero`.
2. **Configuration**: **Generate a secret**. Copy Client id and secret into `XERO_CLIENT_ID/SECRET`.
3. Scopes requested (granular scopes, required for apps created after 2 March 2026): `openid profile email offline_access accounting.contacts accounting.invoices accounting.settings.read`.
4. **Webhooks**: delivery URL `<PUBLIC_URL>/hooks/xero`, events **Invoices** and **Contacts**. Copy the **Webhook key** into `XERO_WEBHOOK_KEY`,
   restart the API, then click **Send intent to receive** (EstraFlow answers 200 for correctly signed and 401 for wrongly signed requests).
5. On Connect, the user ticks one organisation; EstraFlow uses the one just chosen. Uncertified apps are limited to 25 connected organisations.

### Zoho Books

1. **api-console.zoho.in** (your data centre) › the existing **Server-based Applications** client (or a new one) ›
   add redirect URI `<PUBLIC_URL>/oauth/callback/zohobooks`. Leave `ZOHO_BOOKS_CLIENT_ID/SECRET` empty to reuse `ZOHO_CLIENT_ID/SECRET`.
2. Scopes asked: `ZohoBooks.settings.READ, ZohoBooks.contacts.CREATE, ZohoBooks.contacts.READ, ZohoBooks.invoices.CREATE, ZohoBooks.invoices.READ, ZohoBooks.customerpayments.CREATE`.
3. Data centre: set `ZOHO_ACCOUNTS_URL` to your accounts server (e.g. `https://accounts.zoho.in`). The API host comes from Zoho's answer
   (`api_domain`), and the default Zoho Books organisation is used. Users in a different data centre than `ZOHO_ACCOUNTS_URL` cannot connect yet (see the note in the group C report).

### Dropbox

1. **dropbox.com/developers/apps › Create app**: **Scoped access**, **Full Dropbox** (or App folder), name `EstraFlow…`.
2. **Settings**: Redirect URI `<PUBLIC_URL>/oauth/callback/dropbox`. Copy **App key** and **App secret** into `DROPBOX_CLIENT_ID/SECRET`.
3. **Permissions** tab, tick: `account_info.read`, `files.metadata.read`, `files.content.read`, `files.content.write`, `sharing.read`, `sharing.write`. **Submit**.
4. **Webhooks** (Settings): add `<PUBLIC_URL>/hooks/dropbox`. Dropbox checks it with `?challenge=`; notifications are signed with the app secret.
5. Development apps allow 500 users; **Apply for production** before that. EstraFlow asks for offline access (refresh tokens).

### Zoom

1. **marketplace.zoom.us › Develop › Build App › General App**, **User-managed**.
2. **Basic information › OAuth information**: redirect URL `<PUBLIC_URL>/oauth/callback/zoom`, add the same to the **OAuth allow list**.
   Copy Client ID and Client Secret into `ZOOM_CLIENT_ID/SECRET`.
3. **Scopes** (granular): `user:read:user`, `meeting:write:meeting`, `cloud_recording:read:list_recording_files`.
4. **Features › Access**: turn on **Event subscription**, URL `<PUBLIC_URL>/hooks/zoom`, events **Meeting › End meeting** and
   **Recording › All recordings have completed**. Copy the **Secret Token** into `ZOOM_WEBHOOK_SECRET_TOKEN`, restart the API, then **Validate**.
5. Recording events need a paid Zoom plan with cloud recording. The recording download token is never passed to workflows; the share link is.
