# Testing the group C apps (plain checklist)

Google Forms, Google Docs, Google Contacts, SharePoint lists, Microsoft To Do, Microsoft Forms, Salesforce, QuickBooks, Xero, Zoho Books, Dropbox and Zoom.
All of them connect with one **Connect** button (a sign-in), not a key.

**Before you start**
- Your admin first sets up each app once (docs/connectors-setup.md, "Group C"). Until then the app offers a **demo account**: everything works but nothing is sent.
- Use test accounts: a Google test user, a Microsoft 365 developer tenant, a Salesforce Developer Edition org, a QuickBooks sandbox company,
  the Xero **Demo Company**, a Zoho Books trial organisation, a spare Dropbox account and a Zoom account. Use your own email as the "customer".
- Every test has three steps: **1. Connect**, **2. Check**, **3. Run a ready recipe** (Simple mode: new workflow › how it starts › Add a step).
- **Connect** means: Your apps › the app › **Connect** › sign in › **Allow**. The tab says "Connected — you can close this tab".
- **Check** means: Your apps › the connection › **Test**. It says "Connected as …".
- Google Forms, Docs and Contacts, and SharePoint and To Do, ask for one extra permission the first time a workflow uses them
  ("Google needs one more permission for this step"). Click **Reconnect**, then **Allow**.
