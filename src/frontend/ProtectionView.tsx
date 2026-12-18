import { useState } from 'react';
import type { ReactNode } from 'react';

import type { ProtectionAction, ProtectionPromiseRef } from '../application/protection-actions';
import { CATEGORY_LABEL } from '../application/protection-actions';
import type { ProtectionCenterView } from '../application/protection-center';
import { formatDate } from '../application/presentation/format';
import { riskDisplay } from '../application/presentation/status';
import { callApi } from './api';
import { OwnerName } from './DetailParts';
import {
  areaProblems,
  emptyState,
  filterActions,
  filterCounts,
  FILTERS,
  freshnessText,
  severityTone,
} from './protection-view';
import type { ProtectionFilter } from './protection-view';
import { useShortcut } from './ShortcutHost';
import { Banner, Btn, ErrorBanner, JiraLink, Loading, PageHeader, RiskPill, Spinner } from './ui';
import { useRemote } from './use-remote';
import { retainedNotice } from './view-model';

export interface ProtectionHandlers {
  readonly onOpen: (commitmentId: string) => void;
  readonly onRelease: (projectKey: string) => void;
  readonly onSetup: (target: 'settings' | 'automation') => void;
}

function Promises({ promises }: { promises: readonly ProtectionPromiseRef[] }): ReactNode {
  return (
    <ul className="bare-list stack-sm">
      {promises.map((p) => (
        <li key={p.id} className="row" style={{ flexWrap: 'wrap' }}>
          <strong>{p.reference}</strong>
          <span>{p.customerName}</span>
          <span className="muted">{`due ${formatDate(p.dueDate)}`}</span>
          {p.risk === null ? (
            <span className="muted">Not evaluated</span>
          ) : (
            <RiskPill display={riskDisplay(p.risk)} />
          )}
          {p.slackDays === null ? null : (
            <span className="muted sm">{`${String(p.slackDays)} days of room`}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

function ActionButton({
  action,
  handlers,
}: {
  action: ProtectionAction;
  handlers: ProtectionHandlers;
}): ReactNode {
  const t = action.target;
  switch (t.kind) {
    case 'commitment':
      return (
        <Btn
          onClick={() => {
            handlers.onOpen(t.id);
          }}
        >
          {t.label}
        </Btn>
      );
    case 'jira-issue':
      return (
        <span className="row">
          <span className="muted sm">Open in Jira:</span>
          <JiraLink issueKey={t.issueKey} />
        </span>
      );
    case 'release':
      return (
        <Btn
          onClick={() => {
            handlers.onRelease(t.projectKey);
          }}
        >
          {t.label}
        </Btn>
      );
    case 'settings':
    case 'automation':
      return (
        <Btn
          onClick={() => {
            handlers.onSetup(t.kind);
          }}
        >
          {t.label}
        </Btn>
      );
  }
}

function ActionCard({
  action,
  handlers,
}: {
  action: ProtectionAction;
  handlers: ProtectionHandlers;
}): ReactNode {
  const sev = severityTone(action.severity);
  const fresh = freshnessText(action);
  return (
    <li>
      <article className="item stack-sm" data-testid={`protection-${action.id}`}>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <span className={`pill ${sev.tone}`}>{sev.label}</span>
          <span className="muted sm">{CATEGORY_LABEL[action.category]}</span>
          <span
            className="muted sm"
            title={action.rankReason}
          >{`Priority ${String(action.rank)}`}</span>
        </div>
        <h2>{action.title}</h2>
        <p>{action.explanation}</p>
        {action.promises.length === 0 ? null : <Promises promises={action.promises} />}
        <p>
          <span className="strong">Next: </span>
          {action.recommendation}
        </p>
        {action.note === null ? null : <p className="muted sm">{action.note}</p>}
        <div className="row-between" style={{ flexWrap: 'wrap' }}>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            {action.owners.length === 0 ? null : (
              <span className="muted sm">
                {action.owners.length === 1 ? 'Promise owner: ' : 'Promise owners: '}
                {action.owners.map((o, i) => (
                  <span key={o}>
                    {i > 0 ? ', ' : ''}
                    <OwnerName accountId={o} />
                  </span>
                ))}
              </span>
            )}
            {fresh === '' ? null : <span className="muted sm">{fresh}</span>}
          </div>
          <ActionButton action={action} handlers={handlers} />
        </div>
      </article>
    </li>
  );
}

/**
 * "Which customer promises need protecting today, why, and what should the owner do next?" The
 * server ranks the list and says how much it could read; this screen filters and words it. It
 * only reads: opening it saves, sends and changes nothing.
 */
export function ProtectionView(handlers: ProtectionHandlers): ReactNode {
  const remote = useRemote<ProtectionCenterView>(
    () => callApi<ProtectionCenterView>('getProtectionCenter'),
    'protection',
  );
  const [filter, setFilter] = useState<ProtectionFilter>('ALL');
  useShortcut('refresh', () => {
    if (remote.loading) return false;
    remote.reload();
    return true;
  });
  const view = remote.data;

  if (view === null) {
    return (
      <div className="stack">
        <PageHeader title="Promise Protection" />
        {remote.error !== null ? (
          <ErrorBanner error={remote.error} onRetry={remote.reload} />
        ) : (
          <Loading label="Checking your customer promises" />
        )}
      </div>
    );
  }

  const counts = filterCounts(view.actions);
  const shown = filterActions(view.actions, filter);
  const problems = areaProblems(view);
  const empty = shown.length === 0 ? emptyState(view, filter) : null;

  return (
    <div className="stack-lg">
      <PageHeader
        title="Promise Protection"
        subtitle="Find and resolve the issues threatening customer delivery promises."
        actions={
          <>
            <Btn disabled={remote.loading} onClick={remote.reload}>
              Refresh
            </Btn>
            {remote.loading ? <Spinner label="Refreshing" /> : null}
          </>
        }
      />

      {remote.error !== null ? (
        <Banner appearance="warning" title="Could not refresh">
          {retainedNotice(remote.loadedAt ?? 'earlier')}
        </Banner>
      ) : null}

      {problems.length === 0 ? null : (
        <Banner appearance="warning" title="Kept could not check everything">
          <ul className="plain-list stack-sm">
            {problems.map((p) => (
              <li key={p.key}>
                <span className="strong">{p.label}: </span>
                {p.note}
              </li>
            ))}
          </ul>
        </Banner>
      )}

      <p className="muted" role="status">
        {counts.ALL === 0
          ? 'Nothing found to act on.'
          : `${String(counts.ALL)} ${counts.ALL === 1 ? 'action' : 'actions'}, ${String(counts.CRITICAL)} critical. Ranked by severity, then type, then the nearest contract date.`}
        {view.lastEvaluatedOn === null
          ? ''
          : ` Latest stored evaluation ${formatDate(view.lastEvaluatedOn)}.`}
      </p>

      <div className="row" role="group" aria-label="Show actions" style={{ flexWrap: 'wrap' }}>
        {FILTERS.map((f) => (
          <Btn
            key={f.key}
            kind={filter === f.key ? 'primary' : 'default'}
            pressed={filter === f.key}
            onClick={() => {
              setFilter(f.key);
            }}
          >
            {`${f.label} (${String(counts[f.key])})`}
          </Btn>
        ))}
      </div>

      {empty === null ? (
        <ol className="stack bare-list" aria-label="Actions, highest priority first">
          {shown.map((a) => (
            <ActionCard key={a.id} action={a} handlers={handlers} />
          ))}
        </ol>
      ) : (
        <section className="item stack-sm">
          <h2>{empty.title}</h2>
          <p className="muted">{empty.detail}</p>
        </section>
      )}

      <details className="stack-sm">
        <summary>What Kept checked</summary>
        <ul className="plain-list stack-sm">
          {view.coverage.map((c) => (
            <li key={c.key}>
              <span className="strong">{c.label}: </span>
              {c.state === 'EVALUATED'
                ? 'checked. '
                : c.state === 'PARTIAL'
                  ? 'partly checked. '
                  : 'not checked. '}
              {c.note}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
