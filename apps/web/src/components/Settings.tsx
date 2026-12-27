/** Settings page (#/settings/<tab>): workspace, members, API tokens, AI models, alerts, billing and usage, audit log. */
import { Ic } from './common';
import { AI_ICONS } from '../lib/icons.generated';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { PLANS, canDo, type ApiToken, type AuditEntry, type Member, type PlanId, type Role } from '@estraflow/core';
import { aiExtra, aiLive, defaultModelChoices, useModels } from '../lib/models';
import { useStore } from '../state/store';
import { can, errMsg, go, refreshMe, saveSettings, toast } from '../state/actions';
import { api, isMissing } from '../api';
import { timeAgo } from '../lib/util';
import { CopyBox, ErrorNote, NotAvailable, Page, copyText, useLoad } from './common';
import { ROLE_LABEL, initials } from './Account';
import { ProfileForm, saveProfile } from './Onboarding';
import { profileOf } from '../lib/words';

const TABS: { id: string; label: string; need: Role }[] = [
  { id: 'workspace', label: 'Workspace', need: 'viewer' },
  { id: 'business', label: 'Your business', need: 'viewer' },
  { id: 'members', label: 'Members', need: 'viewer' },
  { id: 'tokens', label: 'API tokens', need: 'admin' },
  { id: 'ai', label: 'AI models', need: 'viewer' },
  { id: 'alerts', label: 'Alerts', need: 'viewer' },
  { id: 'billing', label: 'Billing and usage', need: 'viewer' },
  { id: 'audit', label: 'Audit log', need: 'admin' },
];

export function SettingsPage() {
  const tab = useStore(s => s.settingsTab);
  const me = useStore(s => s.me);
  if (!me) return null;
  const tabs = TABS.filter(t => canDo(me.role, t.need));
  const cur = tabs.find(t => t.id === tab) ?? tabs[0];
  let body: ReactNode;
  switch (cur.id) {
    case 'business': body = <BusinessTab />; break;
    case 'members': body = <MembersTab />; break;
    case 'tokens': body = <TokensTab />; break;
    case 'ai': body = <AiTab />; break;
    case 'alerts': body = <AlertsTab />; break;
    case 'billing': body = <BillingTab />; break;
    case 'audit': body = <AuditTab />; break;
    default: body = <WorkspaceTab />;
  }
  return (
    <Page title="Settings" sub={<>{me.workspace.name} · you are {ROLE_LABEL[me.role].toLowerCase()}</>}>
      <div className="settings">
        <nav className="stabs" role="tablist" aria-label="Settings sections">
          {tabs.map(t => <button key={t.id} role="tab" aria-selected={t.id === cur.id} className={'stab' + (t.id === cur.id ? ' on' : '')} onClick={() => go('/settings/' + t.id)}>{t.label}</button>)}
        </nav>
        <section className="spanel" role="tabpanel">{body}</section>
      </div>
    </Page>
  );
}

function Card({ title, sub, children, actions }: { title: string; sub?: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="scard">
      <div className="scard-head"><div><h3>{title}</h3>{sub && <p className="muted small">{sub}</p>}</div>{actions}</div>
      {children}
    </div>
  );
}
function BusinessTab() {
  const settings = useStore(s => s.settings);
  return (
    <Card title="Your business" sub="Used to suggest templates and to fill them in for you.">
      <ProfileForm key={JSON.stringify(profileOf(settings))} initial={profileOf(settings)} saveLabel="Save" onSave={async p => { if (await saveProfile(p)) toast('Saved.'); }} />
    </Card>
  );
}
const AdminOnly = () => <p className="muted small" style={{ margin: '6px 0 0' }}>Only admins and owners can change this.</p>;

/* -------------------------------------------------------------- workspace */

