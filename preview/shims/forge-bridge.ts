/**
 * LOCAL PREVIEW ONLY: `invoke` is answered by the real application layer over in-memory fakes.
 * `view.createHistory` and `router.navigate` follow the documented Forge bridge signatures, but
 * keep the "URL" in the page hash, because the preview is not served under a Jira app URL.
 */
import { currentBackend } from '../backend';

export async function invoke(
  name: string,
  payload: Record<string, unknown> = {},
): Promise<unknown> {
  return currentBackend().invoke(name, payload);
}

export const events = {
  on(_name?: string, _handler?: () => void): Promise<{ unsubscribe: () => void }> {
    return Promise.resolve({ unsubscribe: () => undefined });
  },
};

type Listener = (location: { pathname: string }, action: string) => void;
const listeners = new Set<Listener>();
const here = (): string => window.location.hash.replace(/^#/, '') || '/';

window.addEventListener('hashchange', () => {
  for (const l of listeners) l({ pathname: here() }, 'POP');
});

/** Same shape as `view.createHistory()`: a location, push, and listen returning an unsubscribe. */
export const view = {
  createHistory(): Promise<unknown> {
    return Promise.resolve({
      get location() {
        return { pathname: here() };
      },
      push(path: string): void {
        window.location.hash = path;
      },
      listen(fn: Listener): () => void {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    });
  },
};

/** The preview shell listens for this and switches to the global page, like Jira would. */
export const router = {
  navigate(target: unknown): Promise<void> {
    window.dispatchEvent(new CustomEvent('kept-preview-navigate', { detail: { target } }));
    return Promise.resolve();
  },
  open(target: unknown): Promise<void> {
    return router.navigate(target);
  },
};
