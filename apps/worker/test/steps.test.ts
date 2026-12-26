/** Tests for the data, web, document and email steps, the switch step and the SSRF guard. No database or mail server. */
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { execute } from '../src/executors.js';
import { StepError } from '../src/errors.js';
import { deps } from '../src/steps/deps.js';
import { isBlockedAddress, assertPublicUrl, safeFetch } from '../src/steps/net.js';
import { htmlToText } from '../src/steps/html.js';
import { docFileName, htmlDocument } from '../src/steps/doc.js';

const node = (type: string, config: Record<string, string> = {}) => ({ id: 'n', type, key: 'k', x: 0, y: 0, config });
const run = (type: string, cfg: Record<string, string>, ctx: Record<string, unknown> = {}, rawConfig = cfg) => execute('ws_test', node(type, rawConfig), cfg, ctx, 'test', 'run_test');
const realDeps = { ...deps };
afterEach(() => { Object.assign(deps, realDeps); delete process.env.ALLOW_PRIVATE_NETWORK; });

// ---------- switch ----------
test('switch routes by matching value, case-insensitively, else "other"', async () => {
  const r: any = await run('switch', { value: 'x', cases: 'Hot, warm, cold' }, { lead: { score: ' HOT ' } }, { value: '{{lead.score}}', cases: 'Hot, warm, cold' });
  assert.deepEqual(r.output, { value: ' HOT ', path: 'Hot', matched: true });
  const o: any = await run('switch', { value: 'x', cases: 'hot' }, { v: 7 }, { value: '{{v}}', cases: 'hot' });
  assert.equal(o.output.path, 'other');
  assert.equal(o.output.matched, false);
});

// ---------- data tables ----------
const row = (id: number, data: Record<string, unknown>) => ({ id, data, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });

test('tables.insert parses the row and saves it', async () => {
  let saved: any;
  deps.insertRow = (async (ws: string, table: string, data: Record<string, unknown>) => { saved = { ws, table, data }; return row(7, data); }) as any;
  const r: any = await run('tables.insert', { table: ' Leads ', row: '{"email": "asha@example.com", "score": 3}' });
  assert.deepEqual(saved, { ws: 'ws_test', table: 'Leads', data: { email: 'asha@example.com', score: 3 } });
  assert.equal(r.output.id, 7);
  assert.equal(r.output.row.email, 'asha@example.com');
  assert.equal(r.output.row._id, 7);
});

test('tables.insert gives clear errors for bad JSON, arrays, empty rows and missing table', async () => {
  deps.insertRow = (async () => { throw new Error('should not be called'); }) as any;
  await assert.rejects(run('tables.insert', { table: 'Leads', row: '{"email": {{x}}}' }), (e: any) => e instanceof StepError && /not valid JSON/.test(e.message));
  await assert.rejects(run('tables.insert', { table: 'Leads', row: '[1,2]' }), /must be a JSON object/);
  await assert.rejects(run('tables.insert', { table: 'Leads', row: '{}' }), /has no fields/);
  await assert.rejects(run('tables.insert', { table: ' ', row: '{"a":1}' }), /Table name/);
});

test('tables.find filters, clamps the limit and returns first', async () => {
  let args: any[] = [];
  deps.findRows = (async (...a: any[]) => { args = a; return [row(2, { email: 'a@example.com' }), row(1, { email: 'a@example.com' })]; }) as any;
  const r: any = await run('tables.find', { table: 'Leads', field: 'email', value: 'a@example.com', limit: '9999' });
  assert.deepEqual(args, ['ws_test', 'Leads', 'email', 'a@example.com', 500]);
  assert.equal(r.output.count, 2);
  assert.equal(r.output.first._id, 2);
  assert.equal(r.output.found, true);
  await run('tables.find', { table: 'Leads', field: '', value: 'x', limit: '' });
  assert.deepEqual(args, ['ws_test', 'Leads', undefined, undefined, 20]);
});

