/**
 * Connector group C: OAuth providers for Salesforce, QuickBooks, Xero, Zoho Books, Dropbox and Zoom.
 * Owned by the group-c connectors engineer. (Google and Microsoft extras reuse their existing providers in ../oauth.ts.)
 *
 * Each provider is only returned when its client id and secret are in the environment, so until then the app
 * offers a demo account. Redirect URI to register with every provider: <PUBLIC_URL>/oauth/callback/<app>.
 */
import type { BackendGroup } from './types.js';
import { ConnectorAuthError, connectorUrl, type Provider, type TokenSet } from '../oauth.js';

const env = process.env;

/** Reads JSON with a Bearer token (or other headers). A 401 tells the caller to refresh. */
async function fetchJson(url: string, token: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<any> {
  let res: Response;
  try {
    res = await fetch(connectorUrl(url), {
      method: init.method ?? 'GET', body: init.body, signal: AbortSignal.timeout(15_000),
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(init.headers ?? {}) },
    });
  } catch { throw new ConnectorAuthError('Could not reach the app to read the account details. Try again in a minute.', 502, true); }
  if (res.status === 401) throw new ConnectorAuthError('The app refused the new access token.', 401);
  if (!res.ok) throw new ConnectorAuthError(`Could not read the account details (the app answered ${res.status}).`, 502, res.status >= 500);
  return res.json();
}

// ---------------------------------------------------------------- per-app settings (exported for the worker and tests)

/** Salesforce login host: https://login.salesforce.com (production), https://test.salesforce.com (sandbox) or a My Domain URL. */
export const salesforceLogin = () => (env.SALESFORCE_LOGIN_URL || 'https://login.salesforce.com').replace(/\/+$/, '');
/** True when QuickBooks connects to sandbox companies (development keys). */
export const quickbooksSandbox = () => /^(1|true|sandbox|yes)$/i.test(env.QUICKBOOKS_SANDBOX || '');
const zohoAccounts = () => (env.ZOHO_ACCOUNTS_URL || 'https://accounts.zoho.in').replace(/\/+$/, '');

/** Salesforce REST API version used everywhere (Winter '27). */
export const SALESFORCE_API = 'v68.0';

function salesforce(): Provider | null {
  if (!env.SALESFORCE_CLIENT_ID || !env.SALESFORCE_CLIENT_SECRET) return null;
  const login = salesforceLogin();
  return {
    app: 'salesforce', clientId: env.SALESFORCE_CLIENT_ID, clientSecret: env.SALESFORCE_CLIENT_SECRET,
    authorizeUrl: `${login}/services/oauth2/authorize`, tokenUrl: `${login}/services/oauth2/token`,
    // New Salesforce apps require PKCE. refresh_token: keep working after the 1-2 hour session ends; id: who signed in.
    pkce: true, scopeSep: ' ', baseScopes: ['refresh_token', 'id'], tokenAuth: 'body', tokenBody: 'form',
    scopeMap: { api: ['api'] },
    account: async (t: TokenSet) => {
      const instance = String(t.extra?.instance_url || '');
      if (!/^https:\/\/[a-z0-9.-]+$/i.test(instance)) throw new ConnectorAuthError('Salesforce did not say which org to use. Start again from EstraFlow.');
      const u = await fetchJson(`${instance}/services/oauth2/userinfo`, t.accessToken);
      return { account: u.email || u.preferred_username || u.username || 'Salesforce', meta: { instanceUrl: instance, orgId: u.organization_id, userId: u.user_id } };
    },
  };
}

function quickbooks(): Provider | null {
  if (!env.QUICKBOOKS_CLIENT_ID || !env.QUICKBOOKS_CLIENT_SECRET) return null;
  const sandbox = quickbooksSandbox();
  return {
    app: 'quickbooks', clientId: env.QUICKBOOKS_CLIENT_ID, clientSecret: env.QUICKBOOKS_CLIENT_SECRET,
    authorizeUrl: 'https://appcenter.intuit.com/connect/oauth2', tokenUrl: 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer',
    // Intuit documents no PKCE; the client secret is sent with HTTP Basic.
    pkce: false, scopeSep: ' ', baseScopes: ['openid', 'email'], tokenAuth: 'basic', tokenBody: 'form',
    scopeMap: { accounting: ['com.intuit.quickbooks.accounting'] },
    account: async (t: TokenSet, meta: Record<string, unknown>) => {
      const u = await fetchJson(sandbox ? 'https://sandbox-accounts.platform.intuit.com/v1/openid_connect/userinfo' : 'https://accounts.platform.intuit.com/v1/openid_connect/userinfo', t.accessToken);
      // The company (realmId) comes on the callback URL; the API route adds it to the connection (see routes/connectors-c.ts).
      return { account: u.email || 'QuickBooks', meta: { sandbox, ...(meta.realmId ? { realmId: meta.realmId } : {}) } };
    },
  };
}

