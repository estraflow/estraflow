import { memo, useCallback, useEffect, useMemo, useReducer, useRef, type DragEvent, type MouseEvent as RMouseEvent } from 'react';
import {
  Background, BackgroundVariant, Handle, Position, ReactFlow, ReactFlowProvider, useReactFlow,
  type Connection as RFConnection, type Edge, type EdgeProps, type Node, type NodeChange, type NodeProps, type IsValidConnection,
} from '@xyflow/react';
import { NODE_H, NODE_W, STEPS, explainStep, nodeIssues, portsOf, stepColor, type FlowNode } from '@estraflow/core';
import { useStore } from '../state/store';
import {
  addNodeAt, can, canConnect, connect, copyNodes, deleteSelected, disconnectNode, duplicateSelected, fitView, flowApi, focusRename,
  hasClipboard, moveNodes, openAddAtPicker, openAddPicker, openContextMenu, openInsertPicker, openModal, pasteNodes,
  redo, select, startWith, tidy, undo,
} from '../state/actions';
import { edgeStatuses, nodeStatuses, statusLabel, type EdgeRunStatus, type NodeRunStatus } from '../state/derive';
import { setState, type MenuItem } from '../state/store';
import { copyText } from './common';
import { parseTools, toolLook, useAgentTools, type AgentToolInfo, type ToolLook } from '../lib/agent';

export const DND_TYPE = 'application/x-estraflow-step';

interface ToolChip { id: string; look: ToolLook; writes: boolean; available: boolean; reason?: string }
type StepData = { node: FlowNode; note?: string; status?: NodeRunStatus; ms?: number | null; issue?: string; sel: boolean; free: string[]; ports: string[]; explain: string; tools?: ToolChip[] };
const AGENT_W = 256, AGENT_H = 78, MAX_CHIPS = 6;
type StepNode = Node<StepData, 'step'>;
type EdgeData = { status?: EdgeRunStatus };
type StepEdge = Edge<EdgeData, 'flow'>;

const StepNodeView = memo(function StepNodeView({ id, data }: NodeProps<StepNode>) {
  const { node, status, ms, issue, note, sel, free, ports, explain, tools } = data;
  const multi = ports.length > 1 || ports[0] !== 'out';
  const agent = !!tools;
  const h = agent ? Math.max(AGENT_H, nodeHeight(ports.length)) : nodeHeight(ports.length);
  const top = (i: number) => (ports.length === 1 ? h / 2 - 6 : Math.round(14 + (i * (h - 28 - 12)) / (ports.length - 1)));
  const T = STEPS[node.type];
  let sub = '';
  try { sub = T?.sub ? T.sub(node.config) ?? '' : ''; } catch { sub = ''; }
  const cls = ['node'];
  if (T?.trigger) cls.push('trigger');
  if (issue && !status) cls.push('has-issue');
  if (sel) cls.push('sel');
  if (status) cls.push('s-' + (status === 'rejected' ? 'error' : status));
  if (agent) cls.push('agent');
  if (agent && tools.length) cls.push('has-tools');
  return (
    <div className={cls.join(' ') + (multi ? ' multi' : '')} style={agent ? { height: h, width: AGENT_W } : h !== NODE_H ? { height: h } : undefined}>
      {!T?.trigger && <Handle type="target" position={Position.Left} id="in" className="port in" style={{ top: h / 2 - 6 }} />}
      <div className="ic" style={{ background: stepColor(node.type) }} aria-hidden="true">{T?.glyph ?? '?'}</div>
      <div className="nt">
        <div className="title">{agent && <span className="agent-badge">Agent</span>}{T?.label ?? node.type}</div>
        <div className="sub"><code>{node.key}</code>{issue ? <> · <span className="warn">⚠ {issue}</span></> : note ? <> · <span className="softwarn">{note}</span></> : sub ? ' · ' + sub : ''}</div>
      </div>
      <div className="st">{statusLabel(status, ms)}</div>
      {agent
        ? <div className="agent-below"><AgentChips nodeId={id} tools={tools} />{explain && <div className="explain" title={explain}>{explain}</div>}</div>
        : explain && <div className="explain" title={explain}>{explain}</div>}
      {ports.map((pt, i) => (
        <span key={pt}>
          <Handle type="source" position={Position.Right} id={pt} className={'port out p-' + portClass(pt)} style={{ top: top(i) }} title={portLabel(pt)} />
          {multi && <span className={'plabel p-' + portClass(pt)} style={{ top: top(i) - 2 }}>{portLabel(pt)}</span>}
        </span>
      ))}
      {can('editor') && free.map(pt => (
        <button key={pt} className="addnext nodrag nopan" style={{ top: top(ports.indexOf(pt)) - 5 }} title={`Add the next step${pt !== 'out' ? ` (${portLabel(pt)})` : ''}`} aria-label={`Add the next step after ${node.key}${pt !== 'out' ? ` (${portLabel(pt)})` : ''}`}
          onClick={e => { e.stopPropagation(); openAddPicker(id, pt, e.currentTarget.getBoundingClientRect()); }}>+</button>
      ))}
    </div>
  );
});

