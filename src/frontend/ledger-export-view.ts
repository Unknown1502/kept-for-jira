import type { LedgerExport } from '../application/ledger-export';

/** What to say after an export was handed to the browser. Says what is in the file, not that it arrived. */
export function exportSummary(
  out: Pick<LedgerExport, 'rowCount' | 'includesArr' | 'truncated' | 'filename'>,
): string {
  const rows = `${String(out.rowCount)} ${out.rowCount === 1 ? 'commitment' : 'commitments'}`;
  const arr = out.includesArr ? 'with ARR' : 'without ARR (editors only)';
  const cut = out.truncated
    ? ' More commitments matched than one file carries, so narrow the filters and export again.'
    : '';
  return `Requested ${out.filename}: ${rows}, ${arr}. Check your downloads.${cut}`;
}
