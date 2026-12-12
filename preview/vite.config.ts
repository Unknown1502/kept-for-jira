import { resolve } from 'node:path';

import { defineConfig } from 'vite';

/**
 * LOCAL PREVIEW ONLY (`npm run preview`). Swaps the two Forge packages for browser shims so the
 * real `src/frontend` code can run on localhost. It never talks to Atlassian and is not part of the
 * Forge bundle.
 */
export default defineConfig({
  root: import.meta.dirname,
  resolve: {
    alias: {
      '@forge/react': resolve(import.meta.dirname, 'shims/forge-react.tsx'),
      '@forge/bridge': resolve(import.meta.dirname, 'shims/forge-bridge.ts'),
    },
  },
  server: { host: '127.0.0.1', port: 5173, fs: { allow: [resolve(import.meta.dirname, '..')] } },
  esbuild: { jsx: 'automatic' },
});
