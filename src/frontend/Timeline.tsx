import type { CSSProperties, ReactNode } from 'react';

import type { DeltaGeometry, MarkerKind } from '../application/presentation/delta';
import type { LedgerRow } from '../application/presentation/ledger-view';
import { markerLabelLines, pillLayout, pillText } from './horizon-view';

/**
 * The Promise Delta drawn with plain DOM. Positions are the server's percentages of the track; the
 * picture is decorative (hidden from assistive technology) because the same facts are written next
 * to it as text.
 */

/** The server names colours as ADS tokens; here they become the palette's own variables. */
const TOKEN_VAR: Readonly<Record<string, string>> = {
  'color.icon.danger': 'var(--breached-line)',
  'color.icon.warning': 'var(--at-risk-line)',
  'color.icon.accent.yellow': 'var(--watch-line)',
  'color.icon.success': 'var(--on-track-line)',
  'color.border.bold': 'var(--unknown-line)',
};

export function tokenColor(token: string | undefined): string {
  return (token === undefined ? undefined : TOKEN_VAR[token]) ?? 'var(--unknown-line)';
}

const MARKER_CLASS: Readonly<Record<MarkerKind, string>> = {
  stake: 'mk-stake',
  forecast: 'mk-forecast',
  previous: 'mk-previous',
  today: 'mk-today',
  threshold: 'mk-threshold',
  delivered: 'mk-delivered',
};

type Size = 'row' | 'mini' | 'full';

const HEIGHT: Readonly<Record<Size, number>> = { row: 22, mini: 16, full: 30 };

/** The bar, the markers and the arrow that points from the forecast toward the contract date. */
export function Track({
  geometry,
  size = 'row',
}: {
  geometry: DeltaGeometry;
  size?: Size;
}): ReactNode {
  const bar = geometry.bar;
  const color = tokenColor(bar?.token);
  const stake = geometry.markers.find((m) => m.kind === 'stake');
  const forecast = geometry.markers.find((m) => m.kind === 'forecast');
  const arrow =
    bar !== null &&
    !bar.dashed &&
    stake !== undefined &&
    forecast !== undefined &&
    forecast.pct < stake.pct;
  const style = { '--bar': color, height: HEIGHT[size] } as CSSProperties;
  return (
    <div className="tl-track" style={style} aria-hidden="true">
      <i className="tl-base" />
      {bar === null ? null : (
        <i
          className={`tl-bar${bar.dashed ? ' dashed' : ''}`}
          style={{ left: `${String(bar.fromPct)}%`, width: `${String(bar.toPct - bar.fromPct)}%` }}
        />
      )}
      {arrow ? (
        <i className="tl-arrow" style={{ left: `calc(${String(stake.pct)}% - 14px)` }} />
      ) : null}
      {geometry.markers.map((m) => (
        <i
          key={`${m.kind}-${String(m.pct)}`}
          className={`mk ${MARKER_CLASS[m.kind]}`}
          style={{ left: `${String(m.pct)}%` }}
        >
          {m.kind === 'delivered' ? '✓' : null}
        </i>
      ))}
    </div>
  );
}

/** The compact track used on the risk queue and the Jira panel (30-day scale around the promise). */
export function MiniTrack({ geometry }: { geometry: DeltaGeometry }): ReactNode {
  return (
    <div className="tl">
      <Track geometry={geometry} size="mini" />
    </div>
  );
}

/** "Forecast Date / Jan 15, 2027" above each marker: the earlier ends at its marker, the later starts at its. */
function MarkerLabels({ row }: { row: LedgerRow }): ReactNode {
  const lines = markerLabelLines(row);
  return (
    <>
      {lines.map((line, n) => (
        <div key={n} className="tl-labels">
          {line.map((p) =>
            p.kind === 'space' ? (
              <span key={p.key} style={{ width: `${String(p.widthPct)}%` }} />
            ) : (
              <span
                key={p.key}
                className="tl-lbl"
                style={{ width: `${String(p.widthPct)}%`, textAlign: p.align }}
              >
                <small>{p.title}</small>
                <b>{p.date}</b>
              </span>
            ),
          )}
        </div>
      ))}
    </>
  );
}

/** The coloured slack pill centred over the bar. */
function PillRow({ row }: { row: LedgerRow }): ReactNode {
  const text = pillText(row);
  if (text === null) return null;
  const { leftPct, widthPct } = pillLayout(row.timeline, text);
  const status = row.risk?.status ?? 'UNKNOWN';
  return (
    <div className="tl-pillrow">
      <span style={{ width: `${String(leftPct)}%` }} />
      <span style={{ width: `${String(widthPct)}%`, textAlign: 'center' }}>
        <span className={`tl-pill risk-${status}`}>{text}</span>
      </span>
    </div>
  );
}

/** One ledger row's timeline on the shared calendar, with month gridlines behind it. */
export function RowTimeline({
  row,
  monthPcts,
}: {
  row: LedgerRow;
  monthPcts: readonly number[];
}): ReactNode {
  if (row.timeline === null) return <p className="tl-note">{row.deltaName}</p>;
  return (
    <>
      <div className="tl-grid" aria-hidden="true">
        {monthPcts.map((p) => (
          <i key={p} style={{ left: `${String(p)}%` }} />
        ))}
      </div>
      <div className="tl">
        <p className="sr-only">{row.deltaName}</p>
        <MarkerLabels row={row} />
        <Track geometry={row.timeline} />
        <PillRow row={row} />
      </div>
    </>
  );
}
