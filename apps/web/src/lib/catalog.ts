import { CONNECTORS, STEPS } from '@estraflow/core';
/** UI-only data for the Connections modal: planned connectors (not yet built) and the
 *  form fields for API-token connectors. The step catalogue itself lives in @estraflow/core. */

/** Connectors that are not built yet. Shown only as "Coming soon". */
export interface PlannedConnector { cat: string; name: string; glyph: string; color: string }

const RAW: [string, string, string, string][] = [
    ['Google','Google Drive','GD','#1A73E8'],['Google','Google Forms','GF','#7248B9'],['Google','Google Docs','GD','#1A73E8'],['Google','Google Contacts','GC','#1A73E8'],['Google','Gmail (read inbox)','GM','#D93025'],
    ['Microsoft 365','SharePoint lists','SP','#036C70'],['Microsoft 365','Microsoft To Do','TD','#2564CF'],['Microsoft 365','Microsoft Forms','MF','#008272'],['Microsoft 365','Dynamics 365','DY','#002050'],
    ['Messaging','Telegram','TG','#229ED9'],['Messaging','SMS (MSG91)','SM','#2C6BED'],['Messaging','SMS and voice (Exotel)','EX','#1A66C9'],['Messaging','Twilio','TW','#F22F46'],['Messaging','Discord','DC','#5865F2'],['Messaging','Gmail and Outlook shared inboxes','IN','#5B6478'],
    ['CRM and sales','Pipedrive','PD','#1A1A1A'],['CRM and sales','Salesforce','SF','#00A1E0'],['CRM and sales','Freshsales','FS','#F26722'],['CRM and sales','Zoho Bigin','BG','#E42527'],['CRM and sales','Apollo','AP','#2A2A2A'],['CRM and sales','LeadSquared','LS','#1D4ED8'],['CRM and sales','Close','CL','#2B2B2B'],
    ['Marketing','Meta Lead Ads (Facebook, Instagram)','ME','#0866FF'],['Marketing','Mailchimp','MC','#C8A100'],['Marketing','Brevo','BR','#0B996E'],['Marketing','LinkedIn (pages, lead forms)','IN','#0A66C2'],['Marketing','Google Ads leads','GA','#1A73E8'],['Marketing','Instagram posting','IG','#C13584'],['Marketing','YouTube','YT','#FF0000'],['Marketing','Buffer','BF','#2C4BFF'],['Marketing','Canva','CV','#00C4CC'],
    ['Forms and scheduling','Typeform','TF','#262627'],['Forms and scheduling','Calendly','CY','#006BFF'],['Forms and scheduling','Jotform','JF','#FF6100'],['Forms and scheduling','Tally forms','TL','#1F1F1F'],['Forms and scheduling','Cal.com','CA','#292929'],
    ['Payments and finance','Zoho Books','ZB','#E42527'],['Payments and finance','QuickBooks','QB','#2CA01C'],['Payments and finance','Xero','XE','#13B5EA'],['Payments and finance','Cashfree','CF','#4F46E5'],['Payments and finance','PayPal','PP','#003087'],['Payments and finance','Tally (desktop agent)','TY','#2E3192'],['Payments and finance','Chargebee','CB','#FF7846'],
    ['Work and docs','Airtable','AT','#18BFFF'],['Work and docs','Trello','TR','#0C66E4'],['Work and docs','Asana','AS','#F06A6A'],['Work and docs','ClickUp','CU','#7B68EE'],['Work and docs','monday.com','MO','#FF3D57'],['Work and docs','Jira','JI','#0C66E4'],['Work and docs','Confluence','CO','#0C66E4'],['Work and docs','Dropbox','DB','#0061FE'],['Work and docs','Box','BX','#0061D5'],['Work and docs','Coda','CD','#EE5A29'],
    ['Support','Freshdesk','FD','#25C16F'],['Support','Zendesk','ZD','#03363D'],['Support','Intercom','IC','#1F8DED'],['Support','Gorgias','GG','#161616'],
    ['Commerce','Shopify','SH','#5E8E3E'],['Commerce','WooCommerce','WC','#7F54B3'],['Commerce','Shiprocket','SR','#6C3CE1'],['Commerce','Amazon Seller','AZ','#FF9900'],
    ['Meetings','Zoom','ZM','#0B5CFF'],['Meetings','Google Meet recordings','MT','#00897B'],['Meetings','Microsoft Teams meetings','TM','#5B5FC7'],['Meetings','Fireflies','FF','#E8457C'],
    ['Data and developer','Postgres','PG','#336791'],['Data and developer','MySQL','MY','#00758F'],['Data and developer','Supabase','SB','#3ECF8E'],['Data and developer','GitHub','GH','#24292F'],['Data and developer','BigQuery','BQ','#4285F4'],['Data and developer','Snowflake','SN','#29B5E8'],
    ['AI models','Anthropic (Claude), own key','AN','#C96442'],['AI models','OpenAI, own key','OA','#10A37F'],['AI models','Google Gemini, own key','GE','#4285F4'],['AI models','Perplexity','PX','#1F8A8A'],
];
/** Already available as steps or in Settings, so never listed as coming soon. */
/** A planned app is built once the catalogue has a connector or steps for it (so "Coming soon" never lists a working app). */
const APP_NAMES = new Set([
  ...Object.values(CONNECTORS).map(C => C.name.toLowerCase()),
  ...Object.values(STEPS).map(T => T.label.split(':')[0].replace(/\s*\(.*\)$/, '').trim().toLowerCase()),
  ...Object.values(STEPS).filter(T => T.trigger).map(T => (T.label.match(/\(([^)]+)\)$/)?.[1] ?? '').toLowerCase()),
]);
const STILL_PLANNED = new Set(['Tally (desktop agent)', 'Gmail (read inbox)', 'Gmail and Outlook shared inboxes', 'Microsoft Teams meetings', 'Google Meet recordings']);
const isBuilt = (name: string) => {
  if (STILL_PLANNED.has(name)) return false;
  const base = name.replace(/\s*\(.*\)$/, '').trim(), inner = name.match(/\(([^)]+)\)/)?.[1] ?? '';
  return [name, base, inner, base.replace(/\s+(lists|forms)$/i, ''), name.replace(/,? own key$/, '')].some(x => x && APP_NAMES.has(x.toLowerCase()))
    || /own key$/.test(name) && /anthropic|openai|gemini/i.test(name);
};
export const PLANNED: PlannedConnector[] = RAW.filter(([, name]) => !isBuilt(name)).map(([cat, name, glyph, color]) => ({ cat, name, glyph, color }));

