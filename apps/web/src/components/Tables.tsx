/** Data tables page (#/tables, #/tables/<id>): small tables workflows read and write between runs. */
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { DataRow, DataTable } from '@estraflow/core';
import { useStore } from '../state/store';
import { can, errMsg, go, openContextMenu, toast } from '../state/actions';
import { api, isMissing } from '../api';
import { timeAgo } from '../lib/util';
import { ErrorNote, NotAvailable, Page, useLoad } from './common';

export function TablesPage() {
  const id = useStore(s => s.tableId);
  return id ? <TableView key={id} id={id} /> : <TableList />;
}

function TableList() {
  const me = useStore(s => s.me);
  const list = useLoad(() => api.tables(), [me?.workspace.id]);
  const editor = can('editor');
  const [name, setName] = useState('');
  const [cols, setCols] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return toast('Give the list a name.');
    setBusy(true);
    try {
      const t = await api.createTable(name.trim(), cols.split(',').map(c => c.trim()).filter(Boolean));
      setName(''); setCols(''); go('/tables/' + encodeURIComponent(t.id));
    } catch (er) { toast(errMsg(er)); }
    setBusy(false);
  };
  const del = async (t: DataTable) => {
    if (confirm !== t.id) { setConfirm(t.id); setTimeout(() => setConfirm(c => (c === t.id ? null : c)), 4000); return; }
    try { await api.deleteTable(t.id); list.setData(p => (p ?? []).filter(x => x.id !== t.id)); toast(`Deleted the “${t.name}” table.`); } catch (er) { toast(errMsg(er)); }
    setConfirm(null);
  };
  if (list.missing) return <Page title="Lists"><NotAvailable what="Lists" /></Page>;
  return (
    <Page title="Lists" sub={<>Things your automations remember: leads you have seen, invoices you have sent. Automations add to them with “Save → A list in EstraFlow”.</>}>
      {editor && (
        <form className="scard row" style={{ alignItems: 'flex-end' }} onSubmit={e => void create(e)}>
          <label className="field" style={{ flex: 1, margin: 0 }}><span>New list</span><input value={name} placeholder="Leads" onChange={e => setName(e.target.value)} /></label>
          <label className="field" style={{ flex: 2, margin: 0 }}><span>Columns (optional, comma separated)</span><input value={cols} placeholder="email, name, status" onChange={e => setCols(e.target.value)} /></label>
          <button className="btn primary" disabled={busy}>{busy ? 'Creating…' : 'Create list'}</button>
        </form>
      )}
      {list.error ? <ErrorNote error={list.error} onRetry={list.reload} /> : (
        <div className="wlist">
          <div className="wlist-head tables-grid"><span>Table</span><span>Columns</span><span>Rows</span><span>Created</span><span /></div>
          {(list.data ?? []).map(t => (
            <div key={t.id} className="wrow tables-grid" tabIndex={0} onClick={() => go('/tables/' + encodeURIComponent(t.id))} onKeyDown={e => { if (e.key === 'Enter') go('/tables/' + encodeURIComponent(t.id)); }}>
              <div className="wname">{t.name}</div>
              <div className="small muted">{t.columns.join(', ') || '—'}</div>
              <div className="small">{t.rows ?? '—'}</div>
              <div className="small muted">{timeAgo(t.createdAt)}</div>
              <div onClick={e => e.stopPropagation()}>{editor && <button className="btn small danger" onClick={() => void del(t)}>{confirm === t.id ? 'Click to confirm' : 'Delete'}</button>}</div>
            </div>
          ))}
          {!list.data?.length && <div className="wrow" style={{ cursor: 'default', gridTemplateColumns: '1fr' }}><span className="muted">{list.loading ? 'Loading…' : 'No lists yet. Create one here, or let an automation create it.'}</span></div>}
        </div>
      )}
    </Page>
  );
}

