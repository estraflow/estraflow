/**
 * Connector group B: API-key fields and key checks. Owned by the group-b connectors engineer.
 * Every check makes one cheap read-only call (or a sign-in) and turns refusals into plain-English errors.
 * Addresses typed by the customer (WooCommerce store, Supabase project, database host) must be public
 * unless ALLOW_PRIVATE_NETWORK=1 (local development).
 */
import dns from 'node:dns';
import net from 'node:net';
import pg from 'pg';
import type { BackendGroup, TokenField } from './types.js';
import { ConnectorAuthError } from '../oauth.js';

const f = (k: string, label: string, hint: string, o: { required?: boolean; secret?: boolean } = {}): TokenField =>
  ({ k, label, required: o.required ?? true, ...(o.secret ? { secret: true } : {}), hint });

const MONDAY_API_VERSION = '2026-10';
const SHOPIFY_API_VERSION = '2026-10';
const CASHFREE_API_VERSION = '2026-01-01';

const dbFields = (kind: 'Postgres' | 'MySQL', port: string): TokenField[] => [
  f('url', 'Connection address (optional)', `Paste the full address if your host gives you one, like ${kind === 'Postgres' ? 'postgres://user:password@db.example.com:5432/shop' : 'mysql://user:password@db.example.com:3306/shop'}. Leave empty to fill in the boxes below instead.`, { required: false, secret: true }),
  f('host', 'Server address', 'The database server name from your hosting provider, like db.example.com.', { required: false }),
  f('port', 'Port', `A number. Leave empty to use ${port}, the usual one.`, { required: false }),
  f('database', 'Database name', 'The name of the database to use.', { required: false }),
  f('user', 'User name', 'Best: a user made just for EstraFlow that can only reach the tables it needs.', { required: false }),
  f('password', 'Password', 'The password of that user.', { required: false, secret: true }),
  f('ssl', 'Use a secure connection (yes or no)', 'Leave empty or yes unless your provider says otherwise. Type no only for a database on your own network.', { required: false }),
];

const tokenFields: BackendGroup['tokenFields'] = {
  trello: [
    f('apiKey', 'API key', 'Go to trello.com/power-ups/admin, create a Power-Up (any name), open API key and copy the key.'),
    f('token', 'Token', 'On the same API key page, click the "Token" link, allow access and copy the token shown.', { secret: true }),
    f('apiSecret', 'API secret (only to start workflows from Trello)', 'On the same API key page, copy the Secret. Needed only if a workflow starts when cards change.', { required: false, secret: true }),
  ],
  asana: [f('token', 'Personal access token', 'In Asana open the Developer console (app.asana.com/0/my-apps), click "Create new token" and copy it.', { secret: true })],
  clickup: [f('token', 'API token', 'In ClickUp click your avatar › Settings › Apps, then "Generate" under API token and copy it (it starts with pk_).', { secret: true })],
  monday: [f('token', 'API token', 'In monday.com click your avatar › Developers › My access tokens › Show, and copy it.', { secret: true })],
  jira: [
    f('site', 'Jira address', 'The address you open Jira at, like yourteam.atlassian.net.'),
    f('email', 'Your Atlassian email', 'The email you sign in to Jira with.'),
    f('token', 'API token', 'Go to id.atlassian.com › Security › Create and manage API tokens › Create API token, then copy it.', { secret: true }),
  ],
  github: [f('token', 'Personal access token (fine-grained)', 'In GitHub open Settings › Developer settings › Personal access tokens › Fine-grained tokens › Generate new token. Choose the repositories, and allow Issues, Pull requests and Webhooks (read and write).', { secret: true })],
  shopify: [
    f('shop', 'Shop address', 'Your shop’s .myshopify.com address, like kaveri-foods.myshopify.com (Shopify admin › Settings › Domains).'),
    f('token', 'Admin API access token', 'In Shopify admin open Settings › Apps › Develop apps › Create an app. Allow read_orders, write_orders and write_discounts, then Install and reveal the Admin API access token (starts with shpat_).', { secret: true }),
    f('apiSecret', 'API secret key (only to start workflows from Shopify)', 'On the same app, open API credentials and copy the API secret key. Needed only if a workflow starts on new orders.', { required: false, secret: true }),
  ],
  woocommerce: [
    f('url', 'Store address', 'Your store’s web address, like https://shop.example.com. It must start with https://.'),
    f('consumerKey', 'Consumer key', 'In WordPress open WooCommerce › Settings › Advanced › REST API › Add key. Choose Read/Write and copy the consumer key (starts with ck_).'),
    f('consumerSecret', 'Consumer secret', 'Shown next to the consumer key when you create it (starts with cs_). It is shown only once.', { secret: true }),
  ],
  shiprocket: [
    f('email', 'API user email', 'In Shiprocket open Settings › API › Configure › Create an API user. Use that email here, not your own login.'),
    f('password', 'API user password', 'The password you set for that API user.', { secret: true }),
  ],
  cashfree: [
    f('appId', 'App ID (client ID)', 'In the Cashfree dashboard open Developers › API keys and copy the App ID.'),
    f('secretKey', 'Secret key', 'On the same page, copy the Secret key. It also checks payment notifications.', { secret: true }),
    f('mode', 'Test or live (type test or live)', 'Type test while you try things with test keys. Type live for real payments.', { required: false }),
  ],
  paypal: [
    f('clientId', 'Client ID', 'Go to developer.paypal.com › Apps & Credentials, open (or create) an app and copy the Client ID.'),
    f('clientSecret', 'Secret', 'On the same app page, copy the Secret.', { secret: true }),
    f('mode', 'Sandbox or live (type sandbox or live)', 'Type sandbox while testing with sandbox keys. Type live for real payments.', { required: false }),
    f('webhookId', 'Webhook ID (optional)', 'Only if you added the EstraFlow webhook yourself in PayPal: copy its Webhook ID. EstraFlow remembers it when it adds the webhook for you.', { required: false }),
  ],
  supabase: [
    f('url', 'Project address', 'In Supabase open Project Settings › Data API and copy the Project URL, like https://abcd1234.supabase.co.'),
    f('key', 'Secret key', 'In Project Settings › API Keys copy the secret key (sb_secret_…) or the older service_role key.', { secret: true }),
  ],
  postgres: dbFields('Postgres', '5432'),
  mysql: dbFields('MySQL', '3306'),
};

