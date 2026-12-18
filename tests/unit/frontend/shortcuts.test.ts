import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  createShortcutRegistry,
  INITIAL_SEQUENCE,
  SEQUENCE_TIMEOUT_MS,
  SHORTCUT_ACTIONS,
  SHORTCUT_HELP,
  resolveKey,
  stepSelection,
} from '../../../src/frontend/shortcuts';
import type { KeyInfo, ShortcutContext } from '../../../src/frontend/shortcuts';

const base: KeyInfo = {
  key: '',
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  shiftKey: false,
  isComposing: false,
  editable: false,
  isSearchInput: false,
};
const ctx: ShortcutContext = { dialogOpen: false, searchHasText: false };
const key = (k: string, extra: Partial<KeyInfo> = {}): KeyInfo => ({ ...base, key: k, ...extra });

describe('single-key shortcuts', () => {
  const cases: [string, string][] = [
    ['/', 'focus-search'],
    ['n', 'new-commitment'],
    ['j', 'next-row'],
    ['k', 'previous-row'],
    ['Enter', 'open-selected'],
    ['[', 'previous-page'],
    [']', 'next-page'],
    ['r', 'refresh'],
  ];
  it.each(cases)('%s runs %s', (k, action) => {
    const r = resolveKey(key(k), INITIAL_SEQUENCE, ctx, 0);
    expect(r.action).toBe(action);
  });

  it('? opens help even though most layouts need Shift to type it', () => {
    expect(resolveKey(key('?', { shiftKey: true }), INITIAL_SEQUENCE, ctx, 0).action).toBe(
      'show-help',
    );
  });

  it('ignores keys that are not shortcuts', () => {
    for (const k of ['a', 'x', 'Tab', ' ', 'ArrowDown', 'F5']) {
      expect(resolveKey(key(k), INITIAL_SEQUENCE, ctx, 0).action).toBeNull();
    }
  });
});

describe('what must never be intercepted', () => {
  it.each(['ctrlKey', 'altKey', 'metaKey'] as const)('%s turns every shortcut off', (mod) => {
    for (const k of ['/', 'n', 'j', 'r', 'Enter', '?']) {
      expect(resolveKey(key(k, { [mod]: true }), INITIAL_SEQUENCE, ctx, 0).action).toBeNull();
    }
  });

  it('Shift turns letters off (Shift+R is not r) but not the ? character', () => {
    expect(resolveKey(key('R', { shiftKey: true }), INITIAL_SEQUENCE, ctx, 0).action).toBeNull();
    expect(resolveKey(key('j', { shiftKey: true }), INITIAL_SEQUENCE, ctx, 0).action).toBeNull();
    expect(resolveKey(key('?', { shiftKey: true }), INITIAL_SEQUENCE, ctx, 0).action).toBe(
      'show-help',
    );
  });

  it('does nothing while typing in an input, textarea, select or contenteditable', () => {
    for (const k of ['/', 'n', 'j', 'r', '?', 'Enter', 'g']) {
      expect(resolveKey(key(k, { editable: true }), INITIAL_SEQUENCE, ctx, 0).action).toBeNull();
    }
  });

  it('does nothing during IME composition', () => {
    expect(resolveKey(key('j', { isComposing: true }), INITIAL_SEQUENCE, ctx, 0).action).toBeNull();
    // Some browsers report keyCode 229 as key "Process".
    expect(resolveKey(key('Process'), INITIAL_SEQUENCE, ctx, 0).action).toBeNull();
  });

  it('does nothing while a dialog is open (except that Escape belongs to the dialog)', () => {
    const open: ShortcutContext = { ...ctx, dialogOpen: true };
    for (const k of ['/', 'n', 'j', 'r', '?', 'Enter', 'Escape']) {
      expect(resolveKey(key(k), INITIAL_SEQUENCE, open, 0).action).toBeNull();
    }
  });

  it('does not change a sequence that was waiting when a dialog is open', () => {
    const waiting = resolveKey(key('g'), INITIAL_SEQUENCE, ctx, 0).sequence;
    const r = resolveKey(key('l'), waiting, { ...ctx, dialogOpen: true }, 10);
    expect(r.action).toBeNull();
    expect(r.sequence).toEqual(INITIAL_SEQUENCE);
  });
});