/** The agent's tools, hanging below its card. Clicking one opens the agent's tool settings. */
function AgentChips({ nodeId, tools }: { nodeId: string; tools: ToolChip[] }) {
  const open = (e: RMouseEvent) => {
    e.stopPropagation();
    select({ node: nodeId });
    setState(s => ({ agentFocus: { node: nodeId, section: 'tools', n: (s.agentFocus?.n ?? 0) + 1 } }));
  };
  if (!tools.length) {
    return <div className="agent-tools nodrag nopan"><button className="atool add" onClick={open} title="Choose the tools this agent may use">+ Add tools</button></div>;
  }
  const shown = tools.slice(0, MAX_CHIPS);
  return (
    <div className="agent-tools nodrag nopan" aria-label="Agent tools">
      {shown.map(t => (
        <button key={t.id} className={'atool' + (t.available ? '' : ' off')} onClick={open}
          title={`${t.look.label}${t.writes ? ' · changes data' : ''}${t.available ? '' : ` · ${t.reason ?? 'not available'}`}`}>
          <span className="aic" style={{ background: t.look.color }} aria-hidden="true">{t.look.glyph}</span>
          <span className="an">{t.look.short}</span>
          {!t.available ? <LockIcon /> : t.writes ? <PenIcon /> : null}
        </button>
      ))}
      {tools.length > MAX_CHIPS && <button className="atool more" onClick={open} title={tools.slice(MAX_CHIPS).map(t => t.look.label).join(', ')}>+{tools.length - MAX_CHIPS}</button>}
    </div>
  );
}
const PenIcon = () => <svg className="aw" width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-label="changes data"><path d="M4 20h4L19 9l-4-4L4 16z" /></svg>;
const LockIcon = () => <svg className="aw lock" width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-label="not available"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>;

/** Taller cards for steps with many paths (switch cases), so each handle has room. */
const nodeHeight = (ports: number): number => Math.max(NODE_H, 28 + ports * 20);
const portLabel = (pt: string): string => (pt === 'true' ? 'yes' : pt === 'false' ? 'no' : pt === 'out' ? 'next' : pt);
const portClass = (pt: string): string => (['true', 'false', 'error', 'other', 'each', 'done'].includes(pt) ? pt : 'case');

function FlowEdgeView({ id, sourceX, sourceY, targetX, targetY, selected, data }: EdgeProps<StepEdge>) {
  const dx = Math.max(50, Math.abs(targetX - sourceX) / 2);
  const d = `M${sourceX},${sourceY} C${sourceX + dx},${sourceY} ${targetX - dx},${targetY} ${targetX},${targetY}`;
  const mx = 0.125 * sourceX + 0.375 * (sourceX + dx) + 0.375 * (targetX - dx) + 0.125 * targetX;
  const my = (sourceY + targetY) / 2;
  const cls = ['edge'];
  if (selected) cls.push('sel');
  if (data?.status) cls.push(data.status);
  return (
    <>
      <path className={cls.join(' ')} d={d} />
      <path className="edge-hit" d={d} />
      <g className={'edge-add' + (selected ? ' show' : '')} transform={`translate(${mx},${my})`} role="button" aria-label="Insert a step here"
        onClick={e => { e.stopPropagation(); openInsertPicker(id, e.clientX, e.clientY); }}>
        <circle r={10} /><text>+</text>
      </g>
    </>
  );
}

