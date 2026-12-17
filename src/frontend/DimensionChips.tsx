import type { ReactNode } from 'react';

import type { RiskDisplay } from '../application/presentation/status';
import type { DimensionChip } from './horizon-view';

/**
 * The four state dimensions as four separate chips, each "Name: value". The same on every screen
 * (ledger, risk queue, detail, Jira panel) so a promise reads the same wherever it appears. Only
 * the forecast-risk chip is tinted, and its words stay in the chip: colour is never the only signal.
 */
export function DimensionChips({
  chips,
  risk,
}: {
  chips: readonly DimensionChip[];
  risk: RiskDisplay | null;
}): ReactNode {
  return (
    <div className="chips">
      {chips.map((c) => (
        <span
          key={c.key}
          className={`chip${c.key === 'risk' && risk !== null ? ` risk-${risk.status}` : ''}`}
          data-testid={`chip-${c.key}`}
        >
          <span>{`${c.label}:`}</span>
          <b>{c.value}</b>
        </span>
      ))}
    </div>
  );
}
