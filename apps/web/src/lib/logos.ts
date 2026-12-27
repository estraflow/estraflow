/** Icons for apps and steps, from the generated set (scripts/build-icons.mjs). */
import { CONNECTORS, STEPS } from '@estraflow/core';
import { APP_ICONS, STEP_ICONS, type IconData } from './icons.generated';

export type Logo = IconData & { title: string };

/** The logo for an app, by connector id. */
export function appLogo(app?: string): Logo | undefined {
  const i = app ? APP_ICONS[app] : undefined;
  return i ? { ...i, title: CONNECTORS[app!]?.name ?? app! } : undefined;
}

/** A step's icon: its own (Gmail, Outlook, or a built-in step's symbol) when there is one, else its app's logo. */
export function stepLogo(type: string): Logo | undefined {
  const i = STEP_ICONS[type];
  if (i) return { ...i, title: STEPS[type]?.label ?? type };
  return appLogo(STEPS[type]?.conn);
}

/** Lets the generic icon (glyph + colour) find an app's logo without changing every caller. */
const BY_GLYPH = new Map<string, Logo>();
for (const [id, c] of Object.entries(CONNECTORS)) { const l = appLogo(id); if (l) BY_GLYPH.set(`${c.glyph}|${c.color}`, l); }
export function logoForGlyph(glyph: string, color: string): Logo | undefined { return BY_GLYPH.get(`${glyph}|${color}`); }
