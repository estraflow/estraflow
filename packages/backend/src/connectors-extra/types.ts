import type { Provider } from '../oauth.js';
export type TokenField = { k: string; label: string; required: boolean; secret?: boolean; hint?: string };
export type ProbeResult = { status: number; body: any };
export interface ValidatorKit {
  probe: (url: string, init: RequestInit) => Promise<ProbeResult>;
  /** Turns a probe response into the standard result (throws a plain-English error when the key is refused). */
  check: (r: { status: number }, ok: string, account?: string) => { ok: boolean; detail: string; account?: string };
}
export interface BackendGroup {
  tokenFields: Record<string, TokenField[]>;
  validators: Record<string, (secret: Record<string, string>, kit: ValidatorKit) => Promise<{ ok: boolean; detail: string; account?: string }>>;
  providers: Record<string, () => Provider | null>;
}