export interface TokenField { k: string; l: string; secret?: boolean }
/** Fields shown when connecting an API-token app. The values are sent once to the API, stored encrypted, and never shown again. */
export const TOKEN_FIELDS: Record<string, TokenField[]> = {
  razorpay: [{ k: 'keyid', l: 'Key ID' }, { k: 'secret', l: 'Key secret', secret: true }],
  stripe: [{ k: 'account', l: 'Account name' }, { k: 'key', l: 'Restricted API key', secret: true }],
  whatsapp: [{ k: 'phone', l: 'Phone number ID' }, { k: 'token', l: 'Access token', secret: true }],
  estrahq: [{ k: 'workspace', l: 'Workspace URL' }, { k: 'token', l: 'API token', secret: true }],
};

/** Sample account names for demo accounts (used when real sign-in for an app is not set up). */
export const SAMPLE_ACCOUNT: Record<string, string> = {
  google: 'you@yourcompany.example', microsoft: 'you@yourcompany.example', zoho: 'you@yourcompany.example',
  slack: 'YourCompany workspace', hubspot: 'YourCompany portal', notion: 'YourCompany workspace',
};

/** One plain sentence per app: what EstraFlow can do with it. Shown on the Connections screen and in step settings. */
const APP_BLURB: Record<string, string> = {
  google: 'Send emails for you · Read and add rows in your Google Sheets · See your calendar · Save files to your Drive',
  slack: 'Post messages in your channels',
  hubspot: 'Add and update your contacts',
  zoho: 'Add and update leads in Zoho CRM',
  notion: 'Add pages to the databases you share',
  whatsapp: 'Send WhatsApp messages from your business number',
  razorpay: 'Start a workflow when a payment comes in',
  stripe: 'Start a workflow when a payment comes in',
  estrahq: 'Look up what your company knows about a customer',
  airtable: 'Find and add records in your bases',
  pipedrive: 'Add people and deals',
  typeform: 'Start a workflow when someone fills in your form',
  calendly: 'Start a workflow when someone books or cancels a meeting',
  metaleads: 'Start a workflow when a new Facebook or Instagram lead comes in',
};
export function appBlurb(app: string, scopes: Record<string, string> | undefined): string {
  return APP_BLURB[app] ?? Object.values(scopes ?? {}).join(' · ');
}