function agentChips(n: FlowNode, info: Map<string, AgentToolInfo>): ToolChip[] {
  return parseTools(n.config.tools).map(id => {
    const i = info.get(id);
    const mcp = id.startsWith('mcp:');
    return { id, look: toolLook(id, i), writes: i?.writes ?? (mcp || id.startsWith('workflow:')), available: i ? i.available : true, reason: i?.reason };
  });
}

/** Right-click menu for a step on the canvas. */
function stepMenu(n: FlowNode, e: { clientX: number; clientY: number }): MenuItem[] {
  const T = STEPS[n.type];
  const ports = T ? portsOf(n.type, n.config) : ['out'];
  return [
    { label: 'Open settings', run: () => select({ node: n.id }) },
    ...(n.type === 'ai.agent' ? [{ label: 'Test chat', run: () => setState({ agentChat: n.id }) }] : []),
    { label: 'Add step after…', edit: true, run: () => openAddPicker(n.id, ports.find(p => p !== 'error') ?? 'out', new DOMRect(e.clientX, e.clientY, 0, 0)) },
    'sep',
    { label: 'Duplicate', kbd: '⌘D', edit: true, disabled: !!T?.trigger, run: duplicateSelected },
    { label: 'Copy', kbd: '⌘C', run: () => copyNodes([n.id]) },
    { label: `Copy reference {{${n.key}}}`, run: () => void copyText(`{{${n.key}}}`, 'Reference copied') },
    { label: 'Rename', edit: true, run: () => focusRename(n.id) },
    'sep',
    { label: 'Disconnect inputs', edit: true, disabled: !!T?.trigger, run: () => disconnectNode(n.id, 'in') },
    { label: 'Disconnect outputs', edit: true, run: () => disconnectNode(n.id, 'out') },
    'sep',
    { label: 'Delete', kbd: 'Del', danger: true, edit: true, run: deleteSelected },
  ];
}

const nodeTypes = { step: StepNodeView };
const edgeTypes = { flow: FlowEdgeView };
const EMPTY_TRIGGERS = ['trigger.manual', 'trigger.schedule', 'trigger.form', 'trigger.webhook', 'trigger.api', 'trigger.chat', 'trigger.mailbox', 'trigger.outlook', 'trigger.razorpay'].filter(k => STEPS[k]);

export function Canvas() {
  const wf = useStore(s => s.wf);
  if (!wf) return <div className="canvas" />;
  return <ReactFlowProvider key={wf.id}><CanvasInner /></ReactFlowProvider>;
}

