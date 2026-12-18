/**
 * Keyboard shortcuts of the Kept page: a pure resolver (no DOM, no React, no clock) so every rule
 * is unit-tested. `ShortcutHost.tsx` turns real key events into `KeyInfo`, and the registry below
 * runs the handler the screen on display registered.
 *
 * Rules, all enforced here:
 *  - never while typing (input, textarea, select, contenteditable) and never while a dialog is open;
 *  - never with Ctrl, Alt or Meta, and never with Shift except for the `?` character itself (Shift
 *    is how most keyboards type it), so browser and screen-reader shortcuts keep working;
 *  - never during IME composition;
 *  - `g` then `l` / `r` / `p` / `d` is an explicit, time-limited sequence that any other key clears.
 * Every action is also reachable with the mouse; shortcuts are an accelerator, not a requirement.
 */

export const SHORTCUT_ACTIONS = [
  'focus-search',
  'show-help',
  'new-commitment',
  'go-ledger',
  'go-risk',
  'go-protection',
  'go-dependencies',
  'next-row',
  'previous-row',
  'open-selected',
  'previous-page',
  'next-page',
  'refresh',
  'clear-search',
] as const;

export type ShortcutAction = (typeof SHORTCUT_ACTIONS)[number];

export interface KeyInfo {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly isComposing: boolean;
  /** The event target is an input, textarea, select or contenteditable element. */
  readonly editable: boolean;
  /** The event target is the ledger search box (the one input Escape may clear). */
  readonly isSearchInput: boolean;
  /** The event target is a button, link or other control that already owns Enter. */
  readonly onInteractive?: boolean;
}

export interface ShortcutContext {
  /** A modal dialog is open: the dialog owns the keyboard. */
  readonly dialogOpen: boolean;
  /** The ledger search box currently holds text. */
  readonly searchHasText: boolean;
}

export interface SequenceState {
  readonly pending: 'g' | null;
  readonly at: number;
}

export const INITIAL_SEQUENCE: SequenceState = { pending: null, at: 0 };
/** How long `g` waits for its second key. */
export const SEQUENCE_TIMEOUT_MS = 1500;

export interface KeyResolution {
  readonly action: ShortcutAction | null;
  readonly sequence: SequenceState;
  /** The key meant something to Kept (an action, or the start of a sequence). */
  readonly consumed: boolean;
}

const SINGLE: Readonly<Record<string, ShortcutAction>> = {
  '/': 'focus-search',
  '?': 'show-help',
  n: 'new-commitment',
  j: 'next-row',
  k: 'previous-row',
  Enter: 'open-selected',
  '[': 'previous-page',
  ']': 'next-page',
  r: 'refresh',
};

/** The second key of `g` then ... */
const GO_TO: Readonly<Record<string, ShortcutAction>> = {
  l: 'go-ledger',
  r: 'go-risk',
  p: 'go-protection',
  d: 'go-dependencies',
};

const NOTHING = (sequence: SequenceState): KeyResolution => ({
  action: null,
  sequence,
  consumed: false,
});

const run = (action: ShortcutAction): KeyResolution => ({
  action,
  sequence: INITIAL_SEQUENCE,
  consumed: true,
});

/** Decides what one key press means. `now` is a monotonic millisecond reading from the caller. */
export function resolveKey(
  info: KeyInfo,
  sequence: SequenceState,
  context: ShortcutContext,
  now: number,
): KeyResolution {
  // IME composition (some browsers report the key as "Process") belongs to the input method.
  if (info.isComposing || info.key === 'Process') return NOTHING(sequence);
  if (context.dialogOpen) return NOTHING(INITIAL_SEQUENCE);
  if (info.ctrlKey || info.altKey || info.metaKey) return NOTHING(INITIAL_SEQUENCE);

  if (info.key === 'Escape') {
    // Only the search box may be cleared this way; every other Escape stays with the browser.
    if (context.searchHasText && (!info.editable || info.isSearchInput)) {
      return run('clear-search');
    }
    return NOTHING(INITIAL_SEQUENCE);
  }

  if (info.editable) return NOTHING(INITIAL_SEQUENCE);
  // Shift only ever types the `?` character; Shift+letter is the user's own shortcut.
  if (info.shiftKey && info.key !== '?') return NOTHING(INITIAL_SEQUENCE);

  if (sequence.pending === 'g' && now - sequence.at <= SEQUENCE_TIMEOUT_MS) {
    const target = Object.hasOwn(GO_TO, info.key) ? GO_TO[info.key] : undefined;
    if (target !== undefined) return run(target);
    if (info.key === 'g')
      return { action: null, sequence: { pending: 'g', at: now }, consumed: true };
    // Any other key abandons the sequence and is then read as an ordinary key below.
  }

  if (info.key === 'g') {
    return { action: null, sequence: { pending: 'g', at: now }, consumed: true };
  }
  // Enter on a focused button or link activates that control, not the selected row.
  if (info.key === 'Enter' && info.onInteractive === true) return NOTHING(INITIAL_SEQUENCE);
  const action = Object.hasOwn(SINGLE, info.key) ? SINGLE[info.key] : undefined;
  return action === undefined ? NOTHING(INITIAL_SEQUENCE) : run(action);
}

