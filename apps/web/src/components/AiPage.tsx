/** "Use with AI" page (#/ai): connect Claude, ChatGPT, Claude Code, Cursor and VS Code over MCP; the public API; the chat widget; and the AI builder. */
import { useState, type FormEvent } from 'react';
import { CONNECTORS, toolName, triggerOf } from '@estraflow/core';
import { useStore } from '../state/store';
import { buildWithAi, can, closeModal, go, missingApps } from '../state/actions';
import { api, type BuildResult } from '../api';
import { CopyBox, Ic, Modal, NotAvailable, Page, useLoad } from './common';
import { TokenCreator } from './Settings';

const ORIGIN = window.location.origin;
const EXAMPLES = [
  'When someone fills the contact form, have Claude sort the lead as hot, warm or cold, save it to the Leads table and post hot leads to Slack.',
  'Every Monday at 9, read the sales sheet, have Claude write a short summary and email it to the team.',
  'When an invoice email arrives, extract the amount and due date, wait for approval, then add a row to the Invoices sheet.',
];

/** The AI builder: describe a workflow, get a draft. Used on this page and in the editor (with workflowId). */
export function BuildBox({ workflowId, onDone }: { workflowId?: string; onDone?: () => void }) {
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<BuildResult | null>(null);
  const editor = can('editor');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (prompt.trim().length < 8) return;
    setBusy(true);
    const r = await buildWithAi(prompt.trim(), workflowId);
    setBusy(false);
    if (r) { setRes(r); setPrompt(''); }
  };
  if (!editor) return <p className="muted">You need the editor role to create automations.</p>;
  const missing = res ? missingApps(res) : [];
  return (
    <div className="buildbox">
      <form onSubmit={e => void submit(e)}>
        <label className="field"><span>{workflowId ? 'What should change?' : 'Describe what you want'}</span>
          <textarea rows={4} value={prompt} autoFocus placeholder={workflowId ? 'Add a step that also posts the summary to Slack #sales.' : EXAMPLES[0]} onChange={e => setPrompt(e.target.value)}
            onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void submit(e); }} />
          <small>{workflowId ? 'The AI changes this automation. You can undo it with ⌘Z.' : 'The AI sets it up for you. Nothing runs until you turn it on.'}</small>
        </label>
        {!workflowId && !res && <div className="sugg" style={{ padding: 0, marginBottom: 10 }}>{EXAMPLES.slice(1).map(x => <button type="button" key={x} onClick={() => setPrompt(x)}>{x.slice(0, 60)}…</button>)}</div>}
        <button className="btn ai" disabled={busy || prompt.trim().length < 8}>{busy ? 'Working on it… this can take a few seconds' : '✦ Make it'}</button>
      </form>
      {res && (
        <div className="buildres">
          <b>✓ Made “{res.name}”</b>
          {res.notes && res.notes.length > 0 && <ul>{res.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
          {missing.length > 0 && (
            <div className="missing">
              <div className="small"><b>Connect these apps before you try it:</b></div>
              <div className="row">{missing.map(a => {
                const C = CONNECTORS[a];
                return <button key={a} className="btn small" onClick={() => { onDone?.(); go('/connections?connect=' + encodeURIComponent(a)); }}>{C && <Ic glyph={C.glyph} color={C.color} style={{ width: 18, height: 18, fontSize: 8 }} />}Connect {C?.name ?? a}</button>;
              })}</div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function BuildModal() {
  const wf = useStore(s => s.wf);
  const view = useStore(s => s.view);
  const inEditor = view === 'editor' && !!wf;
  return (
    <Modal title={inEditor ? '✦ Describe changes' : '✦ Describe what you want'} narrow onClose={closeModal}>
      <BuildBox workflowId={inEditor ? wf!.id : undefined} onDone={closeModal} />
    </Modal>
  );
}

export function AiPage() {
  const me = useStore(s => s.me);
  const workflows = useStore(s => s.workflows);
  const info = useLoad(() => api.mcpInfo(), [me?.workspace.id]);
  const [token, setToken] = useState<string | null>(null);
  const url = info.data?.url || `${ORIGIN}/mcp`;
  const tok = token ?? '<your-token>';
  const claudeCode = `claude mcp add --transport http estraflow ${url} --header "Authorization: Bearer ${tok}"`;
  const cursor = JSON.stringify({ mcpServers: { estraflow: { url, headers: { Authorization: `Bearer ${tok}` } } } }, null, 2);
  const vscode = JSON.stringify({ servers: { estraflow: { type: 'http', url, headers: { Authorization: `Bearer ${tok}` } } } }, null, 2);
  const chatFlows = workflows.filter(w => triggerOf(w.doc)?.type === 'trigger.chat');
  const aiFlows = workflows.filter(w => w.ai?.enabled);
  return (
    <Page title="Use with AI" sub="Let Claude, ChatGPT and coding agents run your workflows, and build new ones by chat." wide>
      <div className="aipage">
        <div>
          <section className="scard">
            <h3>1. Your EstraFlow MCP address</h3>
            <CopyBox value={url} label="MCP server URL" />
            <p className="muted small" style={{ margin: 0 }}>AI apps that support MCP connect here. Each one signs in to EstraFlow, so it can only reach this workspace.</p>
          </section>
          <section className="scard">
            <h3>2. Add it to your AI app</h3>
            <div className="clients">
              <div className="client"><b>Claude (web and desktop)</b>
                <ol><li>Open <b>Settings → Connectors</b> and choose <b>Add custom connector</b>.</li><li>Name it <i>EstraFlow</i> and paste the address above.</li><li>Press <b>Connect</b>. Claude opens EstraFlow so you can sign in and choose what it may do.</li></ol></div>
              <div className="client"><b>ChatGPT</b>
                <ol><li>Open <b>Settings → Connectors</b> (turn on developer mode if your plan asks for it).</li><li>Create a connector with the address above and choose sign-in.</li><li>Sign in to EstraFlow when ChatGPT asks.</li></ol></div>
              <div className="client"><b>Claude Code</b>
                <p>Create a token below, then run this in your terminal:</p><CopyBox value={claudeCode} label="Claude Code command" /></div>
              <div className="client"><b>Cursor</b><p>Add this to <code>~/.cursor/mcp.json</code>:</p><pre>{cursor}</pre></div>
              <div className="client"><b>VS Code</b><p>Add this to <code>.vscode/mcp.json</code>:</p><pre>{vscode}</pre></div>
            </div>
            <p className="muted small" style={{ margin: 0 }}>Menu names change between apps and plans. Signing in lets you choose “Run only” or “Run and build”, and you can revoke access any time.</p>
          </section>
          <section className="scard">
            <h3>3. Create a token for Claude Code, Cursor or scripts</h3>
            <TokenCreator compact onCreated={t => setToken(t)} />
            {token && <p className="muted small">The commands above now include your new token.</p>}
          </section>
        </div>
        <div>
          <section className="scard">
            <h3>✦ Build a workflow by describing it</h3>
            <BuildBox />
          </section>
          <section className="scard">
            <h3>Tools your AI will see</h3>
            {info.missing ? <NotAvailable what="The tool list" compact /> : info.loading ? <p className="muted">Loading…</p> : info.error ? <p className="muted">{info.error}</p> : (
              <div className="toollist">
                {(info.data?.tools ?? []).map(t => <div key={t.name} className={'toolrow' + (t.enabled ? '' : ' off')}><code>{t.name}</code><span>{t.description}{!t.enabled && <b> (off)</b>}</span></div>)}
                {!info.data?.tools?.length && <div className="toolrow"><span className="muted">No tools yet.</span></div>}
              </div>
            )}
            <p className="muted small" style={{ margin: '8px 0 0' }}>
              A workflow becomes a tool when you turn on <b>Available to AI</b> in its panel.
              {aiFlows.length ? <> Now available: {aiFlows.map(w => <code key={w.id} style={{ marginRight: 6 }}>{toolName(w.name)}</code>)}</> : ' None are available yet.'}
            </p>
          </section>
          <section className="scard">
            <h3>Public API</h3>
            <p className="muted small" style={{ marginTop: 0 }}>For AI tools without MCP (such as a custom GPT action) and for your own code. Send a token as <code>Authorization: Bearer …</code>.</p>
            <CopyBox value={`${ORIGIN}/v1`} label="API base URL" />
            <a className="btn small" href="/v1/openapi.json" target="_blank" rel="noreferrer">Open the OpenAPI spec</a>
          </section>
          <section className="scard">
            <h3>Chat widget for your website</h3>
            {chatFlows.length ? chatFlows.map(w => (
              <div key={w.id} style={{ marginBottom: 10 }}>
                <div className="small"><b>{w.name}</b>{w.status !== 'live' && <span className="muted"> · publish it first so the widget answers</span>}</div>
                <CopyBox value={`<script src="${ORIGIN}/chat/${w.id}/widget.js" async></script>`} label={`Chat widget for ${w.name}`} />
              </div>
            )) : <p className="muted small" style={{ margin: 0 }}>Start a workflow with the <b>Chat message</b> trigger, publish it, and its snippet appears here. Paste it before <code>&lt;/body&gt;</code> on your site.</p>}
          </section>
        </div>
      </div>
    </Page>
  );
}
