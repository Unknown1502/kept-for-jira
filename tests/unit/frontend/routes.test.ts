import { describe, expect, it } from 'vitest';

import { asHistory, parseRoute, routePath, SUBPAGES } from '../../../src/frontend/routes';

describe('routes (Jira global-page subpages)', () => {
  it('the app root and /commitments are the ledger', () => {
    for (const p of ['', '/', '/commitments', '/commitments/', 'commitments']) {
      expect(parseRoute(p)).toEqual({ name: 'ledger' });
    }
  });

  it('/risk is the risk queue', () => {
    expect(parseRoute('/risk')).toEqual({ name: 'risk' });
    expect(parseRoute('/risk/')).toEqual({ name: 'risk' });
    // Repeated slashes are ignored: a route only selects a view, it carries no data.
    expect(parseRoute('//risk//')).toEqual({ name: 'risk' });
  });

  it('/commitments/<id> is a commitment, and the id is validated', () => {
    const id = '3f2b8a52-1c4e-4d5a-9e0c-7a6b5c4d3e2f';
    expect(parseRoute(`/commitments/${id}`)).toEqual({ name: 'detail', id });
    expect(parseRoute(`/commitments/${id}?tab=history#x`)).toEqual({ name: 'detail', id });
  });

  it('anything unrecognised falls back to the ledger, never to a half-parsed route', () => {
    const bad: unknown[] = [
      '/nope',
      '/commitments/../risk',
      '/commitments/a b',
      `/commitments/${'x'.repeat(65)}`,
      '/commitments/<script>',
      '/commitments/id/extra',
      null,
      undefined,
      42,
      {},
    ];
    for (const p of bad) expect(parseRoute(p)).toEqual({ name: 'ledger' });
  });

  it('routePath is the inverse of parseRoute', () => {
    for (const r of [
      { name: 'ledger' },
      { name: 'risk' },
      { name: 'detail', id: 'abc-123_DEF' },
    ] as const) {
      expect(parseRoute(routePath(r))).toEqual(r);
    }
  });

  it('the manifest subpages are exactly the routes the app serves', () => {
    expect(SUBPAGES.map((s) => s.route)).toEqual(['commitments', 'risk']);
    for (const s of SUBPAGES) expect(parseRoute(`/${s.route}`).name).not.toBe('detail');
  });
});

describe('asHistory (the bridge object is checked, not trusted)', () => {
  it('accepts an object with a location and push, and tolerates a missing listen', () => {
    const pushed: string[] = [];
    const h = asHistory({
      location: { pathname: '/risk' },
      push: (p: string) => pushed.push(p),
    });
    expect(h?.pathname()).toBe('/risk');
    h?.push('/commitments');
    expect(pushed).toEqual(['/commitments']);
    expect(h?.listen(() => undefined)).toBeNull();
  });

  it('wraps listen so the callback gets a pathname', () => {
    let handler: ((l: unknown) => void) | null = null;
    const h = asHistory({
      location: { pathname: '/' },
      push: () => undefined,
      listen: (fn: (l: unknown) => void) => {
        handler = fn;
        return () => undefined;
      },
    });
    const seen: string[] = [];
    h?.listen((p) => seen.push(p));
    (handler as ((l: unknown) => void) | null)?.({ pathname: '/risk' });
    (handler as ((l: unknown) => void) | null)?.({ nope: 1 });
    expect(seen).toEqual(['/risk', '']);
  });

  it('rejects anything that is not a history', () => {
    for (const x of [
      null,
      undefined,
      1,
      'x',
      {},
      { location: {} },
      { location: { pathname: 3 } },
    ]) {
      expect(asHistory(x)).toBeNull();
    }
  });
});
