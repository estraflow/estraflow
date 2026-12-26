/** A compact step catalogue for AI models and AI apps: type, label, fields, ports and the app each step needs. */
import { STEPS, CONNECTORS, portsOf, defaults } from '@estraflow/core';

export interface CatalogueEntry {
  type: string; label: string; category: string; description: string; app: string | null;
  fields: { key: string; label: string; required: boolean; options?: readonly string[] }[];
  ports: string[];
}

/** Every step that can run today (steps marked "soon" are left out). */
export function catalogue(): CatalogueEntry[] {
  return Object.entries(STEPS).filter(([, s]) => !s.soon).map(([type, s]) => ({
    type, label: s.label, category: s.cat, description: s.desc, app: s.conn ?? null,
    fields: s.fields.map(f => ({ key: f.k, label: f.l, required: !!f.req, ...(f.o?.length ? { options: f.o } : {}) })),
    ports: s.trigger ? ['out'] : portsOf(type, defaults(type)).concat(s.outputsFor ? ['(one port per value in “cases”, plus “other”)'] : []),
  }));
}

/** One line per step, for a model's system prompt. */
export function catalogueText(): string {
  return catalogue().map(c => {
    const fields = c.fields.map(f => `${f.key}${f.required ? '*' : ''}${f.options ? `=[${f.options.join('|')}]` : ''}`).join(', ');
    return `${c.type} | ${c.label}${c.app ? ` | app: ${CONNECTORS[c.app]?.name ?? c.app}` : ''} | fields: ${fields || '-'} | ports: ${c.ports.join(', ')}`;
  }).join('\n');
}
