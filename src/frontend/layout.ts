import { xcss } from '@forge/react';

/**
 * The three ledger layouts, switched by CSS media queries on UI Kit's own breakpoints (no window
 * measuring, which UI Kit does not offer). The breakpoints are the ADS ones xcss accepts:
 *   narrow  < 48rem (768 px)   cards with a mini Promise Delta
 *   medium  48rem - 64rem      compact table
 *   wide    >= 64rem (1024 px) full table with the shared-calendar timeline
 * ADS has no 700 px breakpoint; 48rem is the nearest one at or above it, so cards also cover
 * 700-767 px. A hidden variant is `display: none`, which removes it from the accessibility tree.
 */
const SM = '@media (min-width: 48rem)';
const MD = '@media (min-width: 64rem)';

export const onlyNarrow = xcss({ display: 'block', [SM]: { display: 'none' } });
export const onlyMedium = xcss({
  display: 'none',
  [SM]: { display: 'block' },
  [MD]: { display: 'none' },
});
export const onlyWide = xcss({ display: 'none', [MD]: { display: 'block' } });

/** A quiet bordered surface for cards and sections (no shadow, small radius, ADS tokens). */
export const surface = xcss({
  borderColor: 'color.border',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderRadius: 'border.radius',
  padding: 'space.150',
  backgroundColor: 'elevation.surface',
});

export const fullWidth = xcss({ width: '100%' });
