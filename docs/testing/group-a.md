# Testing the group A apps (plain checklist)

Seventeen apps that connect with a key: Telegram, Discord, Twilio, MSG91, Exotel, Freshsales, Zoho Bigin, Apollo, LeadSquared, Mailchimp, Brevo, Jotform, Tally, Cal.com, Freshdesk, Zendesk and Intercom.

**Before you start**
- Use a test account in each app, not your company's live one. Use your own phone number and email as the "customer".
- Every test below follows the same three steps: **1. Get the key**, **2. Connect it**, **3. Run a ready recipe**.
- **Connect it** always means: open **Your apps**, find the app, click **Connect**, paste the details, click **Save**. A green "works" message means the key is right. Every box has a **Where do I find this?** hint.
- **Run a ready recipe** in **Easy mode** (the switch next to the automation’s name): create a new automation, choose how it starts, then **Add a step** (every app is listed under Send, Notify, Save or Look up; type its name to search).
- For a recipe that starts with **Only when I press Run**, press **Run** and open the run to see what happened.
- **Recipes that start from another app** (Telegram, Jotform, Tally, Cal.com, Freshdesk) need EstraFlow to be on the internet (ask your admin for the EstraFlow address). Turn the automation **on**: EstraFlow connects the app itself, or shows a short note at the top of the automation with what to do in the other app.
- If something fails, the run shows a short plain message saying what to fix. Copy it into your test notes.

---

## Telegram
1. **Get the key**: in Telegram, open **@BotFather**, send `/newbot`, pick a name, and copy the token (looks like `123456789:ABC…`). Send any message to your new bot from your own Telegram, so it may write back to you.
2. **Connect it**: Your apps › Telegram › paste the **Bot token** › Save. You should see "The bot token works" and the bot's @name.
3. **Recipe A, send**: Start: *Only when I press Run* › Add a step › **Telegram: send message**. *Send to*: your chat ID (or a channel `@name` where the bot is an admin). *Message*: `Hello from EstraFlow`. Run.
   **You should see** the message from your bot within seconds. A wrong chat says "A person must message your bot first…".
   **Recipe B, receive** (needs the internet address): Start: **New Telegram message** › Add a step › **Telegram: send message** with *Send to* `{{telegram.chatId}}` and *Message* `You said: {{telegram.text}}`. Turn it on (EstraFlow connects your bot), then message your bot.
   **You should see** the bot echo your message, and a live run in Activity.

## Discord
1. **Get the key**: in Discord, open a test channel › ⚙ Edit channel › Integrations › Webhooks › New Webhook › **Copy Webhook URL**.
2. **Connect it**: Your apps › Discord › paste the **Channel webhook link** › Save ("The webhook works").
3. **Recipe**: *Only when I press Run* › **Discord: post message** › *Message* `Test from EstraFlow` › Run.
   **You should see** the message in the channel. Deleting the webhook in Discord and running again says "This Discord webhook no longer works".

## Twilio (SMS and WhatsApp)
1. **Get the key**: on the Twilio Console home page copy the **Account SID** and **Auth token**, and your Twilio phone number. For WhatsApp, open Messaging › Try it out › WhatsApp, note the sandbox number and send the join code from your phone. Trial accounts can only text numbers you verified.
2. **Connect it**: Your apps › Twilio › paste SID, token, phone number (and the WhatsApp sandbox number) › Save ("The Twilio account works").
3. **Recipe**: *Only when I press Run* › **Twilio: send SMS** › *To* your mobile with country code › *Message* `Your table is confirmed` › Run. Then change the step to **Twilio: send WhatsApp** and run again.
   **You should see** the SMS and the WhatsApp message on your phone, and a message ID in the run. An unverified number on a trial says "Twilio trial accounts can only text numbers you verified".