function WorkspaceTab() {
  const me = useStore(s => s.me)!;
  const [name, setName] = useState(me.workspace.name);
  const [busy, setBusy] = useState(false);
  const admin = can('admin');
  useEffect(() => setName(me.workspace.name), [me.workspace.name]);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return toast('Give the workspace a name.');
    setBusy(true);
    try { await api.renameWorkspace(name.trim()); await refreshMe(); toast('Workspace renamed.'); } catch (er) { toast(errMsg(er)); }
    setBusy(false);
  };
  return (
    <>
      <Card title="Workspace" sub="Everything in a workspace — workflows, connections, tables and members — is kept apart from your other workspaces.">
        <form onSubmit={e => void save(e)} className="row" style={{ alignItems: 'flex-end' }}>
          <label className="field" style={{ flex: 1, margin: 0 }}><span>Name</span><input value={name} disabled={!admin} onChange={e => setName(e.target.value)} /></label>
          {admin && <button className="btn primary" disabled={busy || name.trim() === me.workspace.name}>Save</button>}
        </form>
        {!admin && <AdminOnly />}
      </Card>
      <Card title="Plan" sub={<>This workspace is on the <b>{PLANS[me.workspace.plan]?.name ?? me.workspace.plan}</b> plan.</>} actions={<button className="btn small" onClick={() => go('/settings/billing')}>See usage</button>} />
    </>
  );
}

/* ---------------------------------------------------------------- members */

