# Testing the group B apps (no technical knowledge needed)

Apps: Trello, Asana, ClickUp, monday.com, Jira, GitHub, Shopify, WooCommerce, Shiprocket, Cashfree, PayPal, Supabase, Postgres, MySQL.

**Before you start**
- Use a test account in each app (a free trial, a sandbox or a test store). Never use real customers or real money.
- Every app is tested the same way: **1. get the key → 2. connect it → 3. run a ready recipe**.
- To connect: open **Your apps**, find the app, paste what it asks for and press **Save**. Each box has a
  **"Where do I find this?"** hint. A green tick means the key works. If you see a red message, read it: it says what to fix.
- Ready recipes use **Easy mode** (the switch next to the automation’s name): **New automation › When:** *Only when I press Run* **› Then:** pick the step named in the recipe,
  fill the boxes shown, then press **Run**. You should see a green "Done" line, and the change in the app itself.
- Recipes that start from the app ("When a card is moved…") need EstraFlow to be reachable from the internet. Ask the developer which
  address to use. Then **turn the automation on**: EstraFlow adds the webhook in the app itself (for Jira and Cashfree it shows the address and what to do there).

---

## Trello
1. **Key**: go to trello.com/power-ups/admin › **New** (any name) › **API key**. Copy the **API key**, click the **Token** link, allow, copy the
   **token**. For automations that start from Trello, also copy the **Secret**.
