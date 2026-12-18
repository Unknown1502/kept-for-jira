import type { ReactNode } from 'react';

import type { RiskGroup, RiskItem, RiskQueueView } from '../application/presentation/risk-view';
import type { RiskDisplay } from '../application/presentation/status';
import { callApi } from './api';
import { DimensionChips } from './DimensionChips';
import { useShortcut } from './ShortcutHost';
import { dimensionChips } from './horizon-view';
import { MiniTrack, tokenColor } from './Timeline';
import {
  ArrValue,
  Banner,
  Btn,
  ErrorBanner,
  JiraLink,
  Loading,
  RiskPill,
  SlackValue,
  Spinner,
} from './ui';
import { useRemote } from './use-remote';
import { retainedNotice } from './view-model';

/** What the Risk page's per-item action does here (the server decides which one is offered). */
function actionTarget(kind: RiskItem['action']['kind']): 'detail' | 'jira' {
  return kind === 'open-issue' || kind === 'preview-slip' ? 'jira' : 'detail';
}

function Item({
  item,
  risk,
  showArr,
  onOpen,
}: {
  item: RiskItem;
  risk: RiskDisplay;
  showArr: boolean;
  onOpen: (id: string) => void;
}): ReactNode {
  const target = actionTarget(item.action.kind);
  return (
    <article className="item stack-sm" data-testid={`risk-item-${item.reference}`}>
      <div className="row-between" style={{ gap: 8 }}>
        <Btn
          kind="link"
          onClick={() => {
            onOpen(item.id);
          }}
        >
          {`${item.reference} ${item.title}`}
        </Btn>
        <SlackValue slack={item.slack} />
      </div>
      <div className="row">
        <span className="muted">{item.customerName}</span>
        {showArr ? <ArrValue cell={item.arr} /> : null}
      </div>
      <p>{item.why}</p>
      <DimensionChips
        chips={dimensionChips({
          risk,
          lifecycle: item.lifecycle,
          acceptance: item.acceptance,
          jira: item.jira,
        })}
        risk={risk}
      />
      <MiniTrack geometry={item.mini} />
      <p className="muted sm">{item.dates}</p>
      <div className="row">
        {target === 'jira' && item.action.issueKey !== null ? (
          <>
            <span className="muted sm">
              {item.action.kind === 'preview-slip'
                ? 'Preview a slip in the Kept panel on'
                : 'Recommended: open'}
            </span>
            <JiraLink issueKey={item.action.issueKey} />
          </>
        ) : (
          <Btn
            onClick={() => {
              onOpen(item.id);
            }}
          >
            {item.action.label}
          </Btn>
        )}
      </div>
    </article>
  );
}

function Group({
  group,
  showArr,
  onOpen,
}: {
  group: RiskGroup;
  showArr: boolean;
  onOpen: (id: string) => void;
}): ReactNode {
  return (
    <section className="stack-sm">
      <div className="row">
        <RiskPill display={group.display} />
        <h2>{`${group.display.label} (${String(group.items.length)})`}</h2>
      </div>
      <p className="muted sm">{group.explanation}</p>
      {group.items.length === 0 ? (
        <p className="muted">{group.empty}</p>
      ) : (
        <div className="stack">
          {group.items.map((i) => (
            <Item key={i.id} item={i} risk={group.display} showArr={showArr} onOpen={onOpen} />
          ))}
        </div>
      )}
    </section>
  );
}