function MembersTab() {
  const me = useStore(s => s.me)!;
  const admin = can('admin');
  const list = useLoad(() => api.members(), [me.workspace.id]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('editor');
  const [link, setLink] = useState<{ link: string; email: string; days: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const invite = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return toast('Enter a valid email address.');
    setBusy(true);
    try { const r = await api.invite(email.trim(), role); setLink({ link: r.link, email: email.trim(), days: r.expiresInDays }); setEmail(''); }
    catch (er) { toast(errMsg(er), 4500); }
    setBusy(false);
  };
  const changeRole = async (m: Member, r: Role) => {
    try { list.setData(await api.setRole(m.userId, r)); toast(`${m.name || m.email} is now ${ROLE_LABEL[r].toLowerCase()}.`); } catch (er) { toast(errMsg(er)); }
  };
  const remove = async (m: Member) => {
    const self = m.userId === me.user.id;
    try {
      await api.removeMember(m.userId);
      if (self) { toast(`You left ${me.workspace.name}.`); await refreshMe(); location.reload(); return; }
      list.setData(p => (p ?? []).filter(x => x.userId !== m.userId));
      toast(`${m.name || m.email} was removed.`);
    } catch (er) { toast(errMsg(er)); }
  };
  const roles: Role[] = me.role === 'owner' ? ['owner', 'admin', 'editor', 'viewer'] : ['admin', 'editor', 'viewer'];
  return (
    <>
      {admin && (
        <Card title="Invite someone" sub="They get a link to join this workspace. The link works once and expires in 7 days.">
          <form onSubmit={e => void invite(e)} className="row" style={{ alignItems: 'flex-end' }}>
            <label className="field" style={{ flex: 2, margin: 0 }}><span>Email</span><input type="email" value={email} placeholder="teammate@company.example" onChange={e => setEmail(e.target.value)} /></label>
            <label className="field" style={{ flex: 1, margin: 0 }}><span>Role</span>
              <select value={role} onChange={e => setRole(e.target.value as Role)}>{(['admin', 'editor', 'viewer'] as Role[]).map(r => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select>
            </label>
            <button className="btn primary" disabled={busy}>{busy ? 'Creating…' : 'Create invite link'}</button>
          </form>
          {link && (
            <div className="invitebox">
              <div className="small">Send this link to <b>{link.email}</b>. It expires in {link.days} days.</div>
              <CopyBox value={link.link} label="Invite link" />
            </div>
          )}
          <p className="muted small" style={{ margin: '8px 0 0' }}>Viewers can see workflows and runs. Editors can build, test and publish. Admins also manage members, keys and settings.</p>
        </Card>
      )}
      <Card title="Members" sub={list.data ? `${list.data.length} ${list.data.length === 1 ? 'person' : 'people'}` : undefined}>
        {list.error ? <ErrorNote error={list.error} onRetry={list.reload} /> : !list.data ? <p className="muted">Loading…</p> : (
          <div className="mlist">
            {list.data.map(m => {
              const self = m.userId === me.user.id;
              const canEditThis = admin && !self && (m.role !== 'owner' || me.role === 'owner');
              return (
                <div key={m.userId} className="mrow">
                  <span className="ws-av me">{initials(m.name, m.email)}</span>
                  <div style={{ flex: 1, minWidth: 0 }}><b>{m.name || m.email}{self && <span className="muted"> (you)</span>}</b><div className="muted small">{m.email} · joined {timeAgo(m.joinedAt)}</div></div>
                  {canEditThis ? (
                    <select className="btn small" aria-label={`Role for ${m.email}`} value={m.role} onChange={e => void changeRole(m, e.target.value as Role)}>
                      {roles.map(r => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                    </select>
                  ) : <span className="pill">{ROLE_LABEL[m.role]}</span>}
                  {(canEditThis || (self && m.role !== 'owner')) && <button className="btn small danger" onClick={() => void remove(m)}>{self ? 'Leave' : 'Remove'}</button>}
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </>
  );
}

/* ----------------------------------------------------------------- tokens */

export function TokenCreator({ onCreated, compact }: { onCreated?: (token: string, info: ApiToken) => void; compact?: boolean }) {
  const [name, setName] = useState('');
  const [run, setRun] = useState(true);
  const [build, setBuild] = useState(false);
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  if (!can('admin')) return <p className="muted small">Ask an admin to create an API token for you.</p>;
  const create = async (e: FormEvent) => {
    e.preventDefault();
    const scopes = [...(run ? ['run' as const] : []), ...(build ? ['build' as const] : [])];
    if (!name.trim()) return toast('Give the token a name, such as “Claude Code on my laptop”.');
    if (!scopes.length) return toast('Choose at least one permission.');
    setBusy(true);
    try { const r = await api.createToken(name.trim(), scopes); setShown(r.token); setName(''); onCreated?.(r.token, r.info); }
    catch (er) { toast(errMsg(er)); }
    setBusy(false);
  };
  return (
    <form onSubmit={e => void create(e)}>
      <div className={compact ? '' : 'row'} style={{ alignItems: 'flex-end' }}>
        <label className="field" style={{ flex: 1, margin: compact ? undefined : 0 }}><span>Token name</span><input value={name} placeholder="Claude Code on my laptop" onChange={e => setName(e.target.value)} /></label>
        <div className="scopes-pick">
          <label className="tog"><input type="checkbox" checked={run} onChange={e => setRun(e.target.checked)} /><span><b>Run</b> workflows and approve steps</span></label>
          <label className="tog"><input type="checkbox" checked={build} onChange={e => setBuild(e.target.checked)} /><span><b>Build</b> and edit drafts</span></label>
        </div>
        <button className="btn primary" disabled={busy}>{busy ? 'Creating…' : 'Create token'}</button>
      </div>
      {shown && (
        <div className="tokenshow" role="status">
          <b>Copy this token now. You won’t see it again.</b>
          <CopyBox value={shown} label="New API token" />
        </div>
      )}
    </form>
  );
}

function TokensTab() {
  const me = useStore(s => s.me)!;
  const list = useLoad(() => api.tokens(), [me.workspace.id]);
  const revoke = async (t: ApiToken) => {
    try { await api.revokeToken(t.id); list.setData(p => (p ?? []).filter(x => x.id !== t.id)); toast(`Revoked “${t.name}”. Apps using it stop working now.`); } catch (er) { toast(errMsg(er)); }
  };
  return (
    <>
      <Card title="Create an API token" sub={<>Tokens let AI apps (over MCP) and scripts (over the <a href="/v1/openapi.json" target="_blank" rel="noreferrer">public API</a>) use this workspace. Send it as <code>Authorization: Bearer …</code>.</>}>
        <TokenCreator onCreated={() => list.reload()} />
      </Card>
      <Card title="Active tokens">
        {list.error ? <ErrorNote error={list.error} onRetry={list.reload} /> : !list.data ? <p className="muted">Loading…</p> : !list.data.length ? <p className="muted">No tokens yet.</p> : (
          <table className="otable stable">
            <thead><tr><th>Name</th><th>Token</th><th>Can</th><th>Created</th><th>Last used</th><th /></tr></thead>
            <tbody>{list.data.map(t => (
              <tr key={t.id}><td><b>{t.name}</b></td><td><code>{t.prefix}…</code></td><td>{t.scopes.join(', ')}</td><td>{timeAgo(t.createdAt)}</td><td>{t.lastUsedAt ? timeAgo(t.lastUsedAt) : 'Never'}</td>
                <td style={{ textAlign: 'right' }}><button className="btn small danger" onClick={() => void revoke(t)}>Revoke</button></td></tr>
            ))}</tbody>
          </table>
        )}
      </Card>
    </>
  );
}

/* -------------------------------------------------------------- AI models */

function KeyField({ label, has, hint, value, onChange, placeholder, disabled }: { label: string; has: boolean; hint: string | null; value: string; onChange: (v: string) => void; placeholder: string; disabled: boolean }) {
  return (
    <label className="field"><span>{label}</span>
      <input type="password" autoComplete="off" value={value} disabled={disabled} placeholder={has ? 'Enter a new key to replace the saved one' : placeholder} onChange={e => onChange(e.target.value)} />
      <small>{has ? <>Saved key: <code>{hint ?? '••••'}</code></> : 'No key saved.'} Keys are stored encrypted on the server and never sent back to the browser.</small>
    </label>
  );
}

function AiTab() {
  const settings = useStore(s => s.settings);
  const admin = can('admin');
  const x = aiExtra(settings);
  const { models, fromApi } = useModels();
  const [keys, setKeys] = useState({ anthropicKey: '', openaiKey: '', geminiKey: '', compatibleKey: '' });
  const [model, setModel] = useState(settings?.defaultModel ?? '');
  const [f, setF] = useState({ openaiModel: x.openaiModel ?? '', geminiModel: x.geminiModel ?? '', compatibleBaseUrl: x.compatibleBaseUrl ?? '', compatibleModel: x.compatibleModel ?? '' });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!settings) return;
    const e = aiExtra(settings);
    setModel(settings.defaultModel);
    setF({ openaiModel: e.openaiModel ?? '', geminiModel: e.geminiModel ?? '', compatibleBaseUrl: e.compatibleBaseUrl ?? '', compatibleModel: e.compatibleModel ?? '' });
  }, [settings]);
  if (!settings) return <p className="muted">Loading…</p>;
  const choices = defaultModelChoices(models, fromApi, settings.defaultModel);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (f.compatibleBaseUrl.trim() && !/^https?:\/\//.test(f.compatibleBaseUrl.trim())) return toast('The address starts with https:// (or http://localhost for Ollama).');
    setBusy(true);
    const body: Record<string, unknown> = { defaultModel: model };
    for (const [k, v] of Object.entries(keys)) if (v.trim()) body[k] = v.trim();
    for (const [k, v] of Object.entries(f)) if (v.trim() !== ((x as Record<string, unknown>)[k] ?? '')) body[k] = v.trim();
    const ok = await saveSettings(body);
    setBusy(false);
    if (ok) { setKeys({ anthropicKey: '', openaiKey: '', geminiKey: '', compatibleKey: '' }); toast('AI settings saved.'); }
  };
  const remove = async (k: string) => { if (await saveSettings({ [k]: '' })) toast('Key removed.'); };
  const anyLive = aiLive(settings, fromApi ? models : null);
  const Status = ({ on }: { on: boolean }) => <span className={'tagpill ' + (on ? 'ok' : '')}>{on ? 'Ready' : 'Not set up'}</span>;
  return (
    <form onSubmit={e => void save(e)}>
      <Card title="AI models" sub={<>Use any AI you like. Add a key for one or more providers below. {anyLive ? 'AI steps give real answers.' : 'Until you add a key, AI steps give demo answers.'}{settings.envKey && <> This server already includes a Claude key.</>}</>}>
        <label className="field"><span>Default model for AI steps</span>
          <select value={model} disabled={!admin} onChange={e => setModel(e.target.value)}>
            {choices.map(m => <option key={m.id} value={m.id}>{m.label}{m.live ? '' : ' — needs a key'}</option>)}
          </select>
          <small>Each AI step can pick another model in its own settings.</small>
        </label>
      </Card>
      <div className="provgrid">
        <div className="prov">
          <div className="prov-h"><Ic glyph="AN" color="#C96442" logo={{ ...AI_ICONS.anthropic, title: 'Claude' }} /><b>Claude</b><Status on={!!(settings.hasAnthropicKey || settings.envKey)} /></div>
          <KeyField label="API key" has={settings.hasAnthropicKey} hint={settings.anthropicKeyHint} value={keys.anthropicKey} disabled={!admin} placeholder="sk-ant-…" onChange={v => setKeys(k => ({ ...k, anthropicKey: v }))} />
          <small className="muted"><b>Where do I get a key?</b> console.anthropic.com → API keys → Create key.</small>
          {admin && settings.hasAnthropicKey && <button type="button" className="btn small danger" onClick={() => void remove('anthropicKey')}>Remove key</button>}
        </div>
        <div className="prov">
          <div className="prov-h"><Ic glyph="OA" color="#10A37F" logo={{ ...AI_ICONS.openai, title: 'OpenAI' }} /><b>OpenAI</b><Status on={settings.hasOpenAIKey} /></div>
          <KeyField label="API key" has={settings.hasOpenAIKey} hint={settings.openaiKeyHint} value={keys.openaiKey} disabled={!admin} placeholder="sk-…" onChange={v => setKeys(k => ({ ...k, openaiKey: v }))} />
          <label className="field"><span>Model name</span><input value={f.openaiModel} disabled={!admin} placeholder="gpt-5" onChange={e => setF({ ...f, openaiModel: e.target.value })} /></label>
          <small className="muted"><b>Where do I get a key?</b> platform.openai.com → API keys → Create new secret key.</small>
          {admin && settings.hasOpenAIKey && <button type="button" className="btn small danger" onClick={() => void remove('openaiKey')}>Remove key</button>}
        </div>
        <div className="prov">
          <div className="prov-h"><Ic glyph="GE" color="#4285F4" logo={{ ...AI_ICONS.gemini, title: 'Google Gemini' }} /><b>Google Gemini</b><Status on={settings.hasGeminiKey} /></div>
          <KeyField label="API key" has={settings.hasGeminiKey} hint={settings.geminiKeyHint} value={keys.geminiKey} disabled={!admin} placeholder="AIza…" onChange={v => setKeys(k => ({ ...k, geminiKey: v }))} />
          <label className="field"><span>Model name</span><input value={f.geminiModel} disabled={!admin} placeholder="gemini-2.5-pro" onChange={e => setF({ ...f, geminiModel: e.target.value })} /></label>
          <small className="muted"><b>Where do I get a key?</b> aistudio.google.com → Get API key.</small>
          {admin && settings.hasGeminiKey && <button type="button" className="btn small danger" onClick={() => void remove('geminiKey')}>Remove key</button>}
        </div>
        <div className="prov">
          <div className="prov-h"><Ic glyph="AI" color="#5B6478" logo={{ ...AI_ICONS.compatible, title: 'Any other AI' }} /><b>Any other AI</b><Status on={!!(x.compatibleBaseUrl && x.compatibleModel)} /></div>
          <p className="muted small" style={{ margin: '0 0 10px' }}>Any service that works like OpenAI: Mistral, DeepSeek, Groq, OpenRouter, Azure OpenAI, Ollama and more.</p>
          <label className="field"><span>Address (base URL)</span><input className="mono" value={f.compatibleBaseUrl} disabled={!admin} placeholder="https://api.mistral.ai/v1" onChange={e => setF({ ...f, compatibleBaseUrl: e.target.value })} />
            <small>Found in the provider's API docs. For Ollama on this computer: http://localhost:11434/v1</small></label>
          <label className="field"><span>Model name</span><input value={f.compatibleModel} disabled={!admin} placeholder="mistral-large-latest" onChange={e => setF({ ...f, compatibleModel: e.target.value })} /></label>
          <KeyField label="API key (optional)" has={!!x.hasCompatibleKey} hint={null} value={keys.compatibleKey} disabled={!admin} placeholder="Leave empty if the service needs no key" onChange={v => setKeys(k => ({ ...k, compatibleKey: v }))} />
          {admin && x.hasCompatibleKey && <button type="button" className="btn small danger" onClick={() => void remove('compatibleKey')}>Remove key</button>}
        </div>
      </div>
      {admin ? <div className="row" style={{ marginTop: 12 }}><button type="submit" className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button></div> : <AdminOnly />}
    </form>
  );
}

/* ----------------------------------------------------------------- alerts */

function AlertsTab() {
  const settings = useStore(s => s.settings);
  const admin = can('admin');
  const [a, setA] = useState(settings?.alerts ?? { onFailure: true, email: '', slackWebhookUrl: '' });
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (settings?.alerts) setA(settings.alerts); }, [settings]);
  if (!settings) return <p className="muted">Loading…</p>;
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (a.email && !/^\S+@\S+\.\S+$/.test(a.email)) return toast('Enter a valid email, or leave it empty.');
    if (a.slackWebhookUrl && !/^https:\/\//.test(a.slackWebhookUrl)) return toast('The Slack webhook URL starts with https://');
    setBusy(true);
    if (await saveSettings({ alerts: a })) toast('Alert settings saved.');
    setBusy(false);
  };
  return (
    <Card title="Alerts" sub="Hear about it when a live workflow fails. Test runs never send alerts.">
      <form onSubmit={e => void save(e)}>
        <label className="tog"><input type="checkbox" checked={a.onFailure} disabled={!admin} onChange={e => setA({ ...a, onFailure: e.target.checked })} /><span>Alert me when a live run fails</span></label>
        <label className="field"><span>Email</span><input type="email" value={a.email} disabled={!admin || !a.onFailure} placeholder="ops@company.example" onChange={e => setA({ ...a, email: e.target.value })} /><small>Leave empty to email the workspace owners.</small></label>
        <label className="field"><span>Slack webhook URL (optional)</span><input className="mono" value={a.slackWebhookUrl} disabled={!admin || !a.onFailure} placeholder="https://hooks.slack.com/services/…" onChange={e => setA({ ...a, slackWebhookUrl: e.target.value })} /><small>In Slack, add an “Incoming Webhook” to a channel and paste its URL here.</small></label>
        {admin ? <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button> : <AdminOnly />}
      </form>
    </Card>
  );
}

/* ---------------------------------------------------------------- billing */

function UsageBar({ label, used, limit }: { label: string; used: number; limit: number }) {
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  return (
    <div className="ubar">
      <div className="ubar-top"><span>{label}</span><span className="muted"><b className={pct >= 90 ? 'bad' : ''}>{used.toLocaleString()}</b> of {limit.toLocaleString()}</span></div>
      <div className="bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={used}><i className={pct >= 90 ? 'hot' : ''} style={{ width: pct + '%' }} /></div>
    </div>
  );
}

function BillingTab() {
  const me = useStore(s => s.me)!;
  const wfs = useStore(s => s.workflows);
  const usage = useLoad(() => api.usage(), [me.workspace.id]);
  const billing = useLoad(() => api.billing(), [me.workspace.id]);
  const members = useLoad(() => api.members(), [me.workspace.id]);
  const [busy, setBusy] = useState<PlanId | null>(null);
  const [soon, setSoon] = useState(false);
  const admin = can('admin');
  const plan: PlanId = usage.data?.plan ?? billing.data?.plan ?? me.workspace.plan;
  const limits = usage.data?.limits ?? PLANS[plan].limits;
  const upgrade = async (p: PlanId) => {
    setBusy(p);
    try {
      const r = await api.checkout(p, 'stripe');
      if (r.simulated) {
        await refreshMe(); usage.reload(); billing.reload();
        toast(`Switched to ${PLANS[p].name} (development: no payment taken).`);
      } else setSoon(true);
    } catch (e) { if (isMissing(e)) setSoon(true); else toast(errMsg(e)); }
    setBusy(null);
  };
  return (
    <>
      <Card title={`This month${usage.data?.month ? ` (${usage.data.month})` : ''}`} sub={<>You are on the <b>{PLANS[plan].name}</b> plan.</>}>
        {usage.missing ? <NotAvailable what="Usage tracking" compact /> : usage.error ? <ErrorNote error={usage.error} onRetry={usage.reload} /> : (
          <div className="ubars">
            <UsageBar label="Runs" used={usage.data?.runs ?? 0} limit={limits.runsPerMonth} />
            <UsageBar label="AI calls" used={usage.data?.aiCalls ?? 0} limit={limits.aiCallsPerMonth} />
            <UsageBar label="Live workflows" used={wfs.filter(w => w.status === 'live').length} limit={limits.activeWorkflows} />
            <UsageBar label="Members" used={members.data?.length ?? 1} limit={limits.members} />
          </div>
        )}
      </Card>
      {soon && <div className="notice" style={{ marginBottom: 14 }}>Paid plans are coming soon. Until then, write to us if you need higher limits.</div>}
      <div className="plans">
        {(Object.keys(PLANS) as PlanId[]).map(p => {
          const L = PLANS[p].limits; const cur = p === plan;
          return (
            <div key={p} className={'plancard' + (cur ? ' cur' : '')}>
              <h4>{PLANS[p].name}{cur && <span className="tagpill ok">Current</span>}</h4>
              <ul>
                <li><b>{L.runsPerMonth.toLocaleString()}</b> runs a month</li>
                <li><b>{L.activeWorkflows}</b> live workflows</li>
                <li><b>{L.aiCallsPerMonth.toLocaleString()}</b> AI calls a month</li>
                <li><b>{L.members}</b> {L.members === 1 ? 'member' : 'members'}</li>
                <li><b>{L.historyDays}</b> days of run history</li>
              </ul>
              {!cur && admin && <button className="btn small primary" disabled={!!busy} onClick={() => void upgrade(p)}>{busy === p ? 'Working…' : `Switch to ${PLANS[p].name}`}</button>}
            </div>
          );
        })}
      </div>
      {!admin && <AdminOnly />}
      <p className="muted small">Plan limits and prices are not final yet.</p>
    </>
  );
}

/* ------------------------------------------------------------------ audit */

function AuditTab() {
  const me = useStore(s => s.me)!;
  const PAGE = 50;
  const [rows, setRows] = useState<AuditEntry[]>([]);
  const [more, setMore] = useState(true);
  const [missing, setMissing] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async (before?: number) => {
    setBusy(true);
    try {
      const r = await api.audit(PAGE, before);
      setRows(p => (before ? [...p, ...r] : r)); setMore(r.length === PAGE); setErr(null);
    } catch (e) { if (isMissing(e)) setMissing(true); else setErr(errMsg(e)); }
    setBusy(false);
  };
  useEffect(() => { setRows([]); void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [me.workspace.id]);
  if (missing) return <NotAvailable what="The audit log" />;
  return (
    <Card title="Audit log" sub="Who changed what in this workspace.">
      {err && <ErrorNote error={err} onRetry={() => void load()} />}
      {!rows.length && !busy && !err && <p className="muted">Nothing recorded yet.</p>}
      {rows.length > 0 && (
        <table className="otable stable">
          <thead><tr><th>When</th><th>Who</th><th>What</th><th>On</th><th>Details</th></tr></thead>
          <tbody>{rows.map(r => (
            <tr key={r.id}><td title={new Date(r.at).toLocaleString()}>{timeAgo(r.at)}</td><td>{r.actor}</td><td><code>{r.action}</code></td><td className="muted">{r.target ?? ''}</td>
              <td className="muted small">{r.detail ? <button className="linkbtn" title="Copy details" onClick={() => void copyText(JSON.stringify(r.detail, null, 2))}>{JSON.stringify(r.detail).slice(0, 80)}</button> : ''}</td></tr>
          ))}</tbody>
        </table>
      )}
      {busy && <p className="muted">Loading…</p>}
      {more && rows.length > 0 && !busy && <button className="btn small" style={{ marginTop: 10 }} onClick={() => void load(rows[rows.length - 1].id)}>Load older</button>}
    </Card>
  );
}
