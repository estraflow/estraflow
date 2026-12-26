/** Version history: published versions of the open workflow, a read-only comparison with the draft, and restore. */
import { useState } from 'react';
import { STEPS, type WorkflowDoc } from '@estraflow/core';
import { useStore } from '../state/store';
import { can, closeModal, errMsg, restoreVersion } from '../state/actions';
import { api } from '../api';
import { timeAgo } from '../lib/util';
import { Modal, NotAvailable, StepIc, useLoad } from './common';

interface Diff { added: string[]; removed: string[]; changed: string[]; edges: number }
function diffDocs(from: WorkflowDoc, to: WorkflowDoc): Diff {
  const label = (n: { type: string; key: string }) => `${STEPS[n.type]?.label ?? n.type} (${n.key})`;
  const a = new Map(from.nodes.map(n => [n.id, n])), b = new Map(to.nodes.map(n => [n.id, n]));
  const added = to.nodes.filter(n => !a.has(n.id)).map(label);
  const removed = from.nodes.filter(n => !b.has(n.id)).map(label);
  const changed = to.nodes.filter(n => { const o = a.get(n.id); return o && (o.type !== n.type || o.key !== n.key || JSON.stringify(o.config) !== JSON.stringify(n.config)); }).map(label);
  const ek = (d: WorkflowDoc) => new Set(d.edges.map(e => `${e.from}>${e.port}>${e.to}`));
  const ea = ek(from), eb = ek(to);
  const edges = [...ea].filter(x => !eb.has(x)).length + [...eb].filter(x => !ea.has(x)).length;
  return { added, removed, changed, edges };
}

export function VersionsModal() {
  const wf = useStore(s => s.wf);
  const list = useLoad(() => (wf ? api.versions(wf.id) : Promise.resolve([])), [wf?.id]);
  const [sel, setSel] = useState<number | null>(null);
  const [doc, setDoc] = useState<WorkflowDoc | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!wf) return null;
  const pick = async (v: number) => {
    setSel(v); setDoc(null); setLoadErr(null);
    try { setDoc((await api.version(wf.id, v)).doc); } catch (e) { setLoadErr(errMsg(e)); }
  };
  const restore = async () => {
    if (sel == null) return;
    setBusy(true);
    const ok = await restoreVersion(sel);
    setBusy(false);
    if (ok) closeModal();
  };
  const d = doc ? diffDocs(doc, wf.doc) : null;
  const same = d && !d.added.length && !d.removed.length && !d.changed.length && !d.edges;
  return (
    <Modal title={`Version history · ${wf.name}`} onClose={closeModal}>
      {list.missing ? <NotAvailable what="Version history" /> : list.error ? <p className="errbox">{list.error}</p> : !list.data ? <p className="muted">Loading…</p> : !list.data.length ? (
        <p className="muted">No published versions yet. Each time you publish, the version is kept here so you can look back or restore it.</p>
      ) : (
        <div className="versions">
          <div className="vlist" role="listbox" aria-label="Versions">
            {list.data.map(v => (
              <button key={v.version} role="option" aria-selected={sel === v.version} className={'vrow' + (sel === v.version ? ' on' : '')} onClick={() => void pick(v.version)}>
                <b>v{v.version}</b>{wf.liveVersion === v.version && <span className="tagpill ok">Live</span>}
                <span className="muted small">{timeAgo(v.publishedAt)}{v.publishedBy ? ` · ${v.publishedBy}` : ''}</span>
              </button>
            ))}
          </div>
          <div className="vdetail">
            {sel == null ? <p className="muted">Pick a version to compare it with your current draft.</p> : loadErr ? <p className="errbox">{loadErr}</p> : !doc || !d ? <p className="muted">Loading v{sel}…</p> : (
              <>
                <h4 style={{ margin: '0 0 8px' }}>v{sel} compared with your draft</h4>
                {same ? <p className="muted">Your draft is the same as this version.</p> : (
                  <ul className="vdiff">
                    {d.added.map(x => <li key={'a' + x} className="add">+ Added in draft: {x}</li>)}
                    {d.removed.map(x => <li key={'r' + x} className="del">− Not in draft: {x}</li>)}
                    {d.changed.map(x => <li key={'c' + x} className="chg">~ Changed: {x}</li>)}
                    {d.edges > 0 && <li className="chg">~ {d.edges} connection{d.edges === 1 ? '' : 's'} differ</li>}
                  </ul>
                )}
                <div className="tlabel">Steps in v{sel}</div>
                <div className="vsteps">{doc.nodes.map(n => <div key={n.id} className="vstep"><StepIc type={n.type} /><span>{STEPS[n.type]?.label ?? n.type}</span><code className="muted">{n.key}</code></div>)}</div>
                {can('editor') && (
                  <div className="row" style={{ marginTop: 14 }}>
                    <button className="btn primary" disabled={busy || !!same} onClick={() => void restore()}>{busy ? 'Restoring…' : `Restore v${sel} into the draft`}</button>
                    <span className="muted small" style={{ alignSelf: 'center' }}>Your draft changes; the live version stays until you publish.</span>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
