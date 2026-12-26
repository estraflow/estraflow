/** Inspector panel for the "AI agent" step: model, instructions, tools, outside MCP servers, guardrails and memory. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CONNECTORS, MODEL_OPTS, STEPS, type FieldDef, type FlowNode, type Workflow } from '@estraflow/core';
import { useStore, setState } from '../state/store';
import { openConsent, setConfig } from '../state/actions';
import {
  APPROVAL_OPTS, DEFAULT_MAX_STEPS, MAX_STEPS_CAP, MEMORY_HELP, MEMORY_OPTS, memoryLine, parseMcp, parseTools, serializeMcp, serializeTools, toolLook,
  useAgentTools, useMemoryStatus, type AgentToolInfo, type McpServer,
} from '../lib/agent';

type Section = 'tools' | 'memory' | 'guardrails';

export function AgentSettings({ wf, node, editable, field }: { wf: Workflow; node: FlowNode; editable: boolean; field: (f: FieldDef) => ReactNode }) {
  const T = STEPS[node.type];
  const focus = useStore(s => s.agentFocus);
  const refs = { tools: useRef<HTMLDivElement>(null), memory: useRef<HTMLDivElement>(null), guardrails: useRef<HTMLDivElement>(null) };
  const [flash, setFlash] = useState<Section | null>(null);

  useEffect(() => {
    if (!focus || focus.node !== node.id) return;
    const el = refs[focus.section].current;
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setFlash(focus.section);
    const t = setTimeout(() => setFlash(null), 1400);
    setState({ agentFocus: null });
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, node.id]);

  const def = (k: string): FieldDef | undefined => T?.fields.find(f => f.k === k);
  const model: FieldDef = def('model') ?? { k: 'model', l: 'Model', t: 'select', o: MODEL_OPTS };
  const goal: FieldDef = { ...(def('goal') ?? { k: 'goal' }), k: 'goal', l: 'Instructions', t: 'textarea', rows: 8, req: true,
    h: 'Say what the agent should do, what good looks like, and when to stop. Type {{ to use data from earlier steps.' };

  return (
    <>
      <div className="agent-cta">
        <div><b>Try it before you publish</b><span>Chat with this agent. Nothing is really sent.</span></div>
        <button className="btn ai small" onClick={() => setState({ agentChat: node.id })}>Test chat</button>
      </div>
      <fieldset className="fs" disabled={!editable}>
        {field(model)}
        {field(goal)}
      </fieldset>
      <div ref={refs.tools} className={'section' + (flash === 'tools' ? ' flash' : '')}>
        <h5>Tools</h5>
        <ToolsPicker wf={wf} node={node} editable={editable} />
        {def('toolConfig') && (
          <details className="adv">
            <summary>Fixed settings for tools (advanced)</summary>
            <fieldset className="fs" disabled={!editable}>
              {field({ ...def('toolConfig')!, l: 'Settings the agent cannot change', h: 'For example, always post to one Slack channel: {"step:slack.post": {"channel": "#sales"}}' })}
            </fieldset>
          </details>
        )}
      </div>
      <div className="section">
        <h5>Outside MCP servers</h5>
        <McpServers node={node} editable={editable} />
      </div>
      <div ref={refs.guardrails} className={'section' + (flash === 'guardrails' ? ' flash' : '')}>
        <h5>Guardrails</h5>
        <Guardrails node={node} editable={editable} />
      </div>
      <div ref={refs.memory} className={'section' + (flash === 'memory' ? ' flash' : '')}>
        <h5>Memory</h5>
        <Memory node={node} editable={editable} field={field} />
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ tools */

const KIND_GROUP: Record<string, string> = { memory: 'Memory', table: 'Data tables', web: 'Web', workflow: 'Your workflows' };
function groupOf(t: AgentToolInfo): string {
  if (t.kind === 'mcp') return 'MCP: ' + (t.id.split(':')[1] ?? 'server');
  if (KIND_GROUP[t.kind]) return KIND_GROUP[t.kind];
  if (t.app) return CONNECTORS[t.app]?.name ?? t.app;
  return 'Built-in';
}
const FIRST = ['Memory', 'Data tables', 'Web'];
const groupRank = (g: string): string => (FIRST.includes(g) ? '0' + FIRST.indexOf(g) : g === 'Built-in' ? '2' : g === 'Your workflows' ? '3' : g.startsWith('MCP: ') ? '4' + g : g === 'Other' ? '5' : '1' + g);

