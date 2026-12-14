/**
 * Routes of the Kept global page. Jira's sidebar only changes the page URL (manifest `pages`), so
 * the app reads the path itself (`view.createHistory()`, documented for the Jira global page) and
 * decides what to show. Pure: parsing and a runtime check of the bridge's history object.
 */

export type Route =
  | { readonly name: 'ledger' }
  | { readonly name: 'risk' }
  | { readonly name: 'detail'; readonly id: string };

/** The subpages registered in manifest.yml (`jira:globalPage.pages`). A test keeps them in step. */
export const SUBPAGES: readonly { readonly route: string; readonly title: string }[] = [
  { route: 'commitments', title: 'Commitments' },
  { route: 'risk', title: 'Risk' },
];

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Unknown, malformed or hostile paths fall back to the ledger; an id is never taken unchecked. */
export function parseRoute(pathname: unknown): Route {
  if (typeof pathname !== 'string') return { name: 'ledger' };
  const path = pathname.split(/[?#]/, 1)[0] ?? '';
  const parts = path.split('/').filter((p) => p.length > 0);
  if (parts.length === 0) return { name: 'ledger' };
  if (parts[0] === 'risk' && parts.length === 1) return { name: 'risk' };
  if (parts[0] === 'commitments') {
    if (parts.length === 1) return { name: 'ledger' };
    const id = parts[1];
    if (parts.length === 2 && id !== undefined && ID.test(id)) return { name: 'detail', id };
  }
  return { name: 'ledger' };
}

export function routePath(route: Route): string {
  switch (route.name) {
    case 'risk':
      return '/risk';
    case 'detail':
      return `/commitments/${route.id}`;
    case 'ledger':
      return '/commitments';
  }
}

export interface AppHistory {
  pathname(): string;
  push(path: string): void;
  /** Returns an unsubscribe function, or null when the platform gave no `listen`. */
  listen(onChange: (pathname: string) => void): (() => void) | null;
}

/** Checks the object `view.createHistory()` returns before use; anything else is "no history". */
export function asHistory(candidate: unknown): AppHistory | null {
  if (typeof candidate !== 'object' || candidate === null) return null;
  const h = candidate as {
    location?: { pathname?: unknown };
    push?: unknown;
    listen?: unknown;
  };
  if (typeof h.location !== 'object' || typeof h.location.pathname !== 'string') return null;
  if (typeof h.push !== 'function') return null;
  const push = h.push as (path: string) => unknown;
  const listen = typeof h.listen === 'function' ? (h.listen as (fn: unknown) => unknown) : null;
  return {
    pathname: () => (h.location as { pathname: string }).pathname,
    push: (path) => {
      push.call(candidate, path);
    },
    listen: (onChange) => {
      if (listen === null) return null;
      const off = listen.call(candidate, (location: unknown) => {
        const p =
          typeof location === 'object' && location !== null
            ? (location as { pathname?: unknown }).pathname
            : undefined;
        onChange(typeof p === 'string' ? p : '');
      });
      return typeof off === 'function' ? (off as () => void) : null;
    },
  };
}
