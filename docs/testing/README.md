# Testing apps with real accounts

Plain checklists for trying each connector with a real (test) account. Every test is three steps: **get the key or sign in**, **connect it in Your apps**, **run a ready automation** and check the result in the app itself.

## Where to start

| If you have… | Start with | Time |
|---|---|---|
| A phone with Telegram | **Telegram** ([group A](group-a.md#telegram)): make a bot with @BotFather, paste its token, send yourself a message | 5 minutes |
| A Discord server | **Discord** ([group A](group-a.md)): paste a channel webhook link | 3 minutes |
| A Trello, Asana, ClickUp or GitHub account | Those apps ([group B](group-b.md)): paste a personal token, add a card, task or issue | 5 minutes each |
| A Shopify development store | **Shopify** ([group B](group-b.md)): custom app token; try the "Thank shop customers on WhatsApp" recipe | 15 minutes |
| A database (Supabase, Postgres, MySQL) | [group B](group-b.md): read rows (read-only by default) | 5 minutes |
| A Google or Microsoft account | Gmail, Sheets, Outlook, Excel, Teams ([connectors setup](../connectors-setup.md)), then Forms, Docs, Contacts, SharePoint, To Do ([group C](group-c.md)) | Needs the developer app first |
| Salesforce, QuickBooks, Xero, Zoho Books, Dropbox, Zoom | [group C](group-c.md) | Needs each developer app first |

## The checklists

- [Group A](group-a.md): Telegram, Discord, Twilio, MSG91, Exotel, Freshsales, Zoho Bigin, Apollo, LeadSquared, Mailchimp, Brevo, Jotform, Tally, Cal.com, Freshdesk, Zendesk, Intercom.
- [Group B](group-b.md): Trello, Asana, ClickUp, monday.com, Jira, GitHub, Shopify, WooCommerce, Shiprocket, Cashfree, PayPal, Supabase, Postgres, MySQL.
- [Group C](group-c.md): Google Forms, Docs and Contacts; SharePoint lists, To Do and Microsoft Forms; Salesforce, QuickBooks, Xero, Zoho Books, Dropbox, Zoom.

## Good to know

- **Use test accounts**, and your own phone number and email as the "customer".
- **Try it first.** "Try it" shows what would be sent without sending anything, and checks the account and its permissions.
- **Apps that start an automation** (a Shopify order, a Telegram message, a Trello card…) need EstraFlow to be reachable from the internet (`PUBLIC_URL`). On your own computer, use a tunnel such as `cloudflared tunnel --url http://localhost:5173` and set `PUBLIC_URL` to the address it prints.
- **If something fails**, the activity shows one plain sentence and a fix button. Note the sentence in your test notes.