describe('g then l / r', () => {
  it('g alone starts a sequence and runs nothing', () => {
    const r = resolveKey(key('g'), INITIAL_SEQUENCE, ctx, 100);
    expect(r.action).toBeNull();
    expect(r.sequence).toEqual({ pending: 'g', at: 100 });
    expect(r.consumed).toBe(true);
  });

  it('g then l goes to the ledger and g then r to risk', () => {
    const afterG = resolveKey(key('g'), INITIAL_SEQUENCE, ctx, 100).sequence;
    const l = resolveKey(key('l'), afterG, ctx, 200);
    expect(l.action).toBe('go-ledger');
    expect(l.sequence).toEqual(INITIAL_SEQUENCE);
    const r = resolveKey(key('r'), afterG, ctx, 200);
    expect(r.action).toBe('go-risk');
    expect(r.sequence).toEqual(INITIAL_SEQUENCE);
  });

  it('g then p opens Promise Protection and g then d Dependencies', () => {
    const afterG = resolveKey(key('g'), INITIAL_SEQUENCE, ctx, 100).sequence;
    expect(resolveKey(key('p'), afterG, ctx, 200).action).toBe('go-protection');
    expect(resolveKey(key('d'), afterG, ctx, 200).action).toBe('go-dependencies');
    // p and d alone mean nothing.
    expect(resolveKey(key('p'), INITIAL_SEQUENCE, ctx, 0).consumed).toBe(false);
    expect(resolveKey(key('d'), INITIAL_SEQUENCE, ctx, 0).consumed).toBe(false);
  });

  it('r after g is Risk, not Refresh', () => {
    const afterG = resolveKey(key('g'), INITIAL_SEQUENCE, ctx, 0).sequence;
    expect(resolveKey(key('r'), afterG, ctx, 1).action).toBe('go-risk');
  });

  it('a sequence that waited too long is cleared, and the second key is a normal key', () => {
    const afterG = resolveKey(key('g'), INITIAL_SEQUENCE, ctx, 0).sequence;
    const late = resolveKey(key('r'), afterG, ctx, SEQUENCE_TIMEOUT_MS + 1);
    expect(late.action).toBe('refresh');
    expect(late.sequence).toEqual(INITIAL_SEQUENCE);
  });

  it('any other key clears the sequence and is then handled on its own', () => {
    const afterG = resolveKey(key('g'), INITIAL_SEQUENCE, ctx, 0).sequence;
    const r = resolveKey(key('j'), afterG, ctx, 5);
    expect(r.action).toBe('next-row');
    expect(r.sequence).toEqual(INITIAL_SEQUENCE);
    const unknown = resolveKey(key('x'), afterG, ctx, 5);
    expect(unknown.action).toBeNull();
    expect(unknown.sequence).toEqual(INITIAL_SEQUENCE);
  });

  it('a modified key cancels the sequence and never completes it', () => {
    const afterG = resolveKey(key('g'), INITIAL_SEQUENCE, ctx, 0).sequence;
    const ctrl = resolveKey(key('l', { ctrlKey: true }), afterG, ctx, 5);
    expect(ctrl.action).toBeNull();
    expect(ctrl.sequence).toEqual(INITIAL_SEQUENCE);
  });

  it('g typed into an input never starts a sequence', () => {
    const r = resolveKey(key('g', { editable: true }), INITIAL_SEQUENCE, ctx, 0);
    expect(r.sequence).toEqual(INITIAL_SEQUENCE);
    expect(r.consumed).toBe(false);
  });

  it('g g restarts the sequence rather than doing something else', () => {
    const afterG = resolveKey(key('g'), INITIAL_SEQUENCE, ctx, 0).sequence;
    const again = resolveKey(key('g'), afterG, ctx, 50);
    expect(again.action).toBeNull();
    expect(again.sequence).toEqual({ pending: 'g', at: 50 });
  });
});

describe('Escape', () => {
  it('clears the search when it has text, from inside the search box too', () => {
    const withText: ShortcutContext = { ...ctx, searchHasText: true };
    expect(resolveKey(key('Escape'), INITIAL_SEQUENCE, withText, 0).action).toBe('clear-search');
    expect(
      resolveKey(
        key('Escape', { editable: true, isSearchInput: true }),
        INITIAL_SEQUENCE,
        withText,
        0,
      ).action,
    ).toBe('clear-search');
  });

  it('does nothing when there is no search text, so the browser keeps its own Escape', () => {
    const r = resolveKey(key('Escape'), INITIAL_SEQUENCE, ctx, 0);
    expect(r.action).toBeNull();
    expect(r.consumed).toBe(false);
  });

  it('does not clear the search from another input', () => {
    const withText: ShortcutContext = { ...ctx, searchHasText: true };
    expect(
      resolveKey(key('Escape', { editable: true }), INITIAL_SEQUENCE, withText, 0).action,
    ).toBeNull();
  });

  it('a pending sequence is cancelled by Escape', () => {
    const afterG = resolveKey(key('g'), INITIAL_SEQUENCE, ctx, 0).sequence;
    expect(resolveKey(key('Escape'), afterG, ctx, 1).sequence).toEqual(INITIAL_SEQUENCE);
  });
});

describe('Enter on a control', () => {
  it('does not open the selected row when a button or link has focus (Enter belongs to it)', () => {
    expect(
      resolveKey(key('Enter', { onInteractive: true }), INITIAL_SEQUENCE, ctx, 0).action,
    ).toBeNull();
    // other letters are still fine with a button focused
    expect(resolveKey(key('j', { onInteractive: true }), INITIAL_SEQUENCE, ctx, 0).action).toBe(
      'next-row',
    );
  });
});

