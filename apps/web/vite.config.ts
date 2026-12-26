import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/** The API the dev server proxies to (override with ESTRAFLOW_API_URL). */
const API = process.env.ESTRAFLOW_API_URL || 'http://localhost:8787';
const PORT = Number(process.env.WEB_PORT || 5173);

/** Paths served by the API: JSON API, Better Auth, triggers, OAuth callbacks, MCP, public API, chat widget, files, billing webhooks. */
const API_PATHS = ['/api', '/hooks', '/forms', '/oauth', '/mcp', '/v1', '/chat', '/files', '/billing', '/.well-known'];
const proxy = Object.fromEntries(API_PATHS.map(p => [p, { target: API, changeOrigin: false, xfwd: true }]));

export default defineConfig({
  plugins: [react()],
  server: { port: PORT, strictPort: true, proxy },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (/node_modules[\\/](react|react-dom|scheduler|@xyflow|d3-|classcat|zustand)/.test(id)) return 'vendor';
          if (/node_modules[\\/](better-auth|@better-auth|better-call|nanostores|@better-fetch|uqr)/.test(id)) return 'auth';
          if (/node_modules[\\/]zod|packages[\\/]core/.test(id)) return 'core';
          return undefined;
        },
      },
    },
  },
  preview: { port: 4173, proxy },
});
