/** Settings from the environment (.env is loaded with node --env-file). */
function need(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === '') throw new Error(`Missing environment variable ${name}. Copy .env.example to .env.`);
  return v;
}
export const config = {
  databaseUrl: need('DATABASE_URL', 'postgres://estraflow:estraflow@localhost:15433/estraflow'),
  temporalAddress: need('TEMPORAL_ADDRESS', 'localhost:7233'),
  apiPort: Number(process.env.API_PORT || 8787),
  /** 127.0.0.1 for local development; containers set 0.0.0.0. */
  apiHost: process.env.API_HOST || '127.0.0.1',
  publicUrl: process.env.PUBLIC_URL || 'http://localhost:8787',
  secretKey: need('SECRET_KEY', 'dev-only-secret-key-change-me-0123456789'),
  /** Separate queues let several engineers run their own API+worker against one database. */
  taskQueue: process.env.TASK_QUEUE || 'estraflow',
  namespace: 'default',
};
// In production, refuse to start with development secrets.
if (process.env.NODE_ENV === 'production') {
  const weak = (v?: string) => !v || v.length < 32 || /dev-only|change-me/i.test(v);
  if (weak(process.env.SECRET_KEY)) throw new Error('SECRET_KEY must be set to a random value of at least 32 characters in production (openssl rand -hex 32).');
  if (weak(process.env.BETTER_AUTH_SECRET)) throw new Error('BETTER_AUTH_SECRET must be set to a random value of at least 32 characters in production (openssl rand -hex 32).');
  if (!process.env.PUBLIC_URL?.startsWith('https://')) console.warn('PUBLIC_URL should be an https:// address in production.');
}
export const hasEnvAnthropicKey = () => !!process.env.ANTHROPIC_API_KEY;
