/** Replaced at build time by `vite.ui.config.ts` (the package version). Absent in unit tests. */
declare const __KEPT_VERSION__: string | undefined;

export const APP_VERSION: string =
  typeof __KEPT_VERSION__ === 'string' && __KEPT_VERSION__.length > 0 ? __KEPT_VERSION__ : 'dev';