test('tables.update needs a where field and a JSON object', async () => {
  let args: any[] = [];
  deps.updateRows = (async (...a: any[]) => { args = a; return 3; }) as any;
  const r: any = await run('tables.update', { table: 'Leads', field: 'email', value: 'a@example.com', set: '{"status":"contacted"}' });
  assert.deepEqual(args, ['ws_test', 'Leads', 'email', 'a@example.com', { status: 'contacted' }]);
  assert.equal(r.output.updated, 3);
  await assert.rejects(run('tables.update', { table: 'Leads', field: '', value: 'x', set: '{"a":1}' }), /Where field/);
  await assert.rejects(run('tables.update', { table: 'Leads', field: 'email', value: 'x', set: 'nope' }), /not valid JSON/);
});

// ---------- documents ----------
test('doc.build saves an HTML page with the run id and returns a link', async () => {
  let saved: any;
  deps.saveFile = (async (ws: string, runId: string | null, name: string, mime: string, buf: Buffer) => { saved = { ws, runId, name, mime, text: buf.toString('utf8') }; return { id: 'file_1', name, mime, size: buf.length, createdAt: '' }; }) as any;
  deps.publicFileUrl = (id: string) => `http://files.example/${id}`;
  const r: any = await run('doc.build', { filename: 'weekly report', format: 'HTML', content: '<h1>Report</h1><p>₹ 5,000</p>' });
  assert.equal(saved.runId, 'run_test');
  assert.equal(saved.name, 'weekly report.html');
  assert.match(saved.mime, /^text\/html/);
  assert.match(saved.text, /<!DOCTYPE html>[\s\S]*<title>weekly report<\/title>[\s\S]*<h1>Report<\/h1><p>₹ 5,000<\/p>/);
  assert.deepEqual(r.output, { fileId: 'file_1', name: 'weekly report.html', size: Buffer.byteLength(saved.text), format: 'HTML', url: 'http://files.example/file_1' });
});

test('doc.build keeps Markdown, Text and CSV as written, with the right extension', async () => {
  const files: any[] = [];
  deps.saveFile = (async (_ws: string, _r: string | null, name: string, mime: string, buf: Buffer) => { files.push({ name, mime, text: buf.toString() }); return { id: 'f', name, mime, size: buf.length, createdAt: '' }; }) as any;
  deps.publicFileUrl = () => 'u';
  await run('doc.build', { filename: 'notes.md', format: 'Markdown', content: '# Hi' });
  await run('doc.build', { filename: 'out.html', format: 'CSV', content: 'a,b\n1,2' });
  await run('doc.build', { filename: '../../etc/passwd', format: 'Text', content: 'x' });
  assert.deepEqual(files.map(f => [f.name, f.mime.split(';')[0], f.text]), [
    ['notes.md', 'text/markdown', '# Hi'], ['out.csv', 'text/csv', 'a,b\n1,2'], ['etc-passwd.txt', 'text/plain', 'x'],
  ]);
  await assert.rejects(run('doc.build', { filename: 'a', format: 'HTML', content: '  ' }), /Content/);
});

test('doc helpers: file names and full HTML documents', () => {
  assert.equal(docFileName('', 'html'), 'document.html');
  assert.equal(docFileName('report.HTML', 'html'), 'report.HTML');
  assert.equal(docFileName('a<b>:c', 'md'), 'a-b-c.md');
  const full = '<html><body>x</body></html>';
  assert.equal(htmlDocument(full, 't'), full);
  assert.match(htmlDocument('x', '<script>'), /<title>&lt;script&gt;<\/title>/);
});

// ---------- email ----------
test('email.send sends through backend mail and reports simulated delivery', async () => {
  let sent: any;
  deps.sendMail = (async (m: any) => { sent = m; return { delivered: false }; }) as any;
  const r: any = await run('email.send', { to: 'a@example.com, b@example.com', subject: 'Hello\nthere', body: 'Body' });
  assert.deepEqual(sent, { to: 'a@example.com, b@example.com', subject: 'Hello there', text: 'Body' });
  assert.deepEqual(r.output, { delivered: false, to: 'a@example.com, b@example.com', subject: 'Hello there', simulated: true });
  deps.sendMail = (async () => ({ delivered: true, id: 'm1' })) as any;
  assert.equal(((await run('email.send', { to: 'a@example.com', subject: 's', body: 'b' })) as any).output.simulated, false);
});

