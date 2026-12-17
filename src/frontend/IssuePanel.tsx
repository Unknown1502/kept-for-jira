import { events, router, view as bridgeView } from '@forge/bridge';
import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import type {
  IssueCommitmentRow,
  IssueContextView,
  SimulatedCommitment,
  SimulationResult,
} from '../application/issue-context';
import { riskDisplay } from '../application/presentation/status';
import { callApi } from './api';
import { DimensionChips } from './DimensionChips';
import { dimensionChips } from './horizon-view';
import {
  clampDelay,
  dateLabel,
  delayLabel,
  evidenceNote,
  hiddenCount,
  hostIssueBanner,
  MAX_SLIDER_DAYS,
  moreHint,
  nextActionText,
  OPEN_FAILED,
  openCommitmentTarget,
  panelHeading,
  SHOW_LESS,
  SHOW_MORE,
  SIMULATION_BANNER,
  simulationAnnouncement,
  slackChangeLabel,
  statusChangeLabel,
  visibleRows,
} from './issue-view-model';
import { MiniTrack } from './Timeline';
import { Banner, Btn, ErrorBanner, Loading, RiskPill, SlackValue } from './ui';
import { retainedNotice } from './view-model';

const statusName = (s: string): string => riskDisplay(s).label;

function CommitmentRow({
  row,
  onOpen,
}: {
  row: IssueCommitmentRow;
  onOpen: (id: string) => void;
}): ReactNode {
  const note = evidenceNote(row.evidence);
  return (
    <article className="item stack-sm" data-testid={`panel-row-${row.reference}`}>
      <div className="row-between" style={{ gap: 8 }}>
        <span className="strong">{row.customerName}</span>
        <RiskPill display={row.display.risk} />
      </div>
      <Btn
        kind="link"
        onClick={() => {
          onOpen(row.id);
        }}
      >
        {`${row.reference} ${row.title}`}
      </Btn>
      <DimensionChips
        chips={dimensionChips({
          risk: row.display.risk,
          lifecycle: row.lifecycle,
          acceptance: row.acceptance,
          jira: row.jira,
        })}
        risk={row.display.risk}
      />
      <MiniTrack geometry={row.display.mini} />
      <p className="muted sm">{row.display.miniName}</p>
      <p>{row.display.promisedLine}</p>
      <div className="row" style={{ gap: 24 }}>
        <div className="kv">
          <span className="k">Slack</span>
          <SlackValue slack={row.display.slack} />
        </div>
        {row.arrText === undefined ? null : (
          <div className="kv">
            <span className="k">ARR</span>
            <span className={row.arr === null || row.arr === undefined ? 'muted' : ''}>
              {row.arrText}
            </span>
          </div>
        )}
      </div>
      {row.display.consequence !== null ? (
        <p className="muted sm">{`If missed: ${row.display.consequence}`}</p>
      ) : null}
      {note !== null ? <p className="sm">{note}</p> : null}
      <p className="sm">{`Next: ${nextActionText(row.nextAction)}`}</p>
    </article>
  );
}

function SimulatedRow({ c }: { c: SimulatedCommitment }): ReactNode {
  return (
    <article className="item stack-sm">
      <div className="strong">{`${c.customerName} · ${c.reference}`}</div>
      <div className="muted sm">{`Promised ${dateLabel(c.dueDate)}`}</div>
      <div className="row">
        <RiskPill display={riskDisplay(c.before.status)} />
        <span aria-hidden="true">→</span>
        <RiskPill display={riskDisplay(c.after.status)} />
      </div>
      <p>{statusChangeLabel(c.before.status, c.after.status, statusName)}</p>
      <p>{`Forecast ${dateLabel(c.before.forecastDate, 'none')} → ${dateLabel(c.after.forecastDate, 'none')}`}</p>
      <p>{`Slack ${c.before.slackDays === null ? 'unknown' : String(c.before.slackDays)} → ${c.after.slackDays === null ? 'unknown' : String(c.after.slackDays)} (${slackChangeLabel(c.slackChangeDays)})`}</p>
      {c.arrText === undefined ? null : <p className="muted sm">{`ARR ${c.arrText}`}</p>}
    </article>
  );
}

