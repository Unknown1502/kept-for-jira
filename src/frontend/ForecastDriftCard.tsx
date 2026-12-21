import type { ReactNode } from 'react';
import { useId } from 'react';

import type { ForecastDriftView } from '../application/forecast-drift';
import { formatDate } from '../application/presentation/format';
import { callApi } from './api';
import { Card } from './DetailParts';
import { cardKey } from './detail-view-model';
import {
  changeText,
  DRIFT_NOTE,
  driftStats,
  driftTone,
  riskChangeText,
  trendGeometry,
} from './forecast-drift-view';
import type { TrendGeometry } from './forecast-drift-view';
import { Btn, ErrorBanner, Loading } from './ui';
import { useRemote } from './use-remote';

const GLYPH = { ok: '✓', attention: '▲', unknown: '?' } as const;

/** Compact trend picture. Theme tokens only; the text equivalent below it carries the same facts. */
function Trend({ g, summary }: { g: TrendGeometry; summary: string }): ReactNode {
  const titleId = useId();
  const line = g.points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  return (
    <svg
      className="drift-chart"
      viewBox={`0 0 ${String(g.width)} ${String(g.height)}`}
      role="img"
      aria-labelledby={titleId}
    >
      <title id={titleId}>{summary}</title>
      {g.contractY === null ? null : (
        <>
          <line
            x1={64}
            x2={g.width - 12}
            y1={g.contractY}
            y2={g.contractY}
            className="drift-contract"
          />
          <text x={g.width - 12} y={g.contractY - 4} textAnchor="end" className="drift-axis">
            Contract date
          </text>
        </>
      )}
      <text x={60} y={g.top.y + 4} textAnchor="end" className="drift-axis">
        {g.top.label}
      </text>
      <text x={60} y={g.bottom.y + 4} textAnchor="end" className="drift-axis">
        {g.bottom.label}
      </text>
      <polyline points={line} className="drift-line" fill="none" />
      {g.points.map((p, i) => (
        <circle
          key={p.label + String(i)}
          cx={p.x}
          cy={p.y}
          r={i === 0 || i === g.points.length - 1 ? 4 : 2.5}
          className={i === 0 ? 'drift-dot drift-base' : 'drift-dot'}
        />
      ))}
      <text x={64} y={g.height - 4} className="drift-axis">
        {g.firstEvaluated}
      </text>
      <text x={g.width - 12} y={g.height - 4} textAnchor="end" className="drift-axis">
        {g.lastEvaluated}
      </text>
    </svg>
  );
}

/**
 * The drift picture and its text equivalent for data already in hand. `refresh` is left out where
 * there is nothing to reload, such as the printed Proof Pack.
 */
export function ForecastDriftContent({
  d,
  refresh,
}: {
  d: ForecastDriftView;
  refresh?: { readonly loading: boolean; readonly onClick: () => void };
}): ReactNode {
  const head = driftTone(d);
  const geometry = trendGeometry(d);
  return (
    <div className="stack" data-testid="forecast-drift">
      <div className="row" style={{ alignItems: 'baseline' }}>
        <span className={`pill eq-${head.tone}`}>
          <span aria-hidden="true">{GLYPH[head.tone]}</span>
          {head.label}
        </span>
        <span className="muted">{d.sentence}</span>
        {refresh === undefined ? null : (
          <Btn kind="subtle" disabled={refresh.loading} onClick={refresh.onClick}>
            Refresh
          </Btn>
        )}
      </div>

      {d.state === 'NO_HISTORY' ? null : (
        <dl className="tiles">
          {driftStats(d).map((s) => (
            <div key={s.label} className="tile">
              <dd>{s.value}</dd>
              <dt>{s.label}</dt>
            </div>
          ))}
        </dl>
      )}

      {geometry === null ? null : <Trend g={geometry} summary={d.sentence} />}

      {d.baseline === null || d.latest === null ? null : (
        <p className="muted sm">
          {`Baseline: ${formatDate(d.baseline.forecastDate)} (evaluated ${formatDate(d.baseline.evaluatedOn)}). Latest: ${formatDate(d.latest.forecastDate)} (evaluated ${formatDate(d.latest.evaluatedOn)}). Contract date: ${formatDate(d.contractDate)}.`}
        </p>
      )}

      {d.changes.length > 0 ? (
        <div className="stack-sm">
          <h3 className="eyebrow">Forecast changes</h3>
          <ul className="eq-list" aria-label="Forecast changes">
            {d.changes.map((c) => (
              <li key={`${c.atDay}:${c.to}`} className="eq-item">
                {changeText(c)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {d.riskChanges.length > 0 ? (
        <div className="stack-sm">
          <h3 className="eyebrow">Risk-state changes</h3>
          <ul className="eq-list" aria-label="Risk-state changes">
            {d.riskChanges.map((c) => (
              <li key={`${c.atDay}:${c.to}`} className="eq-item">
                {riskChangeText(c)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <p className="muted sm">{DRIFT_NOTE}</p>
    </div>
  );
}

export function ForecastDriftBody({
  id,
  revision = 0,
}: {
  id: string;
  /** Bumped by the host when the commitment was re-evaluated or edited. */
  revision?: number;
}): ReactNode {
  const remote = useRemote<ForecastDriftView>(
    () => callApi<ForecastDriftView>('getForecastDrift', { id }),
    cardKey(id, revision),
  );
  const d = remote.data;
  if (d === null) {
    return remote.error !== null ? (
      <ErrorBanner error={remote.error} onRetry={remote.reload} />
    ) : (
      <Loading label="Reading stored forecasts" />
    );
  }
  return (
    <ForecastDriftContent d={d} refresh={{ loading: remote.loading, onClick: remote.reload }} />
  );
}

export function ForecastDriftCard({
  id,
  revision = 0,
}: {
  id: string;
  revision?: number;
}): ReactNode {
  return (
    <Card title="Forecast drift">
      <ForecastDriftBody id={id} revision={revision} />
    </Card>
  );
}
