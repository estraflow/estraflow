import type { ConnCtx } from '../http.js';
export type Impl = (ctx: ConnCtx, cfg: Record<string, string>) => Promise<unknown>;
export interface WorkerGroup {
  /** step type -> real implementation (real accounts). */
  implementations: Record<string, Impl>;
  /** step type -> demo output (demo accounts; nothing is sent). */
  demo: Record<string, (cfg: Record<string, string>) => Record<string, unknown>>;
}