describe('stepSelection', () => {
  const ids = ['a', 'b', 'c'];
  it('moves one row and stops at the ends', () => {
    expect(stepSelection(ids, 'a', 1)).toBe('b');
    expect(stepSelection(ids, 'c', 1)).toBe('c');
    expect(stepSelection(ids, 'a', -1)).toBe('a');
    expect(stepSelection(ids, 'c', -1)).toBe('b');
  });
  it('treats no selection (or one that left the page) as the first row', () => {
    expect(stepSelection(ids, null, 1)).toBe('b');
    expect(stepSelection(ids, 'gone', 1)).toBe('b');
    expect(stepSelection(ids, null, -1)).toBe('a');
  });
  it('returns null for an empty page', () => {
    expect(stepSelection([], null, 1)).toBeNull();
  });
});

/** Types the help list's `keys` ("g then l", "Esc", "?") into the resolver. */
function press(keys: string, context: ShortcutContext = ctx) {
  let sequence = INITIAL_SEQUENCE;
  let last = null as ReturnType<typeof resolveKey> | null;
  keys.split(' then ').forEach((k, n) => {
    const name = k === 'Esc' ? 'Escape' : k;
    last = resolveKey(key(name, { shiftKey: name === '?' }), sequence, context, n * 10);
    sequence = last.sequence;
  });
  return last?.action ?? null;
}

describe('the help list', () => {
  const items = SHORTCUT_HELP.flatMap((g) => g.items);

  it('lists every action once, and no key twice', () => {
    expect(items.map((i) => i.action).sort()).toEqual([...SHORTCUT_ACTIONS].sort());
    const keys = items.map((i) => i.keys);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('says what the keys really do: each entry, typed, runs its action', () => {
    for (const item of items) {
      const context = item.action === 'clear-search' ? { ...ctx, searchHasText: true } : ctx;
      expect([item.keys, press(item.keys, context)]).toEqual([item.keys, item.action]);
    }
  });

  it('offers no Ctrl or Cmd shortcut (none is implemented)', () => {
    for (const item of items) expect(item.keys).not.toMatch(/ctrl|cmd|⌘|alt|meta/i);
  });
});

describe('the registry (what ShortcutHost runs for each key)', () => {
  it('runs the handler on top, and reports handled only when it acted', () => {
    const reg = createShortcutRegistry();
    const ran: string[] = [];
    const removeLedger = reg.register('next-row', () => {
      ran.push('ledger');
      return true;
    });
    reg.register('next-row', () => {
      ran.push('dialog-owner');
      return false;
    });
    // The most recent registration wins; it could not act, so the key keeps its default.
    expect(reg.dispatch(key('j'), ctx, 0)).toBe(false);
    expect(ran).toEqual(['dialog-owner']);
    removeLedger();
    expect(reg.dispatch(key('j'), ctx, 0)).toBe(false);
    expect(ran).toEqual(['dialog-owner', 'dialog-owner']);
  });

  it('a removed handler no longer runs, and a key with no handler is left alone', () => {
    const reg = createShortcutRegistry();
    let count = 0;
    const remove = reg.register('refresh', () => {
      count += 1;
      return true;
    });
    expect(reg.dispatch(key('r'), ctx, 0)).toBe(true);
    remove();
    expect(reg.dispatch(key('r'), ctx, 0)).toBe(false);
    expect(reg.dispatch(key('x'), ctx, 0)).toBe(false);
    expect(count).toBe(1);
  });

  it('keeps the g sequence between key presses, and never runs while typing or in a dialog', () => {
    const reg = createShortcutRegistry();
    const went: string[] = [];
    for (const action of ['go-ledger', 'go-protection', 'go-dependencies', 'refresh'] as const) {
      reg.register(action, () => {
        went.push(action);
        return true;
      });
    }
    expect(reg.dispatch(key('g'), ctx, 0)).toBe(false);
    expect(reg.dispatch(key('p'), ctx, 10)).toBe(true);
    expect(reg.dispatch(key('g'), ctx, 20)).toBe(false);
    expect(reg.dispatch(key('d'), ctx, 30)).toBe(true);
    expect(reg.dispatch(key('g'), ctx, 40)).toBe(false);
    expect(reg.dispatch(key('r', { editable: true }), ctx, 50)).toBe(false);
    expect(reg.dispatch(key('r'), { ...ctx, dialogOpen: true }, 60)).toBe(false);
    expect(went).toEqual(['go-protection', 'go-dependencies']);
  });
});

describe('every shortcut is wired to a screen', () => {
  // A source-level contract (there is no DOM test environment): each action has a registration.
  const dir = join(__dirname, '../../../src/frontend');
  const source = readdirSync(dir)
    .filter((f) => f.endsWith('.tsx'))
    .map((f) => readFileSync(join(dir, f), 'utf8'))
    .join('\n');

  it.each(SHORTCUT_ACTIONS.map((a) => [a]))('%s has a handler', (action) => {
    const registered =
      source.includes(`useShortcut('${action}'`) || source.includes(`register('${action}'`);
    expect(registered).toBe(true);
  });
});