/** Turn typed text into a value: numbers and true/false keep their type, everything else stays text. */
function parseCell(v: string): unknown {
  const t = v.trim();
  if (t === '') return '';
  if (/^-?\d+(\.\d+)?$/.test(t) && t.length < 16) return Number(t);
  if (t === 'true' || t === 'false') return t === 'true';
  if (/^[[{]/.test(t)) { try { return JSON.parse(t); } catch { /* keep as text */ } }
  return v;
}
const showCell = (v: unknown): string => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

function csv(cols: string[], rows: DataRow[]): string {
  const esc = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return [cols.map(esc).join(','), ...rows.map(r => cols.map(c => esc(showCell(r.data[c]))).join(','))].join('\r\n');
}

function TableView({ id }: { id: string }) {
  const tables = useLoad(() => api.tables(), [id]);
  const [rows, setRows] = useState<DataRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [extraCols, setExtraCols] = useState<string[]>([]);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [newCol, setNewCol] = useState('');
  const editor = can('editor');
  const table = tables.data?.find(t => t.id === id);

  const load = async () => {
    try {
      const r = await api.rows(id);
      setRows([...(Array.isArray(r) ? r : r.rows ?? [])].sort((x, y) => x.id - y.id)); setErr(null);
    } catch (e) { if (isMissing(e)) setMissing(true); else setErr(errMsg(e)); }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [id]);

  const cols = useMemo(() => {
    const s = new Set<string>(table?.columns ?? []);
    for (const r of rows ?? []) for (const k of Object.keys(r.data ?? {})) s.add(k);
    for (const c of extraCols) s.add(c);
    return [...s];
  }, [table, rows, extraCols]);

  const saveCell = async (r: DataRow, col: string, text: string) => {
    if (showCell(r.data[col]) === text) return;
    const data = { ...r.data, [col]: parseCell(text) };
    setRows(p => (p ?? []).map(x => (x.id === r.id ? { ...x, data } : x)));
    try { const u = await api.updateRow(id, r.id, data); if (u && typeof u === 'object' && 'id' in u) setRows(p => (p ?? []).map(x => (x.id === r.id ? u : x))); }
    catch (e) { toast(errMsg(e)); void load(); }
  };
  const addRow = async (e: FormEvent) => {
    e.preventDefault();
    const data: Record<string, unknown> = {};
    for (const c of cols) if ((draft[c] ?? '').trim() !== '') data[c] = parseCell(draft[c]);
    if (!Object.keys(data).length) return toast('Fill in at least one cell.');
    try { const r = await api.addRow(id, data); setRows(p => [...(p ?? []), r && typeof r === 'object' && 'id' in r ? r : { id: Date.now(), data, createdAt: '', updatedAt: '' }]); setDraft({}); }
    catch (er) { toast(errMsg(er)); }
  };
  const delRow = async (r: DataRow) => {
    setRows(p => (p ?? []).filter(x => x.id !== r.id));
    try { await api.deleteRow(id, r.id); toast('Row deleted.'); } catch (e) { toast(errMsg(e)); void load(); }
  };
  const dupRow = async (r: DataRow) => {
    try { const n = await api.addRow(id, { ...r.data }); setRows(p => [...(p ?? []), n && typeof n === 'object' && 'id' in n ? n : { ...r, id: Date.now() }]); toast('Row duplicated.'); }
    catch (e) { toast(errMsg(e)); }
  };
  const exportCsv = () => {
    // The server export includes every row; fall back to the rows on screen.
    if (rows && rows.length >= 200) { window.open(`/api/tables/${encodeURIComponent(id)}/export.csv`, '_blank'); return; }
    const url = URL.createObjectURL(new Blob([csv(cols, rows ?? [])], { type: 'text/csv' }));
    const a = document.createElement('a'); a.href = url; a.download = `${(table?.name ?? 'table').replace(/[^\w-]+/g, '_')}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const addCol = (e: FormEvent) => {
    e.preventDefault();
    const c = newCol.trim(); if (!c) return;
    if (cols.includes(c)) return toast('That column already exists.');
    setExtraCols(x => [...x, c]); setNewCol('');
    toast('Column added. It is saved when a row has a value in it.');
  };

  if (missing) return <Page title="Lists"><NotAvailable what="Lists" /></Page>;
  return (
    <Page title={<><button className="crumb" style={{ fontSize: 'inherit', padding: 0 }} onClick={() => go('/tables')}>Lists</button> <span className="slash">/</span> {table?.name ?? '…'}</>} wide
      sub={rows ? `${rows.length} ${rows.length === 1 ? 'row' : 'rows'} · click a cell to edit it` : undefined}
      actions={<><button className="btn" onClick={exportCsv} disabled={!rows?.length}>Export CSV</button><button className="btn" onClick={() => void load()}>Refresh</button></>}>
      {err && <ErrorNote error={err} onRetry={() => void load()} />}
      {!rows ? <p className="muted">Loading…</p> : (
        <div className="gridwrap">
          <table className="dgrid">
            <thead><tr><th className="rid">#</th>{cols.map(c => <th key={c}>{c}</th>)}<th className="act">
              {editor && <form onSubmit={addCol} className="addcol"><input placeholder="+ column" aria-label="New column name" value={newCol} onChange={e => setNewCol(e.target.value)} /></form>}
            </th></tr></thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.id} data-row={r.id} onContextMenu={e => openContextMenu(e, [
                  { label: 'Edit', edit: true, run: () => (document.querySelector(`tr[data-row="${r.id}"] input`) as HTMLInputElement | null)?.focus() },
                  { label: 'Duplicate row', edit: true, run: () => void dupRow(r) },
                  'sep',
                  { label: 'Delete row', danger: true, edit: true, run: () => void delRow(r) },
                ])}>
                  <td className="rid">{r.id}</td>
                  {cols.map(c => (
                    <td key={c}>{editor
                      ? <input aria-label={`${c} in row ${r.id}`} defaultValue={showCell(r.data[c])} key={showCell(r.data[c])}
                          onBlur={e => void saveCell(r, c, e.target.value)} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { (e.target as HTMLInputElement).value = showCell(r.data[c]); (e.target as HTMLInputElement).blur(); } }} />
                      : <span>{showCell(r.data[c])}</span>}</td>
                  ))}
                  <td className="act">{editor && <button className="btn small danger" aria-label={`Delete row ${r.id}`} onClick={() => void delRow(r)}>✕</button>}</td>
                </tr>
              ))}
              {editor && (
                <tr className="newrow">
                  <td className="rid">+</td>
                  {cols.map(c => <td key={c}><input aria-label={`New ${c}`} placeholder={c} value={draft[c] ?? ''} onChange={e => setDraft(d => ({ ...d, [c]: e.target.value }))} onKeyDown={e => { if (e.key === 'Enter') void addRow(e); }} /></td>)}
                  <td className="act"><button className="btn small primary" onClick={e => void addRow(e)} disabled={!cols.length}>Add</button></td>
                </tr>
              )}
            </tbody>
          </table>
          {!cols.length && <p className="muted" style={{ padding: 12 }}>This table has no columns yet. Add one with “+ column”.</p>}
        </div>
      )}
    </Page>
  );
}