/** The queue of promises that need someone to act. There is no exposure total anywhere on it. */
export function RiskView({ onOpen }: { onOpen: (id: string) => void }): ReactNode {
  const remote = useRemote<RiskQueueView>(() => callApi<RiskQueueView>('getRiskQueue'), 'risk');
  const view = remote.data;
  useShortcut('refresh', () => {
    if (remote.loading) return false;
    remote.reload();
    return true;
  });
  if (view === null) {
    return (
      <div className="stack">
        <h1>Risk</h1>
        {remote.error !== null ? (
          <ErrorBanner error={remote.error} onRetry={remote.reload} />
        ) : (
          <Loading label="Loading the risk queue" />
        )}
      </div>
    );
  }
  const total = view.groups.reduce((n, g) => n + g.items.length, 0);
  const arrRows = view.arr ?? [];

  return (
    <div className="stack-lg">
      <header className="row-between">
        <div className="stack-sm" style={{ gap: 2 }}>
          <h1>Risk</h1>
          <p className="sub">
            Promises that need someone to act, worst first, with the next step for each.
          </p>
        </div>
        <div className="row">
          <Btn disabled={remote.loading} onClick={remote.reload}>
            Refresh
          </Btn>
          {remote.loading ? <Spinner label="Refreshing" /> : null}
        </div>
      </header>

      {remote.error !== null ? (
        <Banner appearance="warning" title="Could not refresh">
          {retainedNotice(remote.loadedAt ?? 'earlier')}
        </Banner>
      ) : null}

      <p className="muted" role="status">
        {view.tracked === 0
          ? 'No commitments yet. Record a promise to a customer and Kept will show here when it needs attention.'
          : total === 0
            ? 'Nothing needs attention right now.'
            : `${String(total)} ${total === 1 ? 'promise needs' : 'promises need'} attention.`}
      </p>

      {view.groups.map((g) => (
        <Group key={g.status} group={g} showArr={view.canEdit} onOpen={onOpen} />
      ))}

      <section className="stack-sm">
        <h2>Forecast changes</h2>
        {view.forecastChanges.length === 0 ? (
          <p className="muted">No forecast has moved since the last evaluation.</p>
        ) : (
          <div className="tbl-wrap">
            <table className="tbl reflow">
              <thead>
                <tr>
                  <th>Commitment</th>
                  <th>Forecast</th>
                  <th>Now</th>
                </tr>
              </thead>
              <tbody>
                {view.forecastChanges.map((f) => (
                  <tr key={f.reference}>
                    <td data-label="Commitment">
                      <div className="strong">{f.reference}</div>
                      <div className="muted sm">{f.customerName}</div>
                    </td>
                    <td data-label="Forecast">{`${f.before} → ${f.after}`}</td>
                    <td data-label="Now">{f.now}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="stack-sm">
        <h2>Contract dates in the next 90 days</h2>
        {view.upcoming.length === 0 ? (
          <div className="card">
            <div className="card-b">
              <h3>No contract date in the next 90 days</h3>
              <p className="muted">
                Open promises with a contract date within 90 days appear here.
              </p>
            </div>
          </div>
        ) : (
          <div className="tbl-wrap">
            <table className="tbl reflow">
              <thead>
                <tr>
                  <th>Commitment</th>
                  <th>Contract date</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {view.upcoming.map((u) => (
                  <tr key={u.reference}>
                    <td data-label="Commitment">
                      <div className="strong">{u.reference}</div>
                      <div className="muted sm">{u.customerName}</div>
                    </td>
                    <td data-label="Contract date">{`${u.date}, ${u.relative}`}</td>
                    <td data-label="Status">
                      <RiskPill display={u.risk} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {view.canEdit ? (
        <section className="stack-sm">
          <h2>ARR of the commitments in this queue</h2>
          {view.arrNote !== null ? <p className="muted sm">{view.arrNote}</p> : null}
          {arrRows.length === 0 ? (
            <p className="muted">No ARR is recorded for these commitments.</p>
          ) : (
            <div className="stack-sm">
              {arrRows.map((a) => (
                <div key={a.reference} className="stack-sm" style={{ gap: 3 }}>
                  <div className="row-between" style={{ gap: 8 }}>
                    <span>{`${a.customerName}, ${a.note}`}</span>
                    <span className="strong">{a.text}</span>
                  </div>
                  <div aria-hidden="true">
                    <div
                      className="bar-h"
                      style={{
                        width: `${String(Math.max(1, Math.min(100, a.scalePct)))}%`,
                        ['--bar' as string]: tokenColor(a.token),
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
