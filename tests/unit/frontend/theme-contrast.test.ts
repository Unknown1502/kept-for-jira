import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/*
 * Live dark-mode audit (dev site): muted text on the selected ledger row measured 4.47:1, below the
 * 4.5:1 WCAG AA floor for body text. The muted colour is the Jira token `--ds-text-subtlest`, so the
 * only knob Kept owns is the selected-row background (`--sel-bg`). These tests pin that pairing
 * against both the value the Jira host really supplies in dark mode (measured in the iframe) and
 * Kept's own fallback, so a later palette tweak cannot silently regress it.
 */

const css = readFileSync(join(process.cwd(), 'src/frontend/styles.css'), 'utf8');

/** `--ds-text-subtlest` as the Jira host resolved it in the dark theme: rgb(150, 153, 158). */
const HOST_DARK_MUTED = '#96999e';
const AA_BODY = 4.5;

function block(selector: string): string {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`missing css block ${selector}`);
  const open = css.indexOf('{', start);
  const close = css.indexOf('}', open);
  return css.slice(open + 1, close);
}

function token(scope: string, name: string): string {
  const match = new RegExp(`${name}:\\s*([^;]+);`).exec(scope);
  if (!match?.[1]) throw new Error(`missing token ${name}`);
  return match[1].trim();
}

/** The fixed fallback inside `var(--ds-x, #abc123)`, or the plain hex itself. */
function hexOf(value: string): string {
  const long = /#[0-9a-fA-F]{6}\b/.exec(value);
  if (long) return long[0].toLowerCase();
  const [, r, g, b] = /#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])\b/.exec(value) ?? [];
  if (r === undefined || g === undefined || b === undefined) {
    throw new Error(`no hex colour in ${value}`);
  }
  return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
}

function channel(hex: string, at: number): number {
  const v = parseInt(hex.slice(at, at + 2), 16) / 255;
  return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function luminance(hex: string): number {
  return 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe('selected-row contrast (dark theme)', () => {
  const dark = block("html[data-color-mode='dark']");
  const selected = hexOf(token(dark, '--sel-bg'));

  it('muted text from the Jira host is readable on the selected row', () => {
    expect(contrast(HOST_DARK_MUTED, selected)).toBeGreaterThanOrEqual(AA_BODY);
  });

  it('the fallback muted colour is readable on the selected row too', () => {
    expect(contrast(hexOf(token(dark, '--ink-3')), selected)).toBeGreaterThanOrEqual(AA_BODY);
  });

  it('the secondary text colour is readable on the selected row', () => {
    expect(contrast(hexOf(token(dark, '--ink-2')), selected)).toBeGreaterThanOrEqual(AA_BODY);
  });

  it('the selected row is still distinguishable from the page surface', () => {
    // Selection is also carried by the left edge bar and aria-current, never by this tint alone,
    // but the tint must stay visible: a ratio of 1.0 would mean it vanished.
    expect(contrast(selected, hexOf(token(dark, '--surface')))).toBeGreaterThanOrEqual(1.1);
  });
});

describe('selected-row contrast (light theme)', () => {
  const light = block(':root');
  const selected = hexOf(token(light, '--sel-bg'));

  it('muted text is readable on the selected row', () => {
    expect(contrast(hexOf(token(light, '--ink-3')), selected)).toBeGreaterThanOrEqual(AA_BODY);
  });

  it('the selected row is still distinguishable from the white surface', () => {
    expect(contrast(selected, hexOf(token(light, '--surface')))).toBeGreaterThanOrEqual(1.05);
  });

  it('the print scope keeps the same selected-row tint as the light theme', () => {
    const print = css.slice(css.indexOf("html[data-color-mode='dark'] .proof,"));
    expect(hexOf(token(print, '--sel-bg'))).toBe(selected);
  });
});

/*
 * Live light-mode audit: `--ink-3` (muted text) measured 4.29:1 on `--surface-2`, which is the
 * background of the setup banner, the timeline header and the month labels. Muted text is used for
 * real information (dates, counts), so it has to clear AA on every surface it can sit on.
 */
describe('muted text contrast on every surface it can sit on', () => {
  const surfaces = ['--bg', '--surface', '--surface-2', '--sel-bg'] as const;

  it.each(surfaces)('light theme: --ink-3 on %s', (name) => {
    const light = block(':root');
    expect(
      contrast(hexOf(token(light, '--ink-3')), hexOf(token(light, name))),
    ).toBeGreaterThanOrEqual(AA_BODY);
  });

  it.each(surfaces)('dark theme fallbacks: --ink-3 on %s', (name) => {
    const dark = block("html[data-color-mode='dark']");
    expect(
      contrast(hexOf(token(dark, '--ink-3')), hexOf(token(dark, name))),
    ).toBeGreaterThanOrEqual(AA_BODY);
  });

  it('the print scope uses the same muted colour as the light theme', () => {
    const print = css.slice(css.indexOf("html[data-color-mode='dark'] .proof,"));
    expect(hexOf(token(print, '--ink-3'))).toBe(hexOf(token(block(':root'), '--ink-3')));
  });
});

/*
 * Risk chips and banners carry their words in a tinted pill or strip. The live audit only sees the
 * states that happen to be on screen, so every state pair is pinned here for both themes. Dark
 * values come from Kept's own fallbacks (the Jira tokens are the preferred source at runtime).
 */
describe('chip and banner colour pairs', () => {
  const states = ['on-track', 'watch', 'at-risk', 'breached', 'unplanned', 'unknown', 'delivered'];
  const themes = [
    ['light', ':root'],
    ['dark', "html[data-color-mode='dark']"],
  ] as const;

  for (const [label, selector] of themes) {
    describe(`${label} theme`, () => {
      const scope = block(selector);

      it.each(states)('%s chip text on its tint', (state) => {
        const fg = hexOf(token(scope, `--${state}-fg`));
        const bg = hexOf(token(scope, `--${state}-bg`));
        expect(contrast(fg, bg)).toBeGreaterThanOrEqual(AA_BODY);
      });

      it.each(['warning', 'error', 'success', 'info'])('body text on the %s banner', (kind) => {
        expect(
          contrast(hexOf(token(scope, '--ink')), hexOf(token(scope, `--banner-${kind}`))),
        ).toBeGreaterThanOrEqual(AA_BODY);
      });

      it('info pill text on its tint', () => {
        expect(
          contrast(hexOf(token(scope, '--info-fg')), hexOf(token(scope, '--info-bg'))),
        ).toBeGreaterThanOrEqual(AA_BODY);
      });

      it('inverted primary button text on its fill', () => {
        expect(
          contrast(hexOf(token(scope, '--on-ink')), hexOf(token(scope, '--ink'))),
        ).toBeGreaterThanOrEqual(AA_BODY);
      });
    });
  }
});