test('email.send rejects bad addresses and empty fields', async () => {
  deps.sendMail = (async () => { throw new Error('should not send'); }) as any;
  await assert.rejects(run('email.send', { to: 'not-an-email', subject: 's', body: 'b' }), (e: any) => e instanceof StepError && /not email addresses/.test(e.message));
  await assert.rejects(run('email.send', { to: '', subject: 's', body: 'b' }), /“To” is empty/);
  await assert.rejects(run('email.send', { to: 'a@example.com', subject: '', body: 'b' }), /Subject/);
  await assert.rejects(run('email.send', { to: 'a@example.com', subject: 's', body: '' }), /Body/);
});

// ---------- SSRF guard ----------
test('isBlockedAddress covers loopback, private, link-local, metadata and IPv6 ranges', () => {
  for (const a of ['127.0.0.1', '127.9.9.9', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '0.0.0.0', '::1', '::', 'fd00:ec2::254', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '[::1]'])
    assert.equal(isBlockedAddress(a), true, a);
  for (const a of ['8.8.8.8', '172.32.0.1', '93.184.216.34', '2606:4700::1111', '192.169.0.1'])
    assert.equal(isBlockedAddress(a), false, a);
});

test('assertPublicUrl refuses private hosts unless ALLOW_PRIVATE_NETWORK=1', async () => {
  for (const u of ['http://127.0.0.1/', 'http://localhost:8080/x', 'http://[::1]/', 'http://169.254.169.254/latest/meta-data', 'http://10.0.0.5/', 'http://metadata.google.internal/'])
    await assert.rejects(assertPublicUrl(u), (e: any) => e instanceof StepError && /private or internal addresses/.test(e.message), u);
  await assert.rejects(assertPublicUrl('ftp://example.com'), /must start with http/);
  await assert.rejects(assertPublicUrl('not a url'), /not a valid URL/);
  await assert.rejects(assertPublicUrl('https://user:pw@example.com'), /credentials/);
  process.env.ALLOW_PRIVATE_NETWORK = '1';
  assert.equal((await assertPublicUrl('http://127.0.0.1:1/')).hostname, '127.0.0.1');
});

test('http and web.read refuse private addresses with a clear StepError', async () => {
  await assert.rejects(run('http', { method: 'GET', url: 'http://127.0.0.1:9/' }), (e: any) => e instanceof StepError && /private or internal/.test(e.message));
  await assert.rejects(run('web.read', { url: 'http://192.168.0.10/' }), (e: any) => e instanceof StepError && /private or internal/.test(e.message));
});

// ---------- web.read against a local server ----------
let server: http.Server, base = '';
const PAGE = `<!doctype html><html><head><title>Plans &amp; pricing</title><style>body{color:red}</style><script>var secret = 1;</script></head>
<body><nav><a href="/">Home</a> | <a href="/about">About</a></nav>
<main><h1>Our plans</h1><p>Pick the plan that fits &mdash; you can <a href="/change">change it later</a>.</p>
<h2>Team</h2><ul><li>20 users</li><li>&#8377;4,999 a month</li></ul><!-- hidden comment --></main>
<footer>© Example Co</footer></body></html>`;
before(async () => {
  server = http.createServer((req, res) => {
    const u = req.url || '/';
    if (u === '/page') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(PAGE); }
    if (u === '/gzip') { res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' }); return res.end(zlib.gzipSync('<title>Z</title><p>zipped</p>')); }
    if (u === '/text') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('just text '.repeat(10)); }
    if (u.startsWith('/hop/')) { const n = Number(u.split('/')[2]); res.writeHead(302, { location: n > 0 ? `/hop/${n - 1}` : '/page' }); return res.end(); }
    if (u === '/big') { res.writeHead(200, { 'content-type': 'text/plain' }); const chunk = 'x'.repeat(64 * 1024); let sent = 0; const pump = () => { while (sent < 3 * 1024 * 1024) { sent += chunk.length; if (!res.write(chunk)) return res.once('drain', pump); } res.end(); }; return pump(); }
    if (u === '/missing') { res.writeHead(404); return res.end('nope'); }
    if (u === '/broken') { res.writeHead(503); return res.end('down'); }
    if (u === '/image') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(Buffer.from([1, 2, 3])); }
    if (u === '/slow') { setTimeout(() => { res.writeHead(200); res.end('late'); }, 2000); return; }
    if (u === '/json' && req.method === 'POST') { let b = ''; req.on('data', c => (b += c)); req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ got: JSON.parse(b), type: req.headers['content-type'] })); }); return; }
    res.writeHead(500); res.end();
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => { server.closeAllConnections(); server.close(); });