// ---------------------------------------------------------------- helpers

/** Development and tests: provider calls go to the mock server, so customer hosts are not looked up. */
const mocked = () => !!process.env.CONNECTORS_MOCK_URL && process.env.NODE_ENV !== 'production';
const privateAllowed = () => process.env.ALLOW_PRIVATE_NETWORK === '1';
const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16]] as const) blocked.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10]] as const) blocked.addSubnet(a, p, 'ipv6');
function isPrivate(ip: string): boolean {
  const v = net.isIP(ip); if (!v) return false;
  const m = ip.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  return m ? blocked.check(m[1], 'ipv4') : blocked.check(ip, v === 4 ? 'ipv4' : 'ipv6');
}
/** Refuses hosts that are, or resolve to, private addresses. Returns the address to connect to. */
export async function publicHost(host: string): Promise<string> {
  const h = host.replace(/^\[|\]$/g, '');
  if (privateAllowed()) return h;
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(h)) throw new ConnectorAuthError(`EstraFlow does not connect to private or internal addresses (${h}).`);
  let addrs: string[];
  if (net.isIP(h)) addrs = [h];
  else {
    try { addrs = (await dns.promises.lookup(h, { all: true })).map(a => a.address); }
    catch { throw new ConnectorAuthError(`Could not find the server “${h}”. Check the address.`); }
  }
  if (!addrs.length || addrs.some(isPrivate)) throw new ConnectorAuthError(`EstraFlow does not connect to private or internal addresses (${h}).`);
  return addrs[0];
}

