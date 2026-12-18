import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { createShortcutRegistry, SHORTCUT_HELP } from './shortcuts';
import type { KeyInfo, ShortcutAction, ShortcutHandler as Handler } from './shortcuts';
import { Btn, Dialog } from './ui';

interface Registry {
  readonly register: (action: ShortcutAction, handler: Handler) => () => void;
  readonly openHelp: () => void;
}

const Context = createContext<Registry | null>(null);

const EDITABLE = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';
const INTERACTIVE = 'button, a[href], summary, [role="button"], [role="link"]';

function keyInfoOf(event: KeyboardEvent): KeyInfo {
  const target = event.target instanceof Element ? event.target : null;
  return {
    key: event.key,
    ctrlKey: event.ctrlKey,
    altKey: event.altKey,
    metaKey: event.metaKey,
    shiftKey: event.shiftKey,
    isComposing: event.isComposing,
    editable: target?.closest(EDITABLE) != null,
    isSearchInput: target?.id === 'ledger-search',
    onInteractive: target?.closest(INTERACTIVE) != null,
  };
}

function searchHasText(): boolean {
  const el = document.getElementById('ledger-search');
  return el instanceof HTMLInputElement && el.value.length > 0;
}

/**
 * The one keyboard listener of the page. Screens register what each key does while they are on
 * screen (`useShortcut`); a key only counts as handled, and only then loses its default behaviour,
 * when a registered handler ran. Mounted once by `App`, so listeners can never be duplicated.
 */
export function ShortcutHost({ children }: { children: ReactNode }): ReactNode {
  const registry = useRef(createShortcutRegistry());
  const [helpOpen, setHelpOpen] = useState(false);

  const openHelp = useCallback(() => {
    setHelpOpen(true);
  }, []);

  const register = useCallback(
    (action: ShortcutAction, handler: Handler) => registry.current.register(action, handler),
    [],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const handled = registry.current.dispatch(
        keyInfoOf(event),
        {
          dialogOpen: document.querySelector('dialog[open]') !== null,
          searchHasText: searchHasText(),
        },
        performance.now(),
      );
      if (handled) event.preventDefault();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  // `?` is handled here because the help dialog belongs to the host, not to a screen.
  useEffect(
    () =>
      register('show-help', () => {
        setHelpOpen(true);
        return true;
      }),
    [register],
  );

  return (
    <Context.Provider value={{ register, openHelp }}>
      {children}
      {helpOpen ? (
        <ShortcutsHelp
          onClose={() => {
            setHelpOpen(false);
          }}
        />
      ) : null}
    </Context.Provider>
  );
}

/** Runs `handler` for `action` while the calling component is mounted. */
export function useShortcut(action: ShortcutAction, handler: Handler): void {
  const registry = useContext(Context);
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    if (registry === null) return;
    return registry.register(action, () => latest.current());
  }, [registry, action]);
}

/** Opens the help dialog (the visible, mouse-reachable way to find the shortcuts). */
export function useOpenShortcutHelp(): () => void {
  const registry = useContext(Context);
  return registry?.openHelp ?? (() => undefined);
}

function ShortcutsHelp({ onClose }: { onClose: () => void }): ReactNode {
  return (
    <Dialog
      title="Keyboard shortcuts"
      onClose={onClose}
      footer={<Btn onClick={onClose}>Close</Btn>}
    >
      <div className="stack">
        <p className="muted">
          Shortcuts work when you are not typing in a field and no dialog is open. Everything here
          can also be done with the mouse.
        </p>
        {SHORTCUT_HELP.map((group) => (
          <section key={group.title} className="stack-sm" aria-label={group.title}>
            <h3>{group.title}</h3>
            <dl className="keys">
              {group.items.map((item) => (
                <div key={item.keys} className="keys-row">
                  <dt>
                    {item.keys.split(' then ').map((k, i) => (
                      <span key={k}>
                        {i > 0 ? <span className="muted"> then </span> : null}
                        <kbd>{k}</kbd>
                      </span>
                    ))}
                  </dt>
                  <dd>{item.does}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
