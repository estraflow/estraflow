import { WORKER_A } from './group-a.js';
import { WORKER_B } from './group-b.js';
import { WORKER_C } from './group-c.js';
import type { Impl } from './types.js';
export const EXTRA_IMPLEMENTATIONS: Record<string, Impl> = { ...WORKER_A.implementations, ...WORKER_B.implementations, ...WORKER_C.implementations };
export const EXTRA_DEMO = { ...WORKER_A.demo, ...WORKER_B.demo, ...WORKER_C.demo };