export function jiraBase(site: string): string {
  const raw = String(site ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
  const host = raw.includes('.') ? raw : `${raw}.atlassian.net`;
  if (!/^[a-z0-9-]+\.(atlassian\.net|jira\.com)$/.test(host)) throw new ConnectorAuthError('The Jira address should look like yourteam.atlassian.net.');
  return `https://${host}`;
}
export function shopHost(shop: string): string {
  const raw = String(shop ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
  const host = raw.includes('.') ? raw : `${raw}.myshopify.com`;
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(host)) throw new ConnectorAuthError('The shop address should look like your-shop.myshopify.com.');
  return host;
}
export function storeBase(url: string): string {
  let u: URL;
  try { u = new URL(/^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`); } catch { throw new ConnectorAuthError('The address should look like https://shop.example.com.'); }
  if (u.protocol !== 'https:' && !privateAllowed()) throw new ConnectorAuthError('The address must start with https:// so the keys are sent safely.');
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}
const basic = (a: string, b: string) => 'Basic ' + Buffer.from(`${a}:${b}`).toString('base64');
const isLive = (mode: string | undefined) => String(mode ?? '').trim().toLowerCase() === 'live';
export const cashfreeBase = (mode?: string) => (isLive(mode) ? 'https://api.cashfree.com/pg' : 'https://sandbox.cashfree.com/pg');
export const paypalBase = (mode?: string) => (isLive(mode) ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com');

/** Database settings from a connection address or the separate boxes. */
export function dbSettings(kind: 'postgres' | 'mysql', s: Record<string, string>) {
  let host = s.host?.trim() ?? '', port = Number(s.port) || (kind === 'postgres' ? 5432 : 3306), database = s.database?.trim() ?? '', user = s.user?.trim() ?? '', password = s.password ?? '';
  let ssl = !/^(no|false|off|0|disable)$/i.test(String(s.ssl ?? '').trim());
  if (s.url?.trim()) {
    let u: URL;
    try { u = new URL(s.url.trim()); } catch { throw new ConnectorAuthError('The connection address is not valid.'); }
    const okProto = kind === 'postgres' ? /^postgres(ql)?:$/ : /^mysql:$/;
    if (!okProto.test(u.protocol)) throw new ConnectorAuthError(`The connection address should start with ${kind === 'postgres' ? 'postgres://' : 'mysql://'}.`);
    host = u.hostname.replace(/^\[|\]$/g, ''); port = Number(u.port) || port; database = decodeURIComponent(u.pathname.replace(/^\//, '')) || database;
    user = decodeURIComponent(u.username) || user; password = decodeURIComponent(u.password) || password;
    const mode = u.searchParams.get('sslmode') ?? u.searchParams.get('ssl-mode') ?? u.searchParams.get('ssl');
    if (mode && /^(disable|false|0|disabled)$/i.test(mode)) ssl = false;
  }
  if (!host) throw new ConnectorAuthError('Add the server address (or paste the connection address).');
  if (!user) throw new ConnectorAuthError('Add the user name.');
  return { host, port, database, user, password, ssl };
}

async function checkPostgres(s: Record<string, string>) {
  const d = dbSettings('postgres', s);
  const ip = await publicHost(d.host);
  const client = new pg.Client({ host: ip, port: d.port, database: d.database || undefined, user: d.user, password: d.password,
    ssl: d.ssl ? { servername: net.isIP(d.host) ? undefined : d.host, rejectUnauthorized: false } : false, connectionTimeoutMillis: 8000, statement_timeout: 5000 });
  client.on('error', () => undefined);
  try {
    await client.connect();
    const r = await client.query('select current_user as u, current_database() as d');
    return { ok: true, detail: 'Connected to the database.', account: `${r.rows[0].u}@${d.host}/${r.rows[0].d}` };
  } catch (e: any) {
    if (e?.code === '28P01' || e?.code === '28000') throw new ConnectorAuthError('Postgres refused the user name or password.');
    if (e?.code === '3D000') throw new ConnectorAuthError(`There is no database called “${d.database}”.`);
    if (/does not support SSL/i.test(String(e?.message))) throw new ConnectorAuthError('This server does not use a secure connection. Type no in “Use a secure connection” if that is expected.');
    if (/self.signed|certificate/i.test(String(e?.message))) throw new ConnectorAuthError('The secure connection failed. Check the SSL setting with your provider.');
    return { ok: false, detail: 'Saved, but the database could not be reached. Check the address and that it accepts outside connections.' };
  } finally { await client.end().catch(() => undefined); }
}

/** MySQL: reads the server greeting (the user name and password are checked on the first run). */
async function checkMysql(s: Record<string, string>) {
  const d = dbSettings('mysql', s);
  const ip = await publicHost(d.host);
  const version = await new Promise<string | null>(resolve => {
    const sock = net.connect({ host: ip, port: d.port });
    const done = (v: string | null) => { sock.destroy(); resolve(v); };
    sock.setTimeout(8000, () => done(null));
    sock.once('error', () => done(null));
    sock.once('data', (b: Buffer) => {
      if (b.length < 6 || b[4] !== 10) return done(null);
      const end = b.indexOf(0, 5); done(b.subarray(5, end > 5 ? end : undefined).toString('latin1'));
    });
  });
  return version
    ? { ok: true, detail: `Reached the MySQL server (version ${version}). The user name and password are checked on the first run.`, account: `${d.user}@${d.host}` }
    : { ok: false, detail: 'Saved, but the MySQL server could not be reached. Check the address and that it accepts outside connections.', account: `${d.user}@${d.host}` };
}

// ---------------------------------------------------------------- validators

const validators: BackendGroup['validators'] = {
  async trello(s, k) {
    const r = await k.probe(`https://api.trello.com/1/members/me?fields=fullName,username&key=${encodeURIComponent(s.apiKey)}&token=${encodeURIComponent(s.token)}`, {});
    if (r.status === 400 || r.status === 401) throw new ConnectorAuthError('Trello refused the key and token. Copy both again from the Power-Up’s API key page.');
    return k.check(r, 'The key and token work.', r.body?.fullName || r.body?.username);
  },
  async asana(s, k) {
    const r = await k.probe('https://app.asana.com/api/1.0/users/me?opt_fields=email,name', { headers: { authorization: `Bearer ${s.token}` } });
    return k.check(r, 'The token works.', r.body?.data?.email);
  },
  async clickup(s, k) {
    const r = await k.probe('https://api.clickup.com/api/v2/user', { headers: { authorization: s.token } });
    return k.check(r, 'The token works.', r.body?.user?.email);
  },
  async monday(s, k) {
    const r = await k.probe('https://api.monday.com/v2', { method: 'POST', headers: { authorization: s.token, 'content-type': 'application/json', 'api-version': MONDAY_API_VERSION }, body: JSON.stringify({ query: '{ me { name email } }' }) });
    if (r.status === 200 && r.body?.errors?.length) throw new ConnectorAuthError('monday.com refused the token. Copy it again from Developers › My access tokens.');
    return k.check(r, 'The token works.', r.body?.data?.me?.email);
  },
  async jira(s, k) {
    const r = await k.probe(`${jiraBase(s.site)}/rest/api/3/myself`, { headers: { authorization: basic(s.email, s.token), accept: 'application/json' } });
    if (r.status === 404) throw new ConnectorAuthError('No Jira site at that address. It should look like yourteam.atlassian.net.');
    return k.check(r, 'Signed in to Jira.', r.body?.emailAddress || s.email);
  },
  async github(s, k) {
    const r = await k.probe('https://api.github.com/user', { headers: { authorization: `Bearer ${s.token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'EstraFlow' } });
    return k.check(r, 'The token works.', r.body?.login);
  },
  async shopify(s, k) {
    const host = shopHost(s.shop);
    const r = await k.probe(`https://${host}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, { method: 'POST', headers: { 'x-shopify-access-token': s.token, 'content-type': 'application/json' }, body: JSON.stringify({ query: '{ shop { name } }' }) });
    if (r.status === 404) throw new ConnectorAuthError('No Shopify shop at that address. It should look like your-shop.myshopify.com.');
    return k.check(r, 'The access token works.', r.body?.data?.shop?.name || host);
  },
  async woocommerce(s, k) {
    const base = storeBase(s.url);
    if (!mocked()) await publicHost(new URL(base).hostname);
    const r = await k.probe(`${base}/wp-json/wc/v3/orders?per_page=1`, { headers: { authorization: basic(s.consumerKey, s.consumerSecret) } });
    if (r.status === 404) throw new ConnectorAuthError('This address does not answer like a WooCommerce store. Check the address, and that “pretty permalinks” are on in WordPress.');
    return k.check(r, 'The keys work.', new URL(base).hostname);
  },
  async shiprocket(s, k) {
    const r = await k.probe('https://apiv2.shiprocket.in/v1/external/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: s.email, password: s.password }) });
    if (r.status === 400 || r.status === 401 || r.status === 403) throw new ConnectorAuthError('Shiprocket refused the email or password. Use the API user from Settings › API, not your own login.');
    if (r.status === 200 && !r.body?.token) throw new ConnectorAuthError('Shiprocket did not sign in this user.');
    return k.check(r, 'Signed in to Shiprocket.', s.email);
  },
  async cashfree(s, k) {
    const mode = isLive(s.mode) ? 'live' : 'test';
    // A made-up order id: 404 means the keys were accepted.
    const r = await k.probe(`${cashfreeBase(s.mode)}/orders/estraflow-key-check`, { headers: { 'x-client-id': s.appId, 'x-client-secret': s.secretKey, 'x-api-version': CASHFREE_API_VERSION } });
    if (r.status === 404) return { ok: true, detail: `The keys work (${mode} mode).`, account: `Cashfree ${s.appId.slice(0, 8)}… (${mode})` };
    return k.check(r, `The keys work (${mode} mode).`, `Cashfree ${s.appId.slice(0, 8)}… (${mode})`);
  },
  async paypal(s, k) {
    const mode = isLive(s.mode) ? 'live' : 'sandbox';
    const r = await k.probe(`${paypalBase(s.mode)}/v1/oauth2/token`, { method: 'POST', headers: { authorization: basic(s.clientId, s.clientSecret), 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials' });
    if (r.status === 401 || r.status === 400) throw new ConnectorAuthError(`PayPal refused the client ID or secret. Check you used ${mode} keys.`);
    return k.check(r, `The keys work (${mode}).`, `PayPal (${mode})`);
  },
  async supabase(s, k) {
    const base = storeBase(s.url);
    if (!mocked()) await publicHost(new URL(base).hostname);
    const headers: Record<string, string> = { apikey: s.key };
    if (s.key.startsWith('eyJ')) headers.authorization = `Bearer ${s.key}`;
    const r = await k.probe(`${base}/rest/v1/`, { headers });
    return k.check(r, 'The key works.', new URL(base).hostname);
  },
  async postgres(s) { return checkPostgres(s); },
  async mysql(s) { return checkMysql(s); },
};

export const BACKEND_B: BackendGroup = { tokenFields, validators, providers: {} };
