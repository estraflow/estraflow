/** {{ }} expressions: look up values from earlier steps' outputs. No eval. */
export function getPath(obj: unknown, path: string): unknown {
  const parts = path.trim().replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
  let v: any = obj;
  for (const p of parts) { if (v == null) return undefined; v = v[p]; }
  return v;
}
const EXPR = /\{\{\s*([^}]+?)\s*\}\}/g;
/** Replace every {{path}} in a string. Objects become JSON; missing values become "". */
export function resolveStr(s: unknown, ctx: Record<string, unknown>): unknown {
  if (typeof s !== 'string') return s;
  return s.replace(EXPR, (_m, p: string) => {
    const v = getPath(ctx, p);
    if (v === undefined || v === null) return '';
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
  });
}
/** Like resolveStr, but a field that is exactly one {{path}} keeps the raw value (number, list, object). */
export function resolveValue(s: unknown, ctx: Record<string, unknown>): unknown {
  if (typeof s !== 'string') return s;
  const m = s.match(/^\s*\{\{\s*([^}]+?)\s*\}\}\s*$/);
  return m ? getPath(ctx, m[1]) : resolveStr(s, ctx);
}
/** Every {{path}} referenced in a string. */
export function referencedPaths(s: string): string[] {
  return [...s.matchAll(EXPR)].map(m => m[1].trim());
}
export const OPS = ['equals', 'does not equal', 'contains', 'is greater than', 'is less than', 'is true', 'is empty'] as const;
export function compare(l: unknown, op: string, r: unknown): boolean {
  switch (op) {
    case 'equals': return String(l) === String(r);
    case 'does not equal': return String(l) !== String(r);
    case 'contains': return String(typeof l === 'object' ? JSON.stringify(l) : l).toLowerCase().includes(String(r).toLowerCase());
    case 'is greater than': return Number(l) > Number(r);
    case 'is less than': return Number(l) < Number(r);
    case 'is true': return l === true || String(l).toLowerCase() === 'true';
    case 'is empty': return l == null || l === '' || (Array.isArray(l) && l.length === 0);
  }
  return false;
}
/** Switch routing: the path (as spelled in `cases`) whose value matches, ignoring case and surrounding spaces; else "other". */
export function matchSwitch(value: unknown, cases: string): string {
  const v = (value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value)).trim().toLowerCase();
  return (cases || '').split(',').map(x => x.trim()).filter(Boolean).find(c => c.toLowerCase() === v) ?? 'other';
}
