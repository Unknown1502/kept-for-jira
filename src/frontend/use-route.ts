import { view } from '@forge/bridge';
import { useCallback, useEffect, useRef, useState } from 'react';

import { asHistory, parseRoute, routePath } from './routes';
import type { AppHistory, Route } from './routes';

export interface Router {
  readonly route: Route;
  /** Moves to a route, updating the page URL when the platform gave us a history. */
  readonly navigate: (route: Route) => void;
}

/**
 * The global page's route. Jira's sidebar entries (manifest `pages`) only change the page URL, so
 * this reads the URL through `view.createHistory()` and follows changes. Without a usable history
 * (older host, or running outside Jira) the route is plain local state and navigation still works.
 */
export function useRoute(): Router {
  const [route, setRoute] = useState<Route>({ name: 'ledger' });
  const history = useRef<AppHistory | null>(null);

  useEffect(() => {
    const life: { off: (() => void) | null; cancelled: boolean } = { off: null, cancelled: false };
    void (async () => {
      try {
        const h = asHistory(await view.createHistory());
        if (h === null || life.cancelled) return;
        history.current = h;
        setRoute(parseRoute(h.pathname()));
        life.off = h.listen((pathname) => {
          setRoute(parseRoute(pathname));
        });
      } catch {
        // No history on this host: routes stay local.
      }
    })();
    return () => {
      life.cancelled = true;
      life.off?.();
    };
  }, []);

  const navigate = useCallback((next: Route) => {
    setRoute(next);
    try {
      history.current?.push(routePath(next));
    } catch {
      // The URL could not be updated; the screen still changed.
    }
  }, []);

  return { route, navigate };
}
