import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { defineConfig } from 'vite';

/**
 * Builds the Custom UI bundle that `manifest.yml` serves (resource `kept-ui`). Relative asset URLs
 * (`base: './'`) because Forge serves the folder from an app-specific path. Nothing is fetched
 * from outside: fonts are the user's installed ones, and there is no CDN, analytics or remote code.
 */
const pkg = JSON.parse(readFileSync(resolve(import.meta.dirname, 'package.json'), 'utf8')) as {
  version: string;
};

export default defineConfig({
  // The package version, shown in the error screen's technical details (src/frontend/build-info.ts).
  define: { __KEPT_VERSION__: JSON.stringify(pkg.version) },
  root: resolve(import.meta.dirname, 'src/frontend'),
  base: './',
  build: {
    outDir: resolve(import.meta.dirname, 'static/kept-ui'),
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
  },
});