function CanvasInner() {
  const wf = useStore(s => s.wf)!;
  const conns = useStore(s => s.connections);
  const sel = useStore(s => s.sel);
  const run = useStore(s => s.run);
  const showStatuses = useStore(s => s.showStatuses);
  const rf = useReactFlow<StepNode, StepEdge>();
  const { tools: toolList } = useAgentTools(wf.id);
  const toolInfo = useMemo(() => new Map<string, AgentToolInfo>(toolList.map(t => [t.id, t])), [toolList]);
  const wrap = useRef<HTMLDivElement>(null);
  const measured = useRef(new Map<string, { width: number; height: number }>());
  const [, bump] = useReducer((x: number) => x + 1, 0);
  const doc = wf.doc;
  const editable = useStore(s => !!s.me && can('editor', s));

  useEffect(() => {
    flowApi.current = {
      fit: () => { void rf.fitView({ padding: 0.12, maxZoom: 1.1, minZoom: 0.35, duration: 200 }); },
      zoomIn: () => { void rf.zoomIn({ duration: 150 }); },
      zoomOut: () => { void rf.zoomOut({ duration: 150 }); },
      center: () => {
        const r = wrap.current?.getBoundingClientRect();
        if (!r) return { x: 300, y: 220 };
        return rf.screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
      },
      setViewport: v => { void rf.setViewport(v, { duration: 150 }); },
      height: () => wrap.current?.clientHeight ?? 600,
    };
    return () => { flowApi.current = null; };
  }, [rf]);

  const nst = useMemo(() => (showStatuses ? nodeStatuses(run, doc) : {}), [showStatuses, run, doc]);
  const est = useMemo(() => (showStatuses ? edgeStatuses(run, doc) : {}), [showStatuses, run, doc]);
  const selNode = sel && 'node' in sel ? sel.node : null;
  const selEdge = sel && 'edge' in sel ? sel.edge : null;

  const nodes: StepNode[] = useMemo(() => doc.nodes.map(n => {
    const T = STEPS[n.type];
    const all = nodeIssues(doc, n, conns);
    const hard = all.filter(i => !i.soft);
    const soft = all.find(i => i.soft && i.short);
    const ports = T ? portsOf(n.type, n.config) : ['out'];
    const free = ports.filter(pt => !doc.edges.some(e => e.from === n.id && e.port === pt));
    const st = nst[n.id];
    return {
      id: n.id, type: 'step', position: { x: n.x, y: n.y },
      data: { node: n, status: st?.status, ms: st?.ms, issue: hard[0] ? (hard[0].short || hard[0].text) : undefined, note: soft?.short, sel: selNode === n.id, free, ports, explain: T ? explainStep(doc, n) : '', tools: n.type === 'ai.agent' ? agentChips(n, toolInfo) : undefined },
      selected: selNode === n.id,
      measured: measured.current.get(n.id),
    };
  }), [doc, conns, nst, selNode, toolInfo]);

  const edges: StepEdge[] = useMemo(() => doc.edges
    .filter(e => {
      const src = doc.nodes.find(n => n.id === e.from);
      // Edges from a path that no longer exists (a removed switch case) are hidden.
      return !!src && doc.nodes.some(n => n.id === e.to) && (!STEPS[src.type] || portsOf(src.type, src.config).includes(e.port));
    })
    .map(e => ({ id: e.id, source: e.from, target: e.to, sourceHandle: e.port, targetHandle: 'in', type: 'flow', selected: selEdge === e.id, data: { status: est[e.id] } })),
  [doc, est, selEdge]);

  const onNodesChange = useCallback((changes: NodeChange<StepNode>[]) => {
    const moves: { id: string; x: number; y: number }[] = [];
    let resized = false;
    for (const c of changes) {
      if (c.type === 'position' && c.position) moves.push({ id: c.id, x: c.position.x, y: c.position.y });
      else if (c.type === 'dimensions' && c.dimensions) { measured.current.set(c.id, c.dimensions); resized = true; }
    }
    if (moves.length) moveNodes(moves);
    else if (resized) bump();
  }, []);

  const isValidConnection: IsValidConnection<StepEdge> = useCallback(
    (c: RFConnection | StepEdge) => canConnect(c.source, c.sourceHandle ?? 'out', c.target), []);
  const onConnect = useCallback((c: RFConnection) => connect(c.source, c.sourceHandle ?? 'out', c.target), []);

  const onDrop = (e: DragEvent) => {
    const type = e.dataTransfer.getData(DND_TYPE);
    if (!type || !STEPS[type]) return;
    e.preventDefault();
    const p = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    addNodeAt(type, p.x - NODE_W / 2, p.y - NODE_H / 2);
  };

  return (
    <div className="canvas" ref={wrap} onDragOver={e => { if (e.dataTransfer.types.includes(DND_TYPE)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }} onDrop={onDrop}>
      <ReactFlow<StepNode, StepEdge>
        nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        nodesDraggable={editable} nodesConnectable={editable}
        onConnect={onConnect} isValidConnection={isValidConnection}
        onNodeClick={(_, n) => select({ node: n.id })}
        onEdgeClick={(_, e) => select({ edge: e.id })}
        onPaneClick={() => select(null)}
        onNodeContextMenu={(e, n) => { select({ node: n.id }); openContextMenu(e, stepMenu(n.data.node, e)); }}
        onEdgeContextMenu={(e, ed) => { select({ edge: ed.id }); openContextMenu(e, [
          { label: 'Insert step here…', edit: true, run: () => openInsertPicker(ed.id, e.clientX, e.clientY) },
          'sep',
          { label: 'Delete connection', kbd: 'Del', danger: true, edit: true, run: deleteSelected },
        ]); }}
        onPaneContextMenu={e => {
          const flow = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
          openContextMenu(e, [
            { label: 'Add step here…', edit: true, run: () => openAddAtPicker({ x: e.clientX, y: e.clientY }, flow) },
            { label: 'Paste', kbd: '⌘V', edit: true, disabled: !hasClipboard(), run: () => pasteNodes({ x: flow.x - NODE_W / 2, y: flow.y - NODE_H / 2 }) },
            'sep',
            { label: 'Tidy up', kbd: '⇧T', edit: true, run: tidy },
            { label: 'Fit to screen', kbd: '⇧1', run: fitView },
            'sep',
            { label: 'Undo', kbd: '⌘Z', edit: true, run: undo },
            { label: 'Redo', kbd: '⇧⌘Z', edit: true, run: redo },
          ]);
        }}
        fitView fitViewOptions={{ padding: 0.12, maxZoom: 1.1, minZoom: 0.35 }}
        defaultViewport={{ x: 40, y: 40, zoom: 1 }}
        minZoom={0.35} maxZoom={1.6}
        panOnScroll zoomOnScroll={false} zoomOnPinch zoomOnDoubleClick={false}
        snapToGrid snapGrid={[10, 10]} nodeDragThreshold={3}
        deleteKeyCode={null} selectionKeyCode={null} multiSelectionKeyCode={null} selectNodesOnDrag={false}
        connectionRadius={28} elevateEdgesOnSelect={false}
        attributionPosition="top-right"
        aria-label="Workflow canvas"
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} />
      </ReactFlow>
      {!doc.nodes.length && (
        <div className="empty">
          <div className="box">
            <h3>How should this workflow start?</h3>
            <p>Pick a trigger. You can change it later.</p>
            <div className="trigpick">
              {EMPTY_TRIGGERS.map(k => (
                <button key={k} onClick={() => startWith(k)}>
                  <span className="ic" style={{ background: stepColor(k) }} aria-hidden="true">{STEPS[k].glyph}</span>
                  <span>{STEPS[k].label}<small>{STEPS[k].desc}</small></span>
                </button>
              ))}
            </div>
            <div className="row" style={{ justifyContent: 'center' }}>
              <button className="btn ai" onClick={() => openModal('build')}>✦ Or describe it and let AI build it</button>
              <button className="btn" onClick={() => openModal('templates')}>Start from a template</button>
            </div>
          </div>
        </div>
      )}
      <div className="zoombar" role="toolbar" aria-label="Canvas controls">
        <button onClick={undo} title="Undo (⌘Z)" aria-label="Undo">↶</button>
        <button onClick={redo} title="Redo (⇧⌘Z)" aria-label="Redo">↷</button>
        <button onClick={() => flowApi.current?.zoomOut()} title="Zoom out" aria-label="Zoom out">−</button>
        <button onClick={fitView} title="Fit to screen (⇧1)">Fit</button>
        <button onClick={() => flowApi.current?.zoomIn()} title="Zoom in" aria-label="Zoom in">+</button>
        <button onClick={tidy} title="Tidy up layout (⇧T)">Tidy</button>
      </div>
      <div className="hint">Hover a step and press <b>+</b> to add the next one · <kbd>⌘K</kbd> for everything · <kbd>?</kbd> shortcuts</div>
    </div>
  );
}
