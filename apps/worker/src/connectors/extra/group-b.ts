/**
 * Connector group B: real implementations and demo outputs. Owned by the group-b connectors engineer.
 * Code lives in ./b/: work.ts (Trello, Asana, ClickUp, monday.com, Jira, GitHub), shop.ts (Shopify, WooCommerce, Shiprocket,
 * Cashfree, PayPal), data.ts (Supabase, Postgres, MySQL) and hooks.ts (triggers: signatures, events, adding webhooks).
 */
import type { WorkerGroup } from './types.js';
import { trelloCard, trelloMove, asanaTask, asanaComment, clickupTask, mondayItem, mondayUpdate, jiraIssue, jiraComment, jiraTransition, githubIssue, githubComment } from './b/work.js';
import { shopifyOrder, shopifyNote, shopifyDiscount, wooStatus, shiprocketOrder, shiprocketTrack, cashfreeLink, paypalInvoice } from './b/shop.js';
import { supabaseInsert, supabaseSelect, supabaseUpdate, postgresQuery, postgresInsert, mysqlQuery, mysqlInsert, parseParams } from './b/data.js';

const rid = (n = 8) => Math.random().toString(36).slice(2, 2 + n);
const num = (n = 6) => String(Math.floor(10 ** (n - 1) + Math.random() * 9 * 10 ** (n - 1)));
const obj = (s: string | undefined) => { try { const v = JSON.parse(s || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
const plus = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const SIM = { simulated: true };

export const WORKER_B: WorkerGroup = {
  implementations: {
    'trello.card': trelloCard, 'trello.move': trelloMove,
    'asana.task': asanaTask, 'asana.comment': asanaComment,
    'clickup.task': clickupTask,
    'monday.item': mondayItem, 'monday.update': mondayUpdate,
    'jira.issue': jiraIssue, 'jira.comment': jiraComment, 'jira.transition': jiraTransition,
    'github.issue': githubIssue, 'github.comment': githubComment,
    'shopify.order': shopifyOrder, 'shopify.note': shopifyNote, 'shopify.discount': shopifyDiscount,
    'woocommerce.status': wooStatus,
    'shiprocket.order': shiprocketOrder, 'shiprocket.track': shiprocketTrack,
    'cashfree.link': cashfreeLink,
    'paypal.invoice': paypalInvoice,
    'supabase.insert': supabaseInsert, 'supabase.select': supabaseSelect, 'supabase.update': supabaseUpdate,
    'postgres.query': postgresQuery, 'postgres.insert': postgresInsert,
    'mysql.query': mysqlQuery, 'mysql.insert': mysqlInsert,
  },
  demo: {
    'trello.card': c => { const s = rid(8); return { cardId: rid(24), name: c.name, url: `https://trello.com/c/${s}`, list: c.list, boardId: 'demo', due: c.due || null, ...SIM }; },
    'trello.move': c => ({ cardId: rid(24), name: 'Call Kaveri Foods about the renewal', url: 'https://trello.com/c/AbCd1234', movedTo: c.list, moved: true, ...SIM }),
    'asana.task': c => { const id = num(16); return { taskId: id, name: c.name, url: `https://app.asana.com/0/0/${id}`, dueOn: c.due || null, assignee: c.assignee || null, projectId: 'demo', ...SIM }; },
    'asana.comment': c => ({ commentId: num(16), taskId: 'demo', text: c.text, ...SIM }),
    'clickup.task': c => { const id = '86c' + rid(6); return { taskId: id, name: c.name, url: `https://app.clickup.com/t/${id}`, status: c.status || 'to do', listId: 'demo', ...SIM }; },
    'monday.item': c => { const id = num(10); return { itemId: id, name: c.name, url: `https://yourteam.monday.com/boards/9876543210/pulses/${id}`, boardId: '9876543210', ...SIM }; },
    'monday.update': c => ({ itemId: c.item, name: 'New supplier: Sahyadri Packaging', updated: Object.keys(obj(c.columns)), ...SIM }),
    'jira.issue': c => { const key = `${(c.project || 'OPS').toUpperCase()}-${Math.floor(Math.random() * 400 + 10)}`; return { issueId: num(5), key, url: `https://yourteam.atlassian.net/browse/${key}`, project: (c.project || 'OPS').toUpperCase(), summary: c.summary, ...SIM }; },
    'jira.comment': c => ({ commentId: num(5), issue: (c.issue || 'OPS-42').toUpperCase(), url: `https://yourteam.atlassian.net/browse/${(c.issue || 'OPS-42').toUpperCase()}`, ...SIM }),
    'jira.transition': c => ({ issue: (c.issue || 'OPS-42').toUpperCase(), status: c.status, url: `https://yourteam.atlassian.net/browse/${(c.issue || 'OPS-42').toUpperCase()}`, ...SIM }),
    'github.issue': c => { const n = Math.floor(Math.random() * 200 + 20); const repo = (c.repo || 'lotus-retail/storefront').replace(/^https?:\/\/github\.com\//, ''); return { number: n, url: `https://github.com/${repo}/issues/${n}`, title: c.title, repo, ...SIM }; },
    'github.comment': c => { const repo = (c.repo || 'lotus-retail/storefront').replace(/^https?:\/\/github\.com\//, ''); return { commentId: Number(num(9)), url: `https://github.com/${repo}/issues/${c.number}#issuecomment-${num(9)}`, number: Number(c.number) || 87, repo, ...SIM }; },
    'shopify.order': c => ({ orderId: 'gid://shopify/Order/5550000000001', orderNumber: c.order?.startsWith('#') ? c.order : `#${c.order || '1001'}`, email: 'priya@kaverifoods.example', phone: '+91 98xxxxxx12', customerName: 'Priya Nair',
      total: '2499.00', currency: 'INR', financialStatus: 'paid', fulfillmentStatus: 'unfulfilled', note: '', tags: ['repeat customer'],
      shippingAddress: { name: 'Priya Nair', address1: '12 MG Road', city: 'Pune', province: 'Maharashtra', zip: '411001', country: 'India' },
      items: [{ title: 'Filter coffee 500 g', quantity: 2, sku: 'FC-500', price: '1249.50' }], createdAt: plus(-1), ...SIM }),
    'shopify.note': c => ({ orderId: 'gid://shopify/Order/5550000000001', orderNumber: c.order, note: c.note || '', tags: (c.tags || '').split(',').map(t => t.trim()).filter(Boolean), addedTags: (c.tags || '').split(',').map(t => t.trim()).filter(Boolean), ...SIM }),
    'shopify.discount': c => ({ discountId: `gid://shopify/DiscountCodeNode/${num(12)}`, code: c.code, kind: /amount/i.test(c.kind || '') ? 'amount' : 'percent', value: Number(c.value) || 10, startsAt: plus(0), endsAt: Number(c.days) > 0 ? plus(Number(c.days)) : null, usageLimit: Number(c.limit) || null, ...SIM }),
    'woocommerce.status': c => ({ orderId: Number(c.order) || 4021, status: c.status || 'completed', total: '1899.00', currency: 'INR', noteId: c.note ? Number(num(4)) : null, ...SIM }),
    'shiprocket.order': c => ({ shiprocketOrderId: Number(num(9)), shipmentId: Number(num(9)), status: 'NEW', awb: null, courier: null, orderId: c.orderId, total: 499, ...SIM }),
    'shiprocket.track': c => ({ found: true, status: 'In Transit', awb: c.awb, courier: 'Delhivery Surface', expectedDelivery: plus(2).slice(0, 10), deliveredAt: null, trackUrl: `https://shiprocket.co/tracking/${c.awb}`,
      updates: [{ at: plus(-0.2), what: 'Reached destination hub', where: 'Pune' }, { at: plus(-1), what: 'Picked up', where: 'Bengaluru' }], message: null, ...SIM }),
    'cashfree.link': c => { const id = `ef_${rid(12)}`; return { linkUrl: `https://payments-test.cashfree.com/links/${id}`, linkId: id, cashfreeLinkId: num(7), status: 'ACTIVE', amount: Number(c.amount) || 0, currency: c.currency || 'INR', expiresAt: plus(30), ...SIM }; },
    'paypal.invoice': c => { const sent = !/^no/i.test(c.send || ''); return { invoiceId: `INV2-${rid(4).toUpperCase()}-${rid(4).toUpperCase()}`, number: num(4), status: sent ? 'SENT' : 'DRAFT', payLink: sent ? 'https://www.sandbox.paypal.com/invoice/p/#DEMO' : null, amount: (Number(c.amount) || 0).toFixed(2), currency: c.currency || 'USD', email: c.email, sent, ...SIM }; },
    'supabase.insert': c => ({ row: { id: Number(num(4)), ...obj(c.row), created_at: plus(0) }, table: c.table, ...SIM }),
    'supabase.select': c => ({ rows: [{ id: 101, name: 'Priya Nair', email: 'priya@kaverifoods.example', ...(c.column ? { [c.column]: c.value } : {}) }], count: 1, table: c.table, ...SIM }),
    'supabase.update': c => ({ rows: [{ id: 101, [c.column || 'id']: c.value, ...obj(c.set) }], changed: 1, table: c.table, ...SIM }),
    'postgres.query': c => ({ rows: [{ id: 101, name: 'Priya Nair', email: 'priya@kaverifoods.example', city: parseParams(c.params)[0] ?? 'Pune' }, { id: 87, name: 'Rohan Das', email: 'rohan@lotusretail.example', city: parseParams(c.params)[0] ?? 'Pune' }],
      count: 2, truncated: false, changed: 0, command: 'SELECT', ...SIM }),
    'postgres.insert': c => ({ row: { id: Number(num(4)), ...obj(c.row) }, table: c.table, ...SIM }),
    'mysql.query': c => ({ rows: [{ id: 101, name: 'Priya Nair', email: 'priya@kaverifoods.example', city: parseParams(c.params)[0] ?? 'Pune' }], count: 1, truncated: false, changed: 0, insertId: null, ...SIM }),
    'mysql.insert': c => ({ insertId: Number(num(4)), changed: 1, table: c.table, row: obj(c.row), ...SIM }),
  },
};
