import type { StepDef } from '../steps.js';
import type { StepHelp } from '../help.js';
export interface ConnectorDef { name: string; glyph: string; color: string; auth: 'oauth' | 'token'; apps: string; scopes: Record<string, string>; level?: Record<string, string>; note?: string; later?: boolean }
/** One group of connectors: step types, connector definitions, step -> [connector, permission], and help text. */
export interface AppGroup { steps: Record<string, StepDef>; connectors: Record<string, ConnectorDef>; auth: Record<string, [string, string]>; help: Record<string, StepHelp> }
