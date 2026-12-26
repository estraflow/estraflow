import { useStore } from '../state/store';
import { showHome } from '../state/actions';
import { Palette } from './Palette';
import { Canvas } from './Canvas';
import { Inspector } from './Inspector';
import { RunPanel } from './RunPanel';
import { AgentChat } from './AgentChat';
import { SimpleEditor } from './Simple';

export function Editor() {
  const wf = useStore(s => s.wf);
  const loading = useStore(s => s.loadingWf);
  const advanced = useStore(s => s.advanced);
  if (!wf) {
    return (
      <div className="loading">
        {loading ? 'Loading…' : <div style={{ textAlign: 'center' }}><p className="muted">No automation is open.</p><button className="btn" onClick={() => showHome()}>Go to Home</button></div>}
      </div>
    );
  }
  if (!advanced) return <SimpleEditor key={wf.id} />;
  return (
    <div className="main">
      <Palette />
      <div className="center">
        <Canvas />
        <RunPanel />
        <AgentChat />
      </div>
      <Inspector />
    </div>
  );
}