function SimulationPanel({ disabled }: { disabled: boolean }): ReactNode {
  const [days, setDays] = useState(14);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SimulationResult | null>(null);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);

  const run = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    // Only the delay is sent. The issue is taken from the platform context on the server.
    const r = await callApi<SimulationResult>('simulateSlip', { delayDays: days });
    setBusy(false);
    if (r.ok) setResult(r.data);
    else setError(r.error);
  };
  const reset = (): void => {
    setResult(null);
    setError(null);
    setDays(14);
  };

  return (
    <section className="stack-sm">
      <h2>What if this issue slips?</h2>
      <p className="muted sm">
        Move this issue&apos;s delivery later and see which customer promises it would put at risk.
        Nothing is changed in Jira or in Kept.
      </p>
      <label htmlFor="slip-delay" className="label">{`Delay: ${delayLabel(days)}`}</label>
      <div className="range">
        <input
          id="slip-delay"
          type="range"
          min={0}
          max={MAX_SLIDER_DAYS}
          step={1}
          value={days}
          onChange={(e) => {
            setDays(clampDelay(Number(e.target.value)));
          }}
        />
      </div>
      <div className="row">
        <Btn kind="primary" disabled={busy || disabled} onClick={() => void run()}>
          {`Simulate ${delayLabel(days)}`}
        </Btn>
        <Btn disabled={busy || (result === null && error === null)} onClick={reset}>
          Reset
        </Btn>
      </div>
      {busy ? <Loading label="Simulating" /> : null}
      {error === null ? null : <ErrorBanner error={error} />}
      {/* Polite live region: always mounted, so a result is announced when its text arrives. */}
      <div role="status">
        {result === null ? null : (
          <Banner appearance="warning" title={SIMULATION_BANNER} live={false}>
            {simulationAnnouncement(result)}
          </Banner>
        )}
      </div>
      {result === null ? null : (
        <div className="stack-sm">
          {result.currentDeliveryDate !== null && result.hypotheticalDeliveryDate !== null ? (
            <p className="strong">
              {`Delivery of ${result.issueKey}: ${dateLabel(result.currentDeliveryDate)} → ${dateLabel(result.hypotheticalDeliveryDate)}`}
            </p>
          ) : null}
          {result.commitments.map((c) => (
            <SimulatedRow key={c.id} c={c} />
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * Jira issue-context panel. The platform context arrives asynchronously, so "not here yet" renders
 * as LOADING, never as an empty commitment list. The data request carries no issue identifier: the
 * server reads the host issue from the platform context.
 */
function hasIssueKey(extension: unknown): boolean {
  if (typeof extension !== 'object' || extension === null) return false;
  const issue = (extension as { issue?: unknown }).issue;
  return (
    typeof issue === 'object' &&
    issue !== null &&
    typeof (issue as { key?: unknown }).key === 'string'
  );
}

export function IssuePanel(): ReactNode {
  const [context, setContext] = useState<{ extension?: unknown } | undefined>(undefined);
  const [view, setView] = useState<IssueContextView | null>(null);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);

  useEffect(() => {
    void bridgeView
      .getContext()
      .then((c) => {
        setContext(c);
      })
      .catch(() => {
        setContext({});
      });
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    // ARR arrives already formatted (editors only), so no currency lookup is needed here.
    const r = await callApi<IssueContextView>('getIssueContext');
    setLoading(false);
    if (r.ok) {
      setView(r.data);
      setError(null);
      setLoadedAt(new Date().toLocaleString('en-US'));
    } else {
      // Keep the last good view on screen (labelled) rather than blanking the panel.
      setError(r.error);
    }
  }, []);

  const hasIssue = context !== undefined && hasIssueKey(context.extension);
  useEffect(() => {
    if (hasIssue) void load();
  }, [hasIssue, load]);

  // Refresh when the issue changes in Jira (documented for issue-view modules; delay of seconds).
  useEffect(() => {
    if (!hasIssue) return undefined;
    let cancelled = false;
    let unsubscribe: (() => void) | null = null;
    events
      .on('JIRA_ISSUE_CHANGED', () => {
        void load();
      })
      .then((s) => {
        if (cancelled) {
          s.unsubscribe();
        } else {
          unsubscribe = () => {
            s.unsubscribe();
          };
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [hasIssue, load]);

  const open = (id: string): void => {
    setOpenFailed(false);
    router.navigate(openCommitmentTarget(id)).catch(() => {
      setOpenFailed(true);
    });
  };

  if (context === undefined)
    return (
      <div className="page">
        <Loading label="Loading issue" />
      </div>
    );
  if (!hasIssue) {
    return (
      <div className="page">
        <Banner appearance="info" title="Open on a Jira issue">
          This panel shows customer commitments for the issue it is opened on.
        </Banner>
      </div>
    );
  }
  if (view === null) {
    return (
      <div className="page">
        {error !== null ? (
          <ErrorBanner error={error} onRetry={() => void load()} />
        ) : (
          <Loading label="Loading customer commitments" />
        )}
      </div>
    );
  }

  const banner = hostIssueBanner(view.hostIssue);
  const count = view.commitments.length;
  const shown = visibleRows(view.commitments, expanded);
  const hidden = hiddenCount(count, expanded);

  return (
    <div className="page" style={{ padding: 12 }}>
      <div className="stack-lg">
        <div className="stack-sm">
          <div className="row-between" style={{ gap: 8 }}>
            <h1 style={{ fontSize: 16 }}>Kept</h1>
            {view.worst !== null ? <RiskPill display={view.worst} /> : null}
          </div>
          <p className="strong">{panelHeading(count, view.issueKey)}</p>
          <p className="muted sm">{`${view.summary} ${view.evaluated}`}</p>
        </div>

        {error !== null ? (
          <Banner appearance="warning" title="Could not refresh">
            <div className="stack-sm">
              <span>{retainedNotice(loadedAt ?? 'earlier')}</span>
              <div>
                <Btn onClick={() => void load()}>Try again</Btn>
              </div>
            </div>
          </Banner>
        ) : null}
        {banner.kind === 'warning' ? <Banner appearance="warning">{banner.message}</Banner> : null}
        {openFailed ? <Banner appearance="info">{OPEN_FAILED}</Banner> : null}

        {count === 0 ? (
          <p className="muted">
            {view.closedCount > 0
              ? `${String(view.closedCount)} closed or draft commitment(s) are linked.`
              : 'Link a customer commitment to this issue in Kept to see it here.'}
          </p>
        ) : (
          <div className="stack">
            <p className="muted sm">
              Least slack first. Each promise is judged against its own contract date.
            </p>
            {shown.map((row) => (
              <CommitmentRow key={row.id} row={row} onOpen={open} />
            ))}
            {count > shown.length || expanded ? (
              <div className="stack-sm">
                {hidden > 0 ? <p className="sm">{moreHint(hidden)}</p> : null}
                <div>
                  <Btn
                    onClick={() => {
                      setExpanded((e) => !e);
                    }}
                  >
                    {expanded ? SHOW_LESS : SHOW_MORE}
                  </Btn>
                </div>
              </div>
            ) : null}
            {view.commitmentsTruncated ? (
              <p className="muted sm">
                Only the first commitments are shown; open the Kept page for the rest.
              </p>
            ) : null}
          </div>
        )}

        <SimulationPanel disabled={count === 0} />

        <div className="row">
          <Btn disabled={loading} onClick={() => void load()}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </Btn>
        </div>
      </div>
    </div>
  );
}
