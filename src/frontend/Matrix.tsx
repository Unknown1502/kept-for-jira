import type { ReactNode } from 'react';

import type { LedgerRow, LedgerView as LedgerModel } from '../application/presentation/ledger-view';
import { DimensionChips } from './DimensionChips';
import { dimensionChips } from './horizon-view';
import { horizonTitle, monthCells } from './matrix-view';
import { RowTimeline } from './Timeline';
import { JiraLink } from './ui';

interface Props {
  readonly view: LedgerModel;
  readonly selectedId: string;
  readonly onSelect: (id: string) => void;
}

/** "$60,000 ARR", or "ARR: Not in source": a missing value is never a number. Absent for viewers. */
function arrLine(row: LedgerRow): string {
  return row.arr.kind === 'value' ? `${row.arr.text} ARR` : `ARR: ${row.arr.text}`;
}

function Identity({
  row,
  arrVisible,
  onSelect,
}: {
  row: LedgerRow;
  arrVisible: boolean;
  onSelect: (id: string) => void;
}): ReactNode {
  return (
    <div className="stack-sm" style={{ gap: 4 }}>
      <div className="row" style={{ gap: 6 }}>
        <span className="ref">{row.reference}</span>
      </div>
      <button
        type="button"
        className="mx-pick"
        data-testid={`horizon-row-${row.reference}`}
        aria-label={`${row.reference} ${row.customerName}, ${row.title}. Show proof`}
        onClick={() => {
          onSelect(row.id);
        }}
      >
        <span className="cust">{row.customerName}</span>
        <span className="what" style={{ display: 'block' }}>
          {row.title}
        </span>
      </button>
      <div className="row sm" style={{ gap: 6 }}>
        {row.jira.length === 0 ? (
          <span className="muted">No linked work</span>
        ) : (
          row.jira.map((j) => <JiraLink key={j.key} issueKey={j.key} />)
        )}
        {arrVisible ? <span className="muted">{`· ${arrLine(row)}`}</span> : null}
      </div>
    </div>
  );
}

/**
 * The ledger as a Horizon Matrix: identity on the left, the shared Delta Horizon calendar on the
 * right, the four state dimensions in a strip under each row. The matrix reflows by its own width
 * (a container query), so beside the docked inspector it stacks sooner than on a wide page.
 * Selecting a row drives the Proof Inspector.
 */
export function HorizonMatrix({ view, selectedId, onSelect }: Props): ReactNode {
  const months = monthCells(view.axis.months);
  return (
    <div className="mx" role="list" aria-label="Commitments">
      <div className="mx-head">
        <div className="mx-hl">
          <div className="mx-hc">Commitment &amp; Customer</div>
          <div className="mx-hc">Promise Deliverable</div>
          <div className="mx-hc">Linked Jira &amp; ARR</div>
        </div>
        <div className="mx-hr">
          <div className="mx-title">
            <span>{horizonTitle(view.axis)}</span>
            <span className="muted">{view.todayLabel}</span>
          </div>
          <div className="mx-months" aria-hidden="true">
            {months.map((m) => (
              <span key={m.key} className="mx-month" style={{ width: `${String(m.widthPct)}%` }}>
                {m.label}
              </span>
            ))}
          </div>
        </div>
      </div>
      <div className="mx-stackhead">{`${view.todayLabel}. Rows show forecast and contract date on one shared calendar.`}</div>
      {view.rows.map((r) => (
        <article
          key={r.id}
          role="listitem"
          className={`mx-row${r.id === selectedId ? ' sel' : ''}`}
          aria-current={r.id === selectedId ? 'true' : undefined}
        >
          <div className="mx-main">
            <div className="mx-id">
              <Identity row={r} arrVisible={view.arrVisible} onSelect={onSelect} />
            </div>
            <div className="mx-tl">
              <RowTimeline row={r} monthPcts={months.map((m) => m.leftPct).filter((p) => p > 0)} />
            </div>
          </div>
          <div className="mx-chips">
            <DimensionChips chips={dimensionChips(r)} risk={r.risk} />
          </div>
        </article>
      ))}
    </div>
  );
}
