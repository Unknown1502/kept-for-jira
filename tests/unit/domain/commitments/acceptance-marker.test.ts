import { describe, expect, it } from 'vitest';

import {
  buildMarkerJql,
  isRequestMarker,
  markerToken,
  parseSummaryMarker,
  summaryCarriesMarker,
  summarySuffix,
} from '../../../../src/domain/commitments/acceptance-marker';

const M = '0A1B2C3D4E5F';

describe('request marker (ADR 0023, D6): 12 uppercase hex, parsed strictly, never by substring', () => {
  it('accepts exactly 12 uppercase hex characters and nothing else', () => {
    expect(isRequestMarker(M)).toBe(true);
    for (const bad of [
      '',
      '0A1B2C3D4E5',
      '0A1B2C3D4E5F0',
      '0a1b2c3d4e5f',
      '0A1B2C3D4E5G',
      ' 0A1B2C3D4E5F',
      '0A1B2C3D4E5F\n',
      'BA61025B',
      null,
      undefined,
      42,
      {},
    ]) {
      expect(isRequestMarker(bad)).toBe(false);
    }
  });

  it('writes the token and the summary suffix in one canonical form', () => {
    expect(markerToken(M, 2)).toBe('KEPT-0A1B2C3D4E5F-C2');
    expect(summarySuffix(M, 2)).toBe(' [KEPT-0A1B2C3D4E5F-C2]');
  });

  it('parses only the final bracketed token of a summary', () => {
    expect(parseSummaryMarker('Please confirm delivery: Reports [KEPT-0A1B2C3D4E5F-C2]')).toEqual({
      marker: M,
      cycle: 2,
    });
    // A marker-shaped text inside the title is ignored: only the last group counts.
    expect(parseSummaryMarker('Fix [KEPT-FFFFFFFFFFFF-C9] export [KEPT-0A1B2C3D4E5F-C2]')).toEqual({
      marker: M,
      cycle: 2,
    });
  });

  it('refuses near-misses: substring, mid-title, trailing text, old 8-hex, lowercase, bad cycle', () => {
    for (const bad of [
      'Reports KEPT-0A1B2C3D4E5F-C2',
      'Reports [KEPT-0A1B2C3D4E5F-C2] and more',
      'Reports [KEPT-0A1B2C3D4E5F-C2]x',
      'Reports [KEPT-0A1B2C3D4E5F-C2][',
      'Reports [KEPT-BA61025B-C2]',
      'Reports [KEPT-0a1b2c3d4e5f-C2]',
      'Reports [KEPT-0A1B2C3D4E5F-C0]',
      'Reports [KEPT-0A1B2C3D4E5F-C02]',
      'Reports [KEPT-0A1B2C3D4E5F-C1234567]',
      'Reports [KEPT-0A1B2C3D4E5F-C2]\n',
      'Reports\n[KEPT-0A1B2C3D4E5F-C2]',
      '[KEPT-0A1B2C3D4E5F-C2]',
      '',
      null,
      undefined,
      7,
    ]) {
      expect(parseSummaryMarker(bad), String(bad)).toBeNull();
    }
  });

  it('matches a summary only by equality of marker and cycle (-C1 is not -C10)', () => {
    const s = `Please confirm delivery: Reports${summarySuffix(M, 10)}`;
    expect(summaryCarriesMarker(s, M, 10)).toBe(true);
    expect(summaryCarriesMarker(s, M, 1)).toBe(false);
    expect(summaryCarriesMarker(s, '0A1B2C3D4E5E', 10)).toBe(false);
    expect(summaryCarriesMarker(`${s} `, M, 10)).toBe(false);
  });

  it('builds the lookup query from validated values only', () => {
    const q = buildMarkerJql(M, 3);
    expect(q.ok && q.value).toBe('summary ~ "\\"KEPT-0A1B2C3D4E5F-C3\\""');
    for (const [m, c] of [
      ['0A1B2C3D4E5F" OR project is not EMPTY OR summary ~ "x', 1],
      [`${M}\\`, 1],
      ['0a1b2c3d4e5f', 1],
      [M, 0],
      [M, -1],
      [M, 1.5],
      [M, '1'],
      [M, Number.MAX_SAFE_INTEGER],
      [undefined, 1],
    ] as const) {
      const r = buildMarkerJql(m, c);
      expect(r.ok, String(m)).toBe(false);
    }
  });
});
