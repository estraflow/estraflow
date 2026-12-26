/** Runs page (#/runs): run history across the workspace, with filters. */
import { useEffect, useState } from 'react';
import { useStore } from '../state/store';
import { errMsg, go, openContextMenu } from '../state/actions';
import { api, isMissing, type RunListItem } from '../api';
import { timeAgo } from '../lib/util';
import { ErrorNote, NotAvailable, Page, copyText } from './common';

const STATUS: Record<string, string> = { running: 'Running', waiting: 'Waiting for approval', success: 'Succeeded', failed: 'Failed', stopped: 'Stopped' };
const PAGE = 50;

export function RunsPage() {
  const me = useStore(s => s.me);
  const workflows = useStore(s => s.workflows);
  const [status, setStatus] = useState('');
  const [workflowId, setWorkflowId] = useState('');
  const [mode, setMode] = useState('');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<RunListItem[]>([]);
  const [busy, setBusy] = useState(true);
  const [more, setMore] = useState(false);
  const [missing, setMissing] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => { const t = setTimeout(() => setQuery(q.trim()), 300); return () => clearTimeout(t); }, [q]);

  const load = async (before?: string) => {
    setBusy(true);
    try {
      const r = await api.allRuns({ status, workflowId, mode, q: query, limit: PAGE, before });
      setRows(p => (before ? [...p, ...r] : r)); setMore(r.length === PAGE); setErr(null); setMissing(false);
    } catch (e) { if (isMissing(e)) setMissing(true); else setErr(errMsg(e)); }
    setBusy(false);
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [status, workflowId, mode, query, me?.workspace.id]);

  const filtered = status || workflowId || mode || query;
  return (
    <Page title="Runs" sub="Every run in this workspace: tests from the editor and live runs from triggers, the API and AI apps." wide
      actions={<button className="btn" onClick={() => void load()} disabled={busy}>Refresh</button>}>
      <div className="filters" role="search">
        <input className="search" style={{ margin: 0, flex: 2 }} placeholder="Search runs…" aria-label="Search runs" value={q} onChange={e => setQ(e.target.value)} />
        <select className="btn" aria-label="Status" value={status} onChange={e => setStatus(e.target.value)}>
          <option value="">Any status</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select className="btn" aria-label="Workflow" value={workflowId} onChange={e => setWorkflowId(e.target.value)}>
          <option value="">All workflows</option>{workflows.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select>
        <select className="btn" aria-label="Test or live" value={mode} onChange={e => setMode(e.target.value)}>
          <option value="">Test and live</option><option value="test">Test runs</option><option value="live">Live runs</option>
        </select>
      </div>
      {missing ? <NotAvailable what="Workspace run history" /> : err ? <ErrorNote error={err} onRetry={() => void load()} /> : (
        <div className="wlist" role="table" aria-label="Runs">
          <div className="wlist-head runs-grid" role="row"><span role="columnheader">Workflow</span><span role="columnheader">Status</span><span role="columnheader">Kind</span><span role="columnheader">Started by</span><span role="columnheader">Started</span><span role="columnheader">Took</span></div>
          {rows.map(r => (
            <div key={r.id} className="wrow runs-grid" role="row" tabIndex={0} onClick={() => go(`/w/${encodeURIComponent(r.workflowId)}?run=${encodeURIComponent(r.id)}`)}
              onContextMenu={e => openContextMenu(e, [
                { label: 'Open this run', run: () => go(`/w/${encodeURIComponent(r.workflowId)}?run=${encodeURIComponent(r.id)}`) },
                { label: 'Open the workflow', run: () => go(`/w/${encodeURIComponent(r.workflowId)}`) },
                { label: 'Copy link', run: () => void copyText(`${location.origin}/#/w/${encodeURIComponent(r.workflowId)}?run=${encodeURIComponent(r.id)}`, 'Link copied') },
              ])}
              onKeyDown={e => { if (e.key === 'Enter') go(`/w/${encodeURIComponent(r.workflowId)}?run=${encodeURIComponent(r.id)}`); }}>
              <div><div className="wname">{r.workflowName || 'Workflow'}</div><div className="wsub">v{r.version} · <code>{r.id.slice(0, 8)}</code></div></div>
              <div><span className={'pill ' + r.status}>{STATUS[r.status] ?? r.status}</span></div>
              <div className="small">{r.mode === 'live' ? 'Live' : 'Test'}</div>
              <div className="small muted">{r.source || '—'}</div>
              <div className="small muted" title={new Date(r.startedAt).toLocaleString()}>{timeAgo(r.startedAt)}</div>
              <div className="small muted">{r.ms != null ? (r.ms / 1000).toFixed(1) + 's' : r.status === 'running' || r.status === 'waiting' ? '…' : '—'}</div>
            </div>
          ))}
          {!rows.length && <div className="wrow" style={{ cursor: 'default', gridTemplateColumns: '1fr' }}><span className="muted">{busy ? 'Loading…' : filtered ? 'No runs match these filters.' : 'No runs yet. Open a workflow and press Run test.'}</span></div>}
        </div>
      )}
      {more && !busy && <div className="row" style={{ marginTop: 12 }}><button className="btn" onClick={() => void load(rows[rows.length - 1]?.startedAt)}>Load older runs</button></div>}
    </Page>
  );
}
