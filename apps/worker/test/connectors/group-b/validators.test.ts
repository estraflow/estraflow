/** Group B key checks (backend): one cheap call each, plain errors, labels with "Where do I find this?" hints. */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { FetchMock } from '../helpers.js';
import { validateToken, TOKEN_FIELDS } from '../../../../../packages/backend/src/oauth.js';
import { dbSettings, jiraBase, shopHost, storeBase, publicHost } from '../../../../../packages/backend/src/connectors-extra/group-b.js';

let m: FetchMock;
afterEach(() => m?.restore());
const mock = () => { m?.restore(); return (m = new FetchMock().install()); };
const APPS = ['trello', 'asana', 'clickup', 'monday', 'jira', 'github', 'shopify', 'woocommerce', 'shiprocket', 'cashfree', 'paypal', 'supabase', 'postgres', 'mysql'];

test('every group B app asks for its keys with a hint, and marks secrets', () => {
  for (const app of APPS) {
    const f = TOKEN_FIELDS[app]; assert.ok(f?.length, app);
    for (const x of f) assert.ok(x.hint && x.hint.length > 15, `${app}.${x.k} hint`);
    assert.ok(f.some(x => x.secret), `${app} has a secret field`);
  }
});

test('key checks: a working key gives an account name', async () => {
  mock()
    .on('GET', /api\.trello\.com\/1\/members\/me/, { body: { fullName: 'Asha Menon' } })
    .on('GET', /app\.asana\.com\/api\/1\.0\/users\/me/, { body: { data: { email: 'asha@example.com' } } })
    .on('GET', /api\.clickup\.com\/api\/v2\/user/, { body: { user: { email: 'meera@example.com' } } })
    .on('POST', /api\.monday\.com\/v2/, { body: { data: { me: { email: 'rohan@example.com' } } } })
    .on('GET', /yourteam\.atlassian\.net\/rest\/api\/3\/myself/, { body: { emailAddress: 'asha@example.com' } })
    .on('GET', /api\.github\.com\/user/, { body: { login: 'rohan-das' } })
    .on('POST', /kaveri-foods\.myshopify\.com\/admin\/api\/2026-10\/graphql\.json/, { body: { data: { shop: { name: 'Kaveri Foods' } } } })
    .on('GET', /shop\.example\.com\/wp-json\/wc\/v3\/orders/, { body: [] })
    .on('POST', /apiv2\.shiprocket\.in\/v1\/external\/auth\/login/, { body: { token: 'jwt' } })
    .on('GET', /sandbox\.cashfree\.com\/pg\/orders\/estraflow-key-check/, { status: 404, body: { message: 'order not found' } })
    .on('POST', /api-m\.sandbox\.paypal\.com\/v1\/oauth2\/token/, { body: { access_token: 'A' } })
    .on('GET', /abcd1234\.supabase\.co\/rest\/v1\//, { body: {} });
  process.env.CONNECTORS_MOCK_URL = 'http://mock.invalid';
  try {
    assert.equal((await validateToken('trello', { apiKey: 'k', token: 't' })).account, 'Asha Menon');
    assert.equal(m.last().url.searchParams.get('key'), 'k');
    assert.equal((await validateToken('asana', { token: 'p' })).account, 'asha@example.com');
    assert.equal((await validateToken('clickup', { token: 'pk' })).account, 'meera@example.com');
    assert.equal(m.last().headers.authorization, 'pk');
    assert.equal((await validateToken('monday', { token: 'm' })).account, 'rohan@example.com');
    assert.equal((await validateToken('jira', { site: 'https://yourteam.atlassian.net/jira', email: 'a@example.com', token: 'j' })).account, 'asha@example.com');
    assert.equal((await validateToken('github', { token: 'g' })).account, 'rohan-das');
    assert.equal((await validateToken('shopify', { shop: 'kaveri-foods', token: 's' })).account, 'Kaveri Foods');
    assert.equal((await validateToken('woocommerce', { url: 'https://shop.example.com', consumerKey: 'ck', consumerSecret: 'cs' })).account, 'shop.example.com');
    assert.equal((await validateToken('shiprocket', { email: 'api@example.com', password: 'p' })).ok, true);
    const cf = await validateToken('cashfree', { appId: 'app123456789', secretKey: 's' });
    assert.ok(cf.ok && /test mode/.test(cf.detail));
    assert.ok((await validateToken('paypal', { clientId: 'c', clientSecret: 's' })).detail.includes('sandbox'));
    assert.equal((await validateToken('supabase', { url: 'https://abcd1234.supabase.co', key: 'sb_secret_x' })).account, 'abcd1234.supabase.co');
  } finally { delete process.env.CONNECTORS_MOCK_URL; }
});

test('key checks: refused keys give plain errors', async () => {
  mock().on(undefined, () => true, { status: 401, body: { message: 'invalid' } });
  for (const [app, s] of [['asana', { token: 'x' }], ['github', { token: 'x' }], ['clickup', { token: 'x' }]] as const)
    await assert.rejects(validateToken(app, s as any), (e: any) => e.name === 'ConnectorAuthError' && /refused this key/.test(e.message), app);
  await assert.rejects(validateToken('trello', { apiKey: 'k', token: 't' }), /Trello refused the key and token/);
  await assert.rejects(validateToken('shiprocket', { email: 'e', password: 'p' }), /API user/);
  await assert.rejects(validateToken('paypal', { clientId: 'c', clientSecret: 's', mode: 'live' }), /live keys/);
  m.restore(); mock().on('POST', /monday/, { body: { errors: [{ message: 'Not Authenticated' }] } });
  await assert.rejects(validateToken('monday', { token: 'x' }), /monday.com refused the token/);
});

test('addresses: Jira and Shopify stay on their own domains; stores need https; private hosts are refused', async () => {
  assert.equal(jiraBase('yourteam'), 'https://yourteam.atlassian.net');
  assert.throws(() => jiraBase('evil.example.com'), /atlassian\.net/);
  assert.equal(shopHost('https://kaveri-foods.myshopify.com/admin'), 'kaveri-foods.myshopify.com');
  assert.throws(() => shopHost('kaveri.example.com'), /myshopify/);
  assert.throws(() => storeBase('http://shop.example.com'), /https/);
  assert.equal(storeBase('shop.example.com/store/'), 'https://shop.example.com/store');
  const prev = process.env.ALLOW_PRIVATE_NETWORK; delete process.env.ALLOW_PRIVATE_NETWORK;
  try {
    for (const h of ['127.0.0.1', '10.0.0.5', 'localhost', '169.254.169.254', '::1']) await assert.rejects(publicHost(h), /private or internal/, h);
    await assert.rejects(validateToken('postgres', { host: '192.168.1.10', user: 'u', password: 'p' }), /private or internal/);
    await assert.rejects(validateToken('mysql', { url: 'mysql://u:p@127.0.0.1:3306/db' }), /private or internal/);
  } finally { if (prev !== undefined) process.env.ALLOW_PRIVATE_NETWORK = prev; }
  assert.deepEqual(dbSettings('postgres', { url: 'postgresql://ef:pw@db.example.com/shop' }), { host: 'db.example.com', port: 5432, database: 'shop', user: 'ef', password: 'pw', ssl: true });
  assert.throws(() => dbSettings('mysql', { url: 'postgres://a@b/c' }), /mysql:\/\//);
});

test('Postgres key check connects for real (local database, private addresses allowed in this test)', async () => {
  const prev = process.env.ALLOW_PRIVATE_NETWORK; process.env.ALLOW_PRIVATE_NETWORK = '1';
  try {
    const url = process.env.DATABASE_URL || 'postgres://estraflow:estraflow@localhost:15433/estraflow';
    const ok = await validateToken('postgres', { url, ssl: 'no' });
    assert.equal(ok.ok, true); assert.match(String(ok.account), /@localhost\//);
    const bad = new URL(url); bad.password = 'wrong';
    await assert.rejects(validateToken('postgres', { url: bad.toString(), ssl: 'no' }), /refused the user name or password/);
  } finally { if (prev === undefined) delete process.env.ALLOW_PRIVATE_NETWORK; else process.env.ALLOW_PRIVATE_NETWORK = prev; }
});

test('MySQL key check reads the server greeting (fake server on this machine)', async () => {
  const net = await import('node:net');
  const version = Buffer.from('8.4.3-fake\0', 'latin1');
  const payload = Buffer.concat([Buffer.from([10]), version, Buffer.alloc(20)]);
  const header = Buffer.from([payload.length & 255, (payload.length >> 8) & 255, 0, 0]);
  const server = net.createServer(s => { s.write(Buffer.concat([header, payload])); s.on('error', () => undefined); });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as any).port;
  const prev = process.env.ALLOW_PRIVATE_NETWORK; process.env.ALLOW_PRIVATE_NETWORK = '1';
  try {
    const v = await validateToken('mysql', { host: '127.0.0.1', port: String(port), user: 'ef', password: 'pw' });
    assert.equal(v.ok, true); assert.match(v.detail, /8\.4\.3-fake/); assert.equal(v.account, 'ef@127.0.0.1');
    server.close();
    const down = await validateToken('mysql', { host: '127.0.0.1', port: String(port), user: 'ef' });
    assert.equal(down.ok, false);
  } finally { server.close(); if (prev === undefined) delete process.env.ALLOW_PRIVATE_NETWORK; else process.env.ALLOW_PRIVATE_NETWORK = prev; }
});