function xero(): Provider | null {
  if (!env.XERO_CLIENT_ID || !env.XERO_CLIENT_SECRET) return null;
  return {
    app: 'xero', clientId: env.XERO_CLIENT_ID, clientSecret: env.XERO_CLIENT_SECRET,
    authorizeUrl: 'https://login.xero.com/identity/connect/authorize', tokenUrl: 'https://identity.xero.com/connect/token',
    // Web apps use the client secret (Basic); Xero's PKCE flow is for desktop and mobile apps.
    pkce: false, scopeSep: ' ', baseScopes: ['openid', 'profile', 'email', 'offline_access'], tokenAuth: 'basic', tokenBody: 'form',
    // Granular scopes (all apps created after 2 March 2026). Settings are read to find the sales account and tax types.
    scopeMap: { accounting: ['accounting.contacts', 'accounting.invoices', 'accounting.settings.read'] },
    account: async (t: TokenSet) => {
      const conns = await fetchJson('https://api.xero.com/connections', t.accessToken);
      const orgs = (Array.isArray(conns) ? conns : []).filter((c: any) => !c.tenantType || c.tenantType === 'ORGANISATION');
      if (!orgs.length) throw new ConnectorAuthError('No Xero organisation was chosen. Start again and tick the organisation to connect.');
      // The most recently connected organisation is the one just chosen.
      const org = [...orgs].sort((a: any, b: any) => String(b.updatedDateUtc ?? b.createdDateUtc ?? '').localeCompare(String(a.updatedDateUtc ?? a.createdDateUtc ?? '')))[0];
      return { account: org.tenantName || 'Xero organisation', meta: { tenantId: org.tenantId, tenantName: org.tenantName, organisations: orgs.length } };
    },
  };
}

function zohobooks(): Provider | null {
  const id = env.ZOHO_BOOKS_CLIENT_ID || env.ZOHO_CLIENT_ID, secret = env.ZOHO_BOOKS_CLIENT_SECRET || env.ZOHO_CLIENT_SECRET;
  if (!id || !secret) return null;
  return {
    app: 'zohobooks', clientId: id, clientSecret: secret,
    authorizeUrl: `${zohoAccounts()}/oauth/v2/auth`, tokenUrl: `${zohoAccounts()}/oauth/v2/token`,
    pkce: false, scopeSep: ',', baseScopes: ['ZohoBooks.settings.READ'], tokenAuth: 'body', tokenBody: 'form',
    authParams: { access_type: 'offline', prompt: 'consent' },
    scopeMap: { books: ['ZohoBooks.contacts.CREATE', 'ZohoBooks.contacts.READ', 'ZohoBooks.invoices.CREATE', 'ZohoBooks.invoices.READ', 'ZohoBooks.customerpayments.CREATE'] },
    account: async (t: TokenSet, meta: Record<string, unknown>) => {
      const api = String(t.extra?.api_domain || meta.apiDomain || 'https://www.zohoapis.in');
      if (!/^https:\/\/([a-z0-9-]+\.)?zohoapis\.[a-z.]+$/.test(api)) throw new ConnectorAuthError('Zoho answered with an unknown data centre. Start again from EstraFlow.');
      const r = await fetchJson(`${api}/books/v3/organizations`, t.accessToken, { headers: { authorization: `Zoho-oauthtoken ${t.accessToken}` } });
      const orgs: any[] = r?.organizations ?? [];
      if (!orgs.length) throw new ConnectorAuthError('This Zoho account has no Zoho Books organisation yet. Set one up in Zoho Books, then connect again.');
      const org = orgs.find(o => o.is_default_org) ?? orgs[0];
      return { account: org.name || 'Zoho Books', meta: { apiDomain: api, organizationId: String(org.organization_id), organizationName: org.name, currency: org.currency_code } };
    },
  };
}

function dropbox(): Provider | null {
  if (!env.DROPBOX_CLIENT_ID || !env.DROPBOX_CLIENT_SECRET) return null;
  return {
    app: 'dropbox', clientId: env.DROPBOX_CLIENT_ID, clientSecret: env.DROPBOX_CLIENT_SECRET,
    authorizeUrl: 'https://www.dropbox.com/oauth2/authorize', tokenUrl: 'https://api.dropboxapi.com/oauth2/token',
    // offline: a refresh token, because access tokens last 4 hours.
    pkce: true, scopeSep: ' ', baseScopes: ['account_info.read'], tokenAuth: 'body', tokenBody: 'form',
    authParams: { token_access_type: 'offline' },
    scopeMap: { files: ['files.metadata.read', 'files.content.read', 'files.content.write', 'sharing.read', 'sharing.write'] },
    account: async (t: TokenSet) => {
      const u = await fetchJson('https://api.dropboxapi.com/2/users/get_current_account', t.accessToken, { method: 'POST' });
      return { account: u.email || u.name?.display_name || 'Dropbox', meta: { accountId: u.account_id ?? t.extra?.account_id, name: u.name?.display_name } };
    },
  };
}

function zoom(): Provider | null {
  if (!env.ZOOM_CLIENT_ID || !env.ZOOM_CLIENT_SECRET) return null;
  return {
    app: 'zoom', clientId: env.ZOOM_CLIENT_ID, clientSecret: env.ZOOM_CLIENT_SECRET,
    authorizeUrl: 'https://zoom.us/oauth/authorize', tokenUrl: 'https://zoom.us/oauth/token',
    // Granular scopes; they must also be added to the app in the Zoom Marketplace.
    pkce: true, scopeSep: ' ', baseScopes: ['user:read:user'], tokenAuth: 'basic', tokenBody: 'form',
    scopeMap: { meetings: ['meeting:write:meeting'], recordings: ['cloud_recording:read:list_recording_files'] },
    account: async (t: TokenSet) => {
      const u = await fetchJson('https://api.zoom.us/v2/users/me', t.accessToken);
      return { account: u.email || u.display_name || 'Zoom', meta: { zoomUserId: u.id, zoomAccountId: u.account_id, timezone: u.timezone } };
    },
  };
}

export const BACKEND_C: BackendGroup = {
  tokenFields: {},
  validators: {},
  providers: { salesforce, quickbooks, xero, zohobooks, dropbox, zoom },
};