function ToolsPicker({ wf, node, editable }: { wf: Workflow; node: FlowNode; editable: boolean }) {
  const { tools, live, loading } = useAgentTools(wf.id, node.id, node.config.mcpServers ?? '');
  const selected = parseTools(node.config.tools);
  const servers = parseMcp(node.config.mcpServers);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Set<string>>(() => new Set());

  const catalog = useMemo(() => {
    const list = [...tools];
    const have = new Set(list.map(t => t.id));
    for (const s of servers) {
      const id = `mcp:${s.name}:*`;
      if (!have.has(id)) { list.push({ id, label: `${s.name}: all tools`, app: null, kind: 'mcp', writes: true, description: `Every tool on ${s.url}`, available: true }); have.add(id); }
    }
    for (const id of selected) {
      if (have.has(id)) continue;
      const look = toolLook(id);
      const kind = id.startsWith('mcp:') ? 'mcp' : id.startsWith('workflow:') ? 'workflow' : id.startsWith('memory:') ? 'memory' : 'action';
      list.push({ id, label: look.label, app: null, kind, writes: kind !== 'memory', description: 'Chosen earlier', available: !id.startsWith('step:') || !!STEPS[id.slice(5)], reason: 'Not found in this workspace' });
    }
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tools, node.config.mcpServers, node.config.tools]);

  const query = q.trim().toLowerCase();
  const visible = query ? catalog.filter(t => `${t.label} ${t.description} ${t.app ?? ''} ${t.id}`.toLowerCase().includes(query)) : catalog;
  const groups = new Map<string, AgentToolInfo[]>();
  for (const t of visible) { const g = groupOf(t); (groups.get(g) ?? groups.set(g, []).get(g)!).push(t); }
  const ordered = [...groups.entries()].sort((a, b) => groupRank(a[0]).localeCompare(groupRank(b[0])));
  const sel = new Set(selected);
  const toggle = (id: string, on: boolean) => setConfig(node.id, 'tools', serializeTools(on ? [...selected, id] : selected.filter(x => x !== id)));
  const isOpen = (g: string, list: AgentToolInfo[]) => !!query || open.has(g) || (!open.has('!' + g) && (FIRST.includes(g) || list.some(t => sel.has(t.id))));
  const flip = (g: string, now: boolean) => setOpen(o => { const n = new Set(o); n.delete(g); n.delete('!' + g); n.add(now ? '!' + g : g); return n; });
  const info = new Map(catalog.map(t => [t.id, t]));

  return (
    <div className="tpick">
      {selected.length ? (
        <div className="tsel" aria-label="Chosen tools">
          {selected.map(id => {
            const t = info.get(id); const look = toolLook(id, t);
            return (
              <span key={id} className={'tsel-chip' + (t && !t.available ? ' off' : '')} title={t?.reason ?? look.label}>
                <span className="aic" style={{ background: look.color }}>{look.glyph}</span>{look.short}
                {editable && <button aria-label={`Remove ${look.label}`} onClick={() => toggle(id, false)}>×</button>}
              </span>
            );
          })}
        </div>
      ) : <p className="muted small" style={{ margin: '0 0 8px' }}>No tools yet. Without tools the agent can only think and answer.</p>}
      <div className="lib-search tsearch">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
        <input placeholder={`Search ${catalog.length} tools`} value={q} onChange={e => setQ(e.target.value)} aria-label="Search tools" />
      </div>
      <div className="tgroups" role="group" aria-label="Available tools">
        {loading && !catalog.length && <p className="muted small">Loading tools…</p>}
        {!ordered.length && <p className="muted small">No tools match “{q}”.</p>}
        {ordered.map(([g, list]) => {
          const on = isOpen(g, list);
          const n = list.filter(t => sel.has(t.id)).length;
          return (
            <div key={g} className="tgroup">
              <button type="button" className="tg-head" aria-expanded={on} onClick={() => flip(g, on)}>
                <span className="caret">{on ? '▾' : '▸'}</span><span className="tg-name">{g}</span>
                <span className="tg-count">{n ? `${n} of ${list.length}` : list.length}</span>
              </button>
              {on && list.map(t => {
                const look = toolLook(t.id, t);
                return (
                  <label key={t.id} className={'trow' + (t.available ? '' : ' off')}>
                    <input type="checkbox" checked={sel.has(t.id)} disabled={!editable} onChange={e => toggle(t.id, e.target.checked)} />
                    <span className="aic" style={{ background: look.color }} aria-hidden="true">{look.glyph}</span>
                    <span className="tr-main">
                      <span className="tr-t">{t.label}{t.writes && <span className="wbadge" title="This tool sends or changes data">changes data</span>}</span>
                      <span className="tr-d">{t.available ? t.description : <>{t.reason ?? 'Not available'}{t.app && <> · <ConnectLink app={t.app} /></>}</>}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          );
        })}
      </div>
      {!live && !loading && <small className="muted" style={{ display: 'block', marginTop: 6 }}>Showing tools from the step library. The full tool list arrives when the agent service is switched on.</small>}
    </div>
  );
}

function ConnectLink({ app: raw }: { app: string }) {
  // The API names the app ("Slack"); the connections screen wants its id ("slack").
  const app = CONNECTORS[raw] ? raw : Object.keys(CONNECTORS).find(k => CONNECTORS[k].name === raw) ?? raw.toLowerCase();
  return (
    <a className="tconnect" href={`#/connections?connect=${encodeURIComponent(app)}`}
      onClick={e => { if (CONNECTORS[app]) { e.preventDefault(); openConsent(app); } }}>Connect</a>
  );
}

/* -------------------------------------------------------------------- MCP */

function McpServers({ node, editable }: { node: FlowNode; editable: boolean }) {
  const servers = parseMcp(node.config.mcpServers);
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState({ name: '', url: '', hk: 'Authorization', hv: '' });
  const [err, setErr] = useState<string | null>(null);

  const save = (list: McpServer[], tools: string[]) => {
    setConfig(node.id, 'mcpServers', serializeMcp(list));
    setConfig(node.id, 'tools', serializeTools(tools));
  };
  const add = () => {
    const name = f.name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
    const url = f.url.trim();
    if (!name) return setErr('Give the server a short name.');
    if (servers.some(s => s.name === name)) return setErr('That name is already used.');
    if (!/^https?:\/\/\S+$/.test(url)) return setErr('Enter the full URL, starting with https://');
    const s: McpServer = { name, url };
    if (f.hk.trim() && f.hv) s.headers = { [f.hk.trim()]: f.hv };
    save([...servers, s], [...parseTools(node.config.tools), `mcp:${name}:*`]);
    setF({ name: '', url: '', hk: 'Authorization', hv: '' }); setErr(null); setAdding(false);
  };
  const remove = (name: string) => save(servers.filter(s => s.name !== name), parseTools(node.config.tools).filter(id => !id.startsWith(`mcp:${name}:`)));

  return (
    <div className="mcp">
      {!servers.length && !adding && <p className="muted small" style={{ margin: '0 0 8px' }}>Give the agent tools from another service that speaks MCP (Model Context Protocol).</p>}
      {servers.map(s => (
        <div key={s.name} className="mcp-row">
          <span className="aic" style={{ background: '#0E9384' }} aria-hidden="true">MC</span>
          <div className="mcp-main">
            <b>{s.name}</b><span className="mono">{s.url}</span>
            {s.headers && Object.keys(s.headers).map(k => <span key={k} className="mcp-h">{k}: ••••••••</span>)}
          </div>
          {editable && <button className="btn small danger" onClick={() => remove(s.name)} aria-label={`Remove ${s.name}`}>Remove</button>}
        </div>
      ))}
      {adding ? (
        <div className="mcp-add">
          <label className="field"><span>Name</span><input value={f.name} placeholder="docs" onChange={e => setF({ ...f, name: e.target.value })} /></label>
          <label className="field"><span>Server URL</span><input className="mono" value={f.url} placeholder="https://mcp.example.com/mcp" onChange={e => setF({ ...f, url: e.target.value })} /></label>
          <div className="mcp-hdr">
            <label className="field"><span>Header (optional)</span><input value={f.hk} onChange={e => setF({ ...f, hk: e.target.value })} /></label>
            <label className="field"><span>Value</span><input type="password" autoComplete="off" value={f.hv} placeholder="Bearer …" onChange={e => setF({ ...f, hv: e.target.value })} /></label>
          </div>
          {err && <div className="errtxt small" style={{ color: 'var(--err)', marginBottom: 8 }}>{err}</div>}
          <small className="muted" style={{ display: 'block', marginBottom: 8 }}>The agent may use every tool on this server. Untick it under Tools to pause it.</small>
          <div className="row"><button className="btn small primary" onClick={add}>Add server</button><button className="btn small" onClick={() => { setAdding(false); setErr(null); }}>Cancel</button></div>
        </div>
      ) : editable && <button className="btn small" onClick={() => setAdding(true)}>+ Add an MCP server</button>}
    </div>
  );
}

/* ------------------------------------------------------------- guardrails */

function Guardrails({ node, editable }: { node: FlowNode; editable: boolean }) {
  const approval = node.config.approval || APPROVAL_OPTS[0];
  const max = node.config.maxSteps ?? '';
  return (
    <fieldset className="fs" disabled={!editable}>
      <label className="field"><span>Ask a person first</span>
        <select value={approval} onChange={e => setConfig(node.id, 'approval', e.target.value)}>
          {!(APPROVAL_OPTS as readonly string[]).includes(approval) && <option value={approval}>{approval}</option>}
          {APPROVAL_OPTS.map(o => <option key={o} value={o}>{o}</option>)}
        </select>
        <small>{approval.startsWith('Never') ? 'Nobody is asked. See the warning below.' : approval === APPROVAL_OPTS[1] ? 'The run pauses before every tool call until someone approves it.' : 'Reading is free. Sending, saving or changing anything waits for approval.'}</small>
      </label>
      {approval.startsWith('Never') && (
        <div className="agent-warn" role="alert"><b>The agent will act on its own.</b> It can send messages and change records without anyone checking first. Use this only for tools you fully trust.</div>
      )}
      <label className="field"><span>Max tool calls per run</span>
        <input type="number" min={1} max={MAX_STEPS_CAP} value={max} placeholder={String(DEFAULT_MAX_STEPS)} onChange={e => setConfig(node.id, 'maxSteps', e.target.value)} />
        <small>The agent stops after this many tool calls, even if it is not done (at most {MAX_STEPS_CAP}).</small>
      </label>
    </fieldset>
  );
}

/* ----------------------------------------------------------------- memory */

function Memory({ node, editable, field }: { node: FlowNode; editable: boolean; field: (f: FieldDef) => ReactNode }) {
  const mode = node.config.memory || 'Off';
  const { status } = useMemoryStatus();
  const ok = !!status && status.healthy;
  return (
    <fieldset className="fs" disabled={!editable}>
      <div className="seg" role="radiogroup" aria-label="Memory">
        {MEMORY_OPTS.map(o => (
          <button key={o} type="button" role="radio" aria-checked={mode === o} className={mode === o ? 'on' : ''} onClick={() => setConfig(node.id, 'memory', o)}>{o}</button>
        ))}
      </div>
      <small className="muted" style={{ display: 'block', margin: '6px 0 10px' }}>{MEMORY_HELP[mode] ?? ''}</small>
      {mode === 'Per contact' && field({ k: 'memoryKey', l: 'Remember per', ph: '{{trigger.email}}', cls: 'mono', req: true, h: 'Who the memory belongs to, usually an email or contact id from an earlier step.' })}
      {mode !== 'Off' && (
        <div className={'memline' + (ok ? ' ok' : '')}><span className={'mdot' + (ok ? ' ok' : status ? ' warn' : '')} />{memoryLine(status)}</div>
      )}
    </fieldset>
  );
}