/** Friendly labels and "where do I find this?" hints for API-key apps, keyed by app then field. */
export const FIELD_HELP: Record<string, Record<string, { l?: string; h: string }>> = {
  whatsapp: {
    phoneNumberId: { l: 'Phone number ID', h: 'Meta Business Suite → WhatsApp Manager → API setup → Phone number ID.' },
    phone: { l: 'Phone number ID', h: 'Meta Business Suite → WhatsApp Manager → API setup → Phone number ID.' },
    accessToken: { l: 'Access token', h: 'Meta Business settings → Users → System users → Generate token (tick WhatsApp).' },
    token: { l: 'Access token', h: 'Meta Business settings → Users → System users → Generate token (tick WhatsApp).' },
  },
  razorpay: {
    webhookSecret: { l: 'Webhook secret', h: 'Razorpay Dashboard → Settings → Webhooks → the secret you typed when adding the webhook.' },
    keyId: { l: 'Key ID (optional)', h: 'Razorpay Dashboard → Settings → API keys.' },
    keyid: { l: 'Key ID', h: 'Razorpay Dashboard → Settings → API keys.' },
    keySecret: { l: 'Key secret (optional)', h: 'Shown once, when you create the API key.' },
    secret: { l: 'Key secret', h: 'Shown once, when you create the API key.' },
  },
  stripe: {
    webhookSecret: { l: 'Webhook signing secret', h: 'Stripe Dashboard → Developers → Webhooks → your endpoint → Signing secret (starts with whsec_).' },
    secretKey: { l: 'Restricted key (optional)', h: 'Stripe Dashboard → Developers → API keys → Create restricted key.' },
    key: { l: 'Restricted key', h: 'Stripe Dashboard → Developers → API keys → Create restricted key.' },
  },
  airtable: { token: { l: 'Personal access token', h: 'airtable.com → Builder hub → Personal access tokens → Create token. Give it access to the bases you need.' } },
  pipedrive: {
    apiToken: { l: 'API token', h: 'Pipedrive → your name (top right) → Personal preferences → API.' },
    companyDomain: { l: 'Company name in your Pipedrive address (optional)', h: 'The part before .pipedrive.com in your browser address bar.' },
  },
  typeform: { webhookSecret: { l: 'Webhook secret', h: 'Typeform → your form → Connect → Webhooks → Edit → Secret.' } },
  calendly: { signingKey: { l: 'Signing key', h: 'Calendly → Integrations → API and webhooks → your webhook → Signing key.' } },
  metaleads: {
    appSecret: { l: 'App secret', h: 'developers.facebook.com → your app → App settings → Basic → App secret.' },
    verifyToken: { l: 'Verify word', h: 'Any word you choose. Type the same word when Meta asks for it.' },
    pageAccessToken: { l: 'Page access token', h: 'Graph API Explorer → pick your Page → Generate access token.' },
  },
  estrahq: {
    token: { l: 'EstraHQ token', h: 'EstraHQ → Settings → Tokens → Create token.' },
    workspace: { l: 'Workspace address', h: 'The address you use to open EstraHQ.' },
  },
};