/** The row `delta` steps from `current`, stopping at the ends; no selection counts as the first row. */
export function stepSelection(
  ids: readonly string[],
  current: string | null,
  delta: -1 | 1,
): string | null {
  if (ids.length === 0) return null;
  const at = current === null ? -1 : ids.indexOf(current);
  const from = at < 0 ? 0 : at;
  const next = Math.min(ids.length - 1, Math.max(0, from + delta));
  return ids[next] ?? null;
}

export interface ShortcutHelpGroup {
  readonly title: string;
  readonly items: readonly {
    readonly keys: string;
    readonly does: string;
    /** What the keys resolve to; a test feeds `keys` to the resolver and expects this. */
    readonly action: ShortcutAction;
  }[];
}

/** What the help dialog lists. A test keeps it in step with the resolver. */
export const SHORTCUT_HELP: readonly ShortcutHelpGroup[] = [
  {
    title: 'Go to',
    items: [
      { keys: 'g then l', does: 'Commitments ledger', action: 'go-ledger' },
      { keys: 'g then r', does: 'Risk queue', action: 'go-risk' },
      { keys: 'g then p', does: 'Promise Protection', action: 'go-protection' },
      { keys: 'g then d', does: 'Dependencies', action: 'go-dependencies' },
    ],
  },
  {
    title: 'In the ledger',
    items: [
      { keys: '/', does: 'Search commitments', action: 'focus-search' },
      { keys: 'j', does: 'Select the next row', action: 'next-row' },
      { keys: 'k', does: 'Select the previous row', action: 'previous-row' },
      { keys: 'Enter', does: 'Open the selected commitment', action: 'open-selected' },
      { keys: '[', does: 'Previous page', action: 'previous-page' },
      { keys: ']', does: 'Next page', action: 'next-page' },
      { keys: 'n', does: 'New commitment (editors only)', action: 'new-commitment' },
      { keys: 'r', does: 'Refresh the data', action: 'refresh' },
    ],
  },
  {
    title: 'Anywhere',
    items: [
      { keys: '?', does: 'Show this list', action: 'show-help' },
      { keys: 'Esc', does: 'Close a dialog, or clear the search box', action: 'clear-search' },
    ],
  },
];

/** A handler returns `false` when it could not act, so the browser keeps the key's own behaviour. */
export type ShortcutHandler = () => boolean;

export interface ShortcutRegistry {
  /** Adds a handler; the most recent one for an action runs. Returns the matching removal. */
  readonly register: (action: ShortcutAction, handler: ShortcutHandler) => () => void;
  /**
   * Resolves one key press and runs the handler on top for its action. True only when a handler
   * ran and said it acted: then, and only then, the caller prevents the key's default behaviour.
   */
  readonly dispatch: (info: KeyInfo, context: ShortcutContext, now: number) => boolean;
}

/** The page's handler stacks and `g` sequence state, with no DOM: `ShortcutHost` feeds it events. */
export function createShortcutRegistry(): ShortcutRegistry {
  const handlers = new Map<ShortcutAction, ShortcutHandler[]>();
  let sequence: SequenceState = INITIAL_SEQUENCE;
  return {
    register(action, handler) {
      const stack = handlers.get(action) ?? [];
      stack.push(handler);
      handlers.set(action, stack);
      return () => {
        const current = handlers.get(action) ?? [];
        const at = current.lastIndexOf(handler);
        if (at >= 0) current.splice(at, 1);
      };
    },
    dispatch(info, context, now) {
      const result = resolveKey(info, sequence, context, now);
      sequence = result.sequence;
      if (result.action === null) return false;
      const stack = handlers.get(result.action);
      const handler = stack?.[stack.length - 1];
      return handler === undefined ? false : handler();
    },
  };
}
