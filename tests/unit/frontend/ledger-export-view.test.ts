import { describe, expect, it } from 'vitest';

import { exportSummary } from '../../../src/frontend/ledger-export-view';

const base = {
  filename: 'kept-ledger-2026-12-17.csv',
  rowCount: 5,
  includesArr: true,
  truncated: false,
};

describe('exportSummary', () => {
  it('names the file, the count and whether ARR is in it', () => {
    expect(exportSummary(base)).toBe(
      'Requested kept-ledger-2026-12-17.csv: 5 commitments, with ARR. Check your downloads.',
    );
  });
  it('says plainly that a viewer file has no ARR', () => {
    expect(exportSummary({ ...base, includesArr: false })).toContain('without ARR');
  });
  it('uses the singular and warns when the file was cut', () => {
    const t = exportSummary({ ...base, rowCount: 1, truncated: true });
    expect(t).toContain('1 commitment,');
    expect(t).toContain('narrow the filters');
  });
});