2. **Connect**: Your apps › Trello. Paste the key, token (and secret). You should see your Trello name.
3. **Recipe**: Then: **Trello: add a card**. Board: paste the board's address from your browser. List name: `To do`. Card title: `Test from EstraFlow`.
   Press Run. **You should see** a new card at the bottom of "To do".
   *Also try*: **Trello: move a card** (paste the card's address, list `Done`): the card moves.
   *Starts from Trello*: When **Card created or moved (Trello)**, Then **Email from EstraFlow** to yourself. Move a card: you get the email within a minute.

## Asana
1. **Key**: open app.asana.com/0/my-apps › **Create new token**, copy it.
2. **Connect**: Your apps › Asana. Paste the token. You should see your Asana email.
3. **Recipe**: Then: **Asana: create a task**. Project: paste the project's address. Task name: `Test from EstraFlow`. Due date: tomorrow.
   **You should see** the task in the project, due tomorrow. *Also try* **Asana: add a comment** on that task (paste the task's address).
   *Starts from Asana*: When **New task (Asana)**: add a task to the project by hand; the automation runs.

## ClickUp
1. **Key**: in ClickUp click your avatar › **Settings › Apps** › **Generate** under API token (starts with `pk_`).
2. **Connect**: Your apps › ClickUp. Paste the token. You should see your ClickUp email.
3. **Recipe**: Then: **ClickUp: create a task**. List: paste the list's address. Task name: `Test from EstraFlow`. Priority: High.
   **You should see** the task in the list with a high (orange) flag.
   *Starts from ClickUp*: When **Task created or updated (ClickUp)**: create a task in that list; the automation runs.

## monday.com
1. **Key**: click your avatar › **Developers › My access tokens › Show**, copy.
2. **Connect**: Your apps › monday.com. Paste the token. You should see your email.
3. **Recipe**: Then: **monday.com: add an item**. Board: paste the board's address. Item name: `Test from EstraFlow`. Leave column values as `{}`.
   **You should see** the item in the top group. *Also try* **monday.com: update columns** with the item's number and `{"status": "Done"}`
   (use your status column's ID, shown when you click the column header › Column settings).
   *Starts from monday.com*: When **New item (monday.com)**: add an item by hand; the automation runs.

## Jira
1. **Key**: go to id.atlassian.com › **Security › Create and manage API tokens › Create API token**, copy it.
2. **Connect**: Your apps › Jira. Jira address (like `yourteam.atlassian.net`), your email, the token. You should see your email.
3. **Recipe**: Then: **Jira: create an issue**. Project key: the letters before issue numbers (like `OPS`). Issue type: `Task`. Summary: `Test from EstraFlow`.
   **You should see** a new issue (the step shows its key, like OPS-43). *Also try* **Jira: add a comment** and **Jira: change status** to `Done`.
   *Starts from Jira*: a Jira admin pastes the address EstraFlow shows into **Jira settings › System › Webhooks** (event: Issue created).

## GitHub
1. **Key**: GitHub › **Settings › Developer settings › Fine-grained tokens › Generate new token**. Pick one test repository. Allow
   **Issues**, **Pull requests** and **Webhooks**: Read and write. Copy the token.
2. **Connect**: Your apps › GitHub. Paste it. You should see your GitHub user name.
3. **Recipe**: Then: **GitHub: create an issue**. Repository: `your-name/your-repo`. Title: `Test from EstraFlow`. Labels: `test` (optional).
   **You should see** the issue on GitHub. *Also try* **GitHub: comment on an issue or pull request** with that number.
   *Starts from GitHub*: When **New issue, pull request or push**: open an issue in the repository; the automation runs.

## Shopify
1. **Key**: in your test shop's admin › **Settings › Apps › Develop apps › Create an app**. Under Admin API, allow `read_orders`, `write_orders`,
   `write_discounts`. **Install**, then reveal the **Admin API access token** (starts with `shpat_`). For automations that start from Shopify,
   also copy the **API secret key** (API credentials tab).
2. **Connect**: Your apps › Shopify. Shop address (like `your-shop.myshopify.com`), token (and secret). You should see your shop's name.
3. **Recipe**: Then: **Shopify: create a discount code**. Code: `TEST10`, Percent off, 10, valid 7 days. **You should see** TEST10 in Shopify › Discounts.
   *Also try* **Shopify: get an order** with `#1001` (any order number from the last 60 days) and **add a note or tags** to it.
   *Starts from Shopify*: When **New order (Shopify)**: place a test order (Bogus Gateway); the automation runs.

## WooCommerce
1. **Key**: WordPress › **WooCommerce › Settings › Advanced › REST API › Add key**, permissions **Read/Write**. Copy the consumer key (`ck_…`) and secret (`cs_…`).
2. **Connect**: Your apps › WooCommerce. Store address (must start with `https://`), key and secret. You should see your store's address.
3. **Recipe**: Then: **WooCommerce: update order status**. Order number: a test order. New status: `completed`. Note: `Test from EstraFlow`.
   **You should see** the order marked Completed with the private note.
   *Starts from WooCommerce*: When **New order (WooCommerce)**: place a test order; the automation runs.

## Shiprocket
1. **Key**: Shiprocket › **Settings › API › Configure › Create an API user** (use a different email from your own login). Note its email and password.
2. **Connect**: Your apps › Shiprocket. Paste the API user's email and password. You should see "Signed in to Shiprocket".
3. **Recipe**: Then: **Shiprocket: create a shipment**. Fill a made-up customer (10-digit phone, 6-digit PIN code), keep the sample item,
   weight 0.5, size 20x15x10, pickup location as named in Shiprocket. **You should see** a new order under Shiprocket › Orders (no courier is booked).
   Cancel it afterwards. *Also try* **Shiprocket: track a shipment** with a tracking number (AWB) from your account.

## Cashfree
1. **Key**: Cashfree **test** dashboard › **Developers › API keys**. Copy the App ID and Secret key.
2. **Connect**: Your apps › Cashfree. Paste both and type `test`. You should see "The keys work (test mode)".
3. **Recipe**: Then: **Cashfree: create a payment link**. Amount `10`, What it is for `Test`, a made-up phone. **You should see** a link
   (`linkUrl`) that opens Cashfree's test payment page.
   *Starts from Cashfree*: add the address EstraFlow shows under **Developers › Webhooks** (Payment success). Pay a test link; the automation runs.

## PayPal
1. **Key**: developer.paypal.com › **Apps & Credentials** (Sandbox) › your app. Copy the Client ID and Secret.
2. **Connect**: Your apps › PayPal. Paste both and type `sandbox`. You should see "The keys work (sandbox)".
3. **Recipe**: Then: **PayPal: create an invoice**. Customer email: a sandbox buyer's email. What it is for: `Test`. Amount `5`, currency `USD`, Send it now: Yes.
   **You should see** status SENT and a pay link; the invoice appears in the sandbox business account.
   *Starts from PayPal*: When **Payment received (PayPal)**: pay the invoice as the sandbox buyer; the automation runs.

## Supabase
1. **Key**: Supabase › **Project Settings › Data API** (Project URL) and **API Keys** (secret key `sb_secret_…`).
2. **Connect**: Your apps › Supabase. Paste both. You should see your project's address.
3. **Recipe**: make a table `leads` with columns `name` and `email` (Table editor). Then: **Supabase: add a row**, Table `leads`,
   Row `{"name": "Test", "email": "test@example.com"}`. **You should see** the row in the table. *Also try* **find rows** (column `email`) and
   **update rows** (set `{"name": "Changed"}`).

## Postgres
1. **Key**: from your database host, the connection address (like `postgres://user:password@host:5432/db`). Best: a user that can only reach test tables.
2. **Connect**: Your apps › Postgres. Paste the address (or fill the boxes). You should see "Connected to the database".
3. **Recipe**: Then: **Postgres: run a query**. Query `select now() as time`, Allow changes: No. **You should see** one row with the time.
   *Also try* **Postgres: add a row** into a test table. *Safety check*: run `delete from your_table` with Allow changes: No.
   **You should see** a red message asking you to allow changes, and nothing is deleted.

## MySQL
1. **Key**: from your host, the server address, port (usually 3306), database, user and password.
2. **Connect**: Your apps › MySQL. You should see "Reached the MySQL server" (the password is checked on the first run).
3. **Recipe**: Then: **MySQL: run a query**. Query `select now() as time`. **You should see** one row. *Also try* **MySQL: add a row** and the same
   safety check as Postgres.

---

**If something goes wrong**: the red message under the step says what to fix (for example "Could not find that Trello board"). Copy it to the developer
together with the app name and the time. Private or office-network database addresses are refused on purpose.