test('web.read turns HTML into readable text without scripts, styles or navigation', async () => {
  process.env.ALLOW_PRIVATE_NETWORK = '1';
  const r: any = await run('web.read', { url: `${base}/page`, maxChars: '20000' });
  assert.equal(r.output.title, 'Plans & pricing');
  assert.equal(r.output.url, `${base}/page`);
  const t: string = r.output.text;
  assert.match(t, /^# Our plans/);
  assert.match(t, /Pick the plan that fits — you can change it later\./);
  assert.match(t, /## Team\n\n- 20 users\n- ₹4,999 a month/);
  for (const gone of ['secret', 'color:red', 'Home', 'About', 'Example Co', 'hidden comment']) assert.ok(!t.includes(gone), gone);
  assert.equal(r.output.length, t.length);
  assert.equal(r.output.truncated, false);
});

test('web.read truncates to maxChars, follows up to 3 redirects, decodes gzip and plain text', async () => {
  process.env.ALLOW_PRIVATE_NETWORK = '1';
  const short: any = await run('web.read', { url: `${base}/page`, maxChars: '10' });
  assert.equal(short.output.text.length, 10);
  assert.equal(short.output.truncated, true);
  assert.ok(short.output.length > 10);
  const hops: any = await run('web.read', { url: `${base}/hop/2` });
  assert.equal(hops.output.title, 'Plans & pricing');
  assert.equal(hops.meta.redirects, 3);
  await assert.rejects(run('web.read', { url: `${base}/hop/3` }), (e: any) => e instanceof StepError && /Too many redirects/.test(e.message));
  const gz: any = await run('web.read', { url: `${base}/gzip` });
  assert.deepEqual([gz.output.title, gz.output.text], ['Z', 'zipped']);
  const txt: any = await run('web.read', { url: `${base}/text` });
  assert.equal(txt.output.text, 'just text '.repeat(10).trim());
});

test('web.read stops reading at 2 MB and reports clear errors', async () => {
  process.env.ALLOW_PRIVATE_NETWORK = '1';
  const big: any = await run('web.read', { url: `${base}/big`, maxChars: '5000000' });
  assert.equal(big.meta.bytes, 2 * 1024 * 1024);
  assert.equal(big.output.truncated, true);
  await assert.rejects(run('web.read', { url: `${base}/missing` }), (e: any) => e instanceof StepError && /not found/.test(e.message));
  await assert.rejects(run('web.read', { url: `${base}/image` }), (e: any) => e instanceof StepError && /is a file/.test(e.message));
  // 5xx is a plain (retryable) error, not a StepError.
  await assert.rejects(run('web.read', { url: `${base}/broken` }), (e: any) => !(e instanceof StepError) && /503/.test(e.message));
});

test('safeFetch enforces the time limit', async () => {
  process.env.ALLOW_PRIVATE_NETWORK = '1';
  await assert.rejects(safeFetch(`${base}/slow`, { timeoutMs: 200 }), (e: any) => !(e instanceof StepError) && /too long/.test(e.message));
});

test('http step posts JSON and parses the reply', async () => {
  process.env.ALLOW_PRIVATE_NETWORK = '1';
  const r: any = await run('http', { method: 'POST', url: `${base}/json`, body: '{"a":1}' });
  assert.deepEqual(r.output, { status: 200, ok: true, body: { got: { a: 1 }, type: 'application/json' } });
  await assert.rejects(run('http', { method: 'GET', url: `${base}/broken` }), /503/);
});

test('htmlToText handles entities and odd markup', () => {
  assert.deepEqual(htmlToText('<p>a&nbsp;&lt;b&gt; &#x41; &unknown;</p><br><img alt="logo" src=x>'), { title: '', text: 'a <b> A &unknown;\n\nlogo' });
});
