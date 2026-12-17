import { describe, expect, it } from 'vitest';

import { BUILT_IN_VIEWS, activeFilters, activeView } from '../../../src/frontend/ledger-filters';
import { DEFAULT_QUERY, isFiltered, patchQuery } from '../../../src/frontend/view-model';

describe('built-in ledger views', () => {
  it('are plain queries: unique ids, and each one is detected as the active view', () => {
    expect(new Set(BUILT_IN_VIEWS.map((v) => v.id)).size).toBe(BUILT_IN_VIEWS.length);
    for (const v of BUILT_IN_VIEWS) expect(activeView(v.query)?.id).toBe(v.id);
  });

  it('"All commitments" is the default query and narrows nothing', () => {
    expect(BUILT_IN_VIEWS[0]?.query).toEqual(DEFAULT_QUERY);
    expect(isFiltered(DEFAULT_QUERY)).toBe(false);
  });

  it('paging does not change which view is active; any extra filter does', () => {
    const atRisk = BUILT_IN_VIEWS.find((v) => v.id === 'at-risk');
    expect(atRisk).toBeDefined();
    if (atRisk === undefined) return;
    expect(activeView({ ...atRisk.query, page: 3 })?.id).toBe('at-risk');
    expect(activeView({ ...atRisk.query, search: 'acme' })).toBeNull();
  });

  it('awaiting-acceptance maps to the delivered bucket, never to a made-up status', () => {
    const v = BUILT_IN_VIEWS.find((x) => x.id === 'awaiting');
    expect(v?.query.bucket).toBe('DELIVERED');
  });
});

describe('active filter chips', () => {
  it('shows none for the default query and ignores sorting and paging', () => {
    expect(activeFilters(DEFAULT_QUERY)).toEqual([]);
    expect(activeFilters({ ...DEFAULT_QUERY, sort: 'slack', direction: 'desc', page: 4 })).toEqual(
      [],
    );
  });

  it('shows one chip per narrowing filter, each of which clears only itself', () => {
    const q = {
      ...DEFAULT_QUERY,
      bucket: 'BREACHED',
      search: 'acme',
      customer: 'Initech',
      due: 'OVERDUE',
      linked: 'UNLINKED',
      owner: 'ME',
    } as const;
    const chips = activeFilters(q);
    expect(chips.map((c) => c.key)).toEqual([
      'bucket',
      'search',
      'customer',
      'due',
      'linked',
      'owner',
    ]);
    for (const chip of chips) {
      const next = patchQuery(q, chip.clear);
      expect(activeFilters(next).map((c) => c.key)).toEqual(
        chips.map((c) => c.key).filter((k) => k !== chip.key),
      );
    }
  });

  it('clearing every chip restores the unfiltered query', () => {
    let q = patchQuery(DEFAULT_QUERY, { bucket: 'AT_RISK', search: 'x', owner: 'ME' });
    for (const chip of activeFilters(q)) q = patchQuery(q, chip.clear);
    expect(isFiltered(q)).toBe(false);
  });

  it('shortens a long search so the chip stays readable', () => {
    const chip = activeFilters({ ...DEFAULT_QUERY, search: 'x'.repeat(80) })[0];
    expect(chip?.label.length).toBeLessThan(40);
    expect(chip?.label.endsWith('…')).toBe(true);
  });
});