## MSG91 (India SMS)
1. **Get the key**: in MSG91, click your name › **Authkey** and copy it (turn off IP security for the test, or allow the server's address). Under SMS › Templates, copy the ID of an approved (DLT) template, for example `Hi ##var1##, your order is ready`.
2. **Connect it**: Your apps › MSG91 › paste the **Auth key** › Save ("The auth key works").
3. **Recipe**: *Only when I press Run* › **MSG91: send SMS** › *To* your Indian mobile › *Template ID* › *Template values* `{"var1": "Priya"}` › Run.
   **You should see** the SMS with "Priya" filled in. A wrong template says "MSG91 could not use template…".

## Exotel (India SMS)
1. **Get the key**: Exotel dashboard › Settings › **API Settings**: copy Account SID, API key, API token and note the subdomain (api.in.exotel.com = Mumbai). Note your approved Sender ID, your DLT entity ID and a DLT template ID with its exact text.
2. **Connect it**: Your apps › Exotel › fill the boxes (Region: leave empty for Mumbai) › Save ("The Exotel keys work").
3. **Recipe**: *Only when I press Run* › **Exotel: send SMS** › *To* your mobile › *Message* exactly the registered template text › *DLT template ID* › Run.
   **You should see** the SMS. If the text differs from the template, Exotel accepts it but the SMS fails later; check Exotel's SMS log.

## Freshsales
1. **Get the key**: in Freshsales, profile picture › Settings › **API Settings** › copy "Your API key". Note the address you open Freshsales at (yourco.myfreshworks.com).
2. **Connect it**: Your apps › Freshsales › address + API key › Save ("The API key works").
3. **Recipe**: *Someone fills a form* (EstraFlow form) › **Freshsales: create or update contact** › *Email* `{{form.submission.email}}`, *First name* `{{form.submission.name}}` › turn it on and fill the form once with your email, then again with the same email and a new name.
   **You should see** one contact (not two), updated the second time. The run shows a link to the contact.

## Zoho Bigin
1. **Get the key**: open **api-console.zoho.com** (use api-console.zoho.in if your Bigin address ends in .in) › Add Client › **Self Client** › copy Client ID and Client Secret. Open **Generate Code**, scope `ZohoBigin.modules.ALL,ZohoBigin.users.READ`, duration 10 minutes, and copy the code.
2. **Connect it** (within 10 minutes): Your apps › Zoho Bigin › Client ID, Client secret, the code in **Code (or refresh token)**, Data centre (`in`, `com`, `eu`…) › Save. You should see "Bigin is connected" and your Bigin email. EstraFlow keeps working after the code expires.
3. **Recipe**: *Only when I press Run* › **Zoho Bigin: create or update contact** (Last name `Rao`, Email `arjun@tealbay.example`) › **Zoho Bigin: create deal** (Deal name `Test deal`, Pipeline and Stage exactly as in Bigin, Contact email `arjun@tealbay.example`) › Run.
   **You should see** the contact and a deal linked to it in Bigin. A misspelt stage says "Bigin did not accept the value for Stage".

## Apollo
1. **Get the key**: Apollo › Settings › Integrations › **API** › Create new key (allow `people/match`, or make it a master key). Each lookup can use a credit.
2. **Connect it**: Your apps › Apollo › API key › Save ("The API key works").
3. **Recipe**: *Only when I press Run* › **Apollo: find person by email** › *Email* a public work email you are allowed to look up (for example your own) › Run.
   **You should see** name, job title, company and LinkedIn in the run, or `found: false` for an unknown email.

## LeadSquared
1. **Get the key**: LeadSquared › My Account › Settings › **API and Webhooks**: copy Access key, Secret key and the API host (like api-in21.leadsquared.com). Use an admin's keys.
2. **Connect it**: Your apps › LeadSquared › the three boxes › Save ("The keys work").
3. **Recipe**: *Someone fills a form* › **LeadSquared: create or update lead** › *Email* `{{form.submission.email}}`, *First name* `{{form.submission.name}}`, *Lead source* `Website` › turn it on and submit the form twice with the same email.
   **You should see** one lead in LeadSquared, updated the second time; the run shows the lead ID.

## Mailchimp
1. **Get the key**: Mailchimp › profile › Profile › Extras › **API keys** › Create a key (it ends with something like `-us21`). Note your audience name (Audience › All contacts).
2. **Connect it**: Your apps › Mailchimp › API key › Save ("The API key works" and your account name).
3. **Recipe**: *Only when I press Run* › **Mailchimp: add or update subscriber** (Audience: its name, Email: yours, Tags `Test`) › **Mailchimp: add or remove tag** (same audience and email, Tags `VIP`, Add) › Run.
   **You should see** yourself in the audience with tags Test and VIP. Pick *Pending* to get Mailchimp's confirmation email instead.

## Brevo
1. **Get the key**: Brevo › your name › **SMTP & API** › API keys › Generate (starts with `xkeysib-`). Note a list ID (Contacts › Lists) and a verified sender email (Senders, Domains & Dedicated IPs).
2. **Connect it**: Your apps › Brevo › API key, sender email and name › Save ("The API key works").
3. **Recipe**: *Only when I press Run* › **Brevo: add contact to list** (your email, List ID) › **Brevo: send email** (To: your email, Subject `Test`, Message `Hello from EstraFlow`) › Run.
   **You should see** yourself in the list and the email in your inbox. An unverified sender says "Brevo does not know the sender…".

## Jotform (needs the internet address)
1. **Get the key**: Jotform › avatar › Settings › **API** › Create New Key › permission **Full Access**. Open your test form; the long number at the end of its address is the form ID.
2. **Connect it**: Your apps › Jotform › API key (Region only for EU or HIPAA accounts) › Save ("The API key works").
3. **Recipe**: Start: **New Jotform submission** (Form ID) › Add a step › **Discord: post message** or **Telegram: send message** with `New request from {{submission.answers.name}}` › turn it on › submit the form.
   **You should see** a live run in Activity within seconds with the answers, and your message. In Jotform › Settings › Integrations › Webhooks the EstraFlow address is listed.

## Tally (needs the internet address)
1. **Get the key**: you make it yourself. Think of a long secret (for example 30 random letters).
2. **Connect it**: Your apps › Tally › paste the secret as **Signing secret** › Save.
3. **Recipe**: Start: **New Tally response** › Add a step › **Brevo: send email** or **Discord: post message** with `{{response.answers.Email}}` › turn it on › follow the note EstraFlow shows and its 3 steps in Tally (Endpoint URL + the same signing secret) › submit the form.
   **You should see** a live run with each answer under its question. If the secrets differ, Tally shows the delivery as failed (401).

## Cal.com
1. **Get the key**: Cal.com › Settings › Developer › **API keys** › Add (starts with `cal_`). For the trigger, also think of a webhook secret.
2. **Connect it**: Your apps › Cal.com › API key and/or webhook secret › Save ("The API key works").
3. **Recipe A**: *Only when I press Run* › **Cal.com: list bookings for a day** (Today) › Run. **You should see** today's meetings with guest names (cancelled ones are left out).
   **Recipe B** (needs the internet address): Start: **Booking on Cal.com** (created) › **Discord: post message** `New booking: {{booking.attendeeName}} at {{booking.startTime}}` › turn it on › follow its steps in Cal.com (Subscriber URL, tick Booking created, same secret; Cal.com's "Ping test" should say OK) › book a slot on your own page.
   **You should see** a live run with the guest's name and time.

## Freshdesk
1. **Get the key**: Freshdesk › profile picture › Profile settings › **View API key**. Note your address (yourco.freshdesk.com).
2. **Connect it**: Your apps › Freshdesk › address + API key › Save ("The API key works").
3. **Recipe A**: *Only when I press Run* › **Freshdesk: create ticket** (your email, Subject `Test ticket`, Description, Priority High) › **Freshdesk: add note** (Ticket number `{{ticket.ticketId}}`, Note `Checked`, Only agents) › Run.
   **You should see** the ticket with a private note; the run has a link to it.
   **Recipe B** (needs the internet address): Start: **New Freshdesk ticket** › **Discord: post message** `New ticket: {{ticket.subject}}` › turn it on › create the automation rule it describes (paste the address and the JSON) › email your support address.
   **You should see** a live run with the ticket number, subject and requester.

## Zendesk
1. **Get the key**: Admin Center › Apps and integrations › APIs › **Zendesk API** › turn on Token access › Add API token › copy it. Note your address and your sign-in email.
2. **Connect it**: Your apps › Zendesk › address, email, token › Save ("The API token works").
3. **Recipe**: *Only when I press Run* › **Zendesk: create ticket** (your email, Subject, Description) › **Zendesk: add comment** (Ticket number `{{ticket.ticketId}}`, Comment `Internal check`, Only agents) › Run.
   **You should see** the ticket with an internal note (yellow). A closed ticket says "Closed tickets cannot get new comments".

## Intercom
1. **Get the key**: Intercom › Settings › Integrations › **Developer Hub** › New app › Authentication › copy the **Access token**. Have a test contact with your email.
2. **Connect it**: Your apps › Intercom › Access token (Region only if your workspace is in the EU or Australia) › Save ("The access token works").
3. **Recipe**: *Only when I press Run* › **Intercom: find contact by email** (your email) › **Intercom: add note to contact** (same email, `Test note`) › **Intercom: send message** (same email, Email, Subject `Hello`, Message `Test`) › Run.
   **You should see** the contact's details in the run, a note on the contact, and the email (or in-app message) from your team. An unknown email says "Intercom has no contact with the email…".

---

### For developers: the same checks without real accounts
`CONNECTORS_MOCK_URL` sends every provider call to a local mock. Unit tests: `npx tsx --env-file=../../.env --test test/connectors/group-a/*.test.ts` (in apps/worker) and `npm test -w @estraflow/core`.