- Recipes that start from another app (QuickBooks, Xero, Dropbox, Zoom) need EstraFlow on the internet (your admin's public address).
- If something fails, the run shows a short plain message and a fix button. Copy the message into your test notes.

---

## Google Forms
1. **Connect** Google. 2. **Check** it.
3. **Recipe**: Start: *Every hour* (Schedule) › **Google Forms: get new responses** › *Google Form*: the form's **edit** link ›
   **For each** `{{responses.responses}}` › **Gmail: send email** to yourself, *Subject* `New answer from {{loop.item.email}}`.
   Press **Run** once to test: **you should see** your latest answers (test runs do not move the bookmark).
   Go live, submit the form, wait for the hour (or run again): only the new answer comes through. Pasting the "fill in" link says to use the edit link.

## Google Docs (create from a template)
1. Make a Google Doc with `Dear {{name}}, your quote for {{company}} is ready.` 2. **Connect** Google.
3. **Recipe**: *Only when I press Run* › **Google Docs: create from template** › *Template* the doc's link, *New document name* `Quote for Kaveri Foods`,
   *Values* `name = Priya` and `company = Kaveri Foods` (one per line) › Run. **You should see** a new doc link; open it: the placeholders are filled.

## Google Contacts
1. **Connect** Google. 2. **Check** it.
3. **Recipe**: *Only when I press Run* › **Google Contacts: create contact** (*Name* `Test Person`, *Email* your email) ›
   **Google Contacts: find by email** with your email › Run. **You should see** the contact in contacts.google.com and `found: true`.

## SharePoint lists
1. In a SharePoint site create a list **Leads** with a column **Email**. **Connect** Microsoft 365 (a work account).
2. **Check** it.
3. **Recipe**: *Only when I press Run* › **SharePoint: add list item** (*Site* the site link, *List* `Leads`, *Columns* `{"Title": "Kaveri Foods", "Email": "you@yourco.example"}`) ›
   **SharePoint: find list items** (*Where column* `Title`, *Equals* `Kaveri Foods`) › Run. **You should see** the new item in the list, and the find step returns it.
   A wrong list name lists the lists that exist. If your company blocks new apps, you see "Ask your IT admin" with the approval link.

## Microsoft To Do
1. **Connect** Microsoft 365. 2. **Check** it.
3. **Recipe**: *Only when I press Run* › **Microsoft To Do: create task** (*Task* `Call Kaveri Foods`, *List* `Tasks`, *Due date* tomorrow as `2027-01-15`, *Importance* High) › Run.
   **You should see** the task in To Do with the due date and the star.

## Microsoft Forms
1. Make a form in **Forms** from OneDrive for work or school (or Excel for the web). Open **Responses › Open results in Excel** once. **Connect** Microsoft 365.
2. **Check** it.
3. **Recipe**: Start: *Every hour* › **Microsoft Forms: get new responses** (*The form's Excel file*: pick it) › **For each** `{{responses.responses}}` ›
   **Outlook: send email** to yourself. Press **Run**: **you should see** the latest answers. Live: only new answers since the last run.

## Salesforce
1. **Connect** Salesforce (a Developer Edition org). 2. **Check** it.
3. **Recipe**: *Only when I press Run* › **Salesforce: create or update lead** (*Email* your email, *Name* `Test Person`, *Company* `Kaveri Foods`) › Run twice.
   **You should see** one lead (the second run updates it: `created: false`), with a link to open it. Then **Salesforce: find record** (*Look in* Lead, *Where field* `Email`) finds it.

## QuickBooks
1. **Connect** QuickBooks and pick the sandbox company. The connection is named after the company.
2. **Check** it.
3. **Recipe A**: *Only when I press Run* › **QuickBooks: create customer** (*Name* `Test Customer`, *Email* your email) ›
   **QuickBooks: create invoice** (*Customer* `{{customer.email}}`, *What it is for* `Test work`, *Amount* `1000`) › Run.
   **You should see** the invoice in the sandbox company (link in the result).
   **Recipe B, trigger**: Start: **New invoice or payment (QuickBooks)** › **Slack: post message** `New invoice {{qbo.invoice.DocNumber}} for {{qbo.invoice.TotalAmt}}` › Go live.
   Create an invoice in QuickBooks: **you should see** a live run within a minute (Intuit batches events).

## Xero
1. **Connect** Xero and tick the **Demo Company**. 2. **Check** it.
3. **Recipe A**: *Only when I press Run* › **Xero: create contact** (*Name* `Test Customer`, *Email* your email) ›
   **Xero: create draft invoice** (*Contact* `{{contact.email}}`, *Amount* `1000`, *Account code* `200`) › Run. **You should see** a draft invoice in Xero.
   **Recipe B, trigger**: Start: **New invoice or contact (Xero)** › any step › Go live › create an invoice in Xero: **you should see** a live run.

## Zoho Books
1. **Connect** Zoho Books. The connection is named after your organisation. 2. **Check** it.
3. **Recipe**: *Only when I press Run* › **Zoho Books: create customer** › **Zoho Books: create invoice** (*Customer* `{{customer.email}}`, *Amount* `1000`) ›
   **Zoho Books: record payment** (*Invoice number* `{{invoice.number}}`, *Amount received* `1000`) › Run. **You should see** a paid invoice in Zoho Books.

## Dropbox
1. **Connect** Dropbox. 2. **Check** it.
3. **Recipe A**: *Only when I press Run* › **Dropbox: save file** (*Folder* `/EstraFlow`, *File name* `test.txt`, *Text* `Hello`) ›
   **Dropbox: get a share link** (*File or folder* `{{file.path}}`) › Run. **You should see** the file in Dropbox and a link that opens it.
   **Recipe B, trigger**: Start: **New file in folder (Dropbox)**, *Folder* `/Orders` › **Gmail: send email** `New file {{file.name}}` › Go live › drop a file into /Orders:
   **you should see** one live run per new file.

## Zoom
1. **Connect** Zoom. 2. **Check** it.
3. **Recipe A**: *Only when I press Run* › **Zoom: create meeting** (*Topic* `Test call`, *Starts at* `2027-01-12 15:00`) › **Gmail: send email** with `{{meeting.joinUrl}}` › Run.
   **You should see** the meeting in Zoom and the join link in your email.
   **Recipe B, trigger** (paid plan with cloud recording): Start: **Meeting ended or recording ready (Zoom)** › **Gmail: send email** `Recording: {{meeting.recordingLink}}` ›
   Go live › record a short meeting to the cloud. **You should see** a live run when Zoom finishes the recording.

---

## For developers: automated tests and a local end-to-end run
- Unit tests (mocked fetch, local mock OAuth server, every signature check):
  `cd apps/worker && npx tsx --env-file=../../.env --test test/connectors/group-c/*.test.ts` and `cd packages/core && npx tsx --test test/group-c.test.ts`.
- End to end without real accounts: run a mock provider server, start the API and worker with `CONNECTORS_MOCK_URL` pointing at it and fictional
  client ids, then call `POST /api/oauth/<app>/start` and `GET /oauth/callback/<app>?code=…&state=…` (QuickBooks also `&realmId=…`), run one workflow per
  step, and post signed webhooks (`intuit-signature`, `x-xero-signature`, `x-dropbox-signature`, `x-zm-signature`).
