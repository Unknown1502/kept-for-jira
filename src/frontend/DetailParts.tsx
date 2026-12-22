import { requestJira } from '@forge/bridge';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import type {
  CommitmentViewModel,
  EvidenceRow,
  TimelineEntry,
} from '../application/presentation/commitment-view';
import { isErasedAccount } from '../domain/privacy/personal-data';
import { DimensionChips } from './DimensionChips';
import {
  actorLine,
  changeLine,
  contractRows,
  ENGINE_NOTE,
  EVIDENCE_NOTE,
  FORECAST_DISCLAIMER,
  FULFILMENT_NOTE,
  jiraStatusText,
  metricCells,
  SAME_WORK_INTRO,
  SAME_WORK_NONE,
  stageIsComplete,
  TIMELINE_NOTE,
  whyRows,
} from './detail-view-model';
import type { MetricCell } from './detail-view-model';
import { dimensionChips } from './horizon-view';
import { Btn, JiraLink, RiskPill } from './ui';

/** A bordered card with a title row (title left, a quiet note and actions right). */
export function Card({
  title,
  note,
  actions,
  children,
}: {
  title: string;
  note?: string;
  actions?: ReactNode;
  children: ReactNode;
}): ReactNode {
  return (
    <section className="card">
      <div className="card-h">
        <h2>{title}</h2>
        <div className="row">
          {note === undefined ? null : <span className="muted sm">{note}</span>}
          {actions}
        </div>
      </div>
      <div className="card-b">{children}</div>
    </section>
  );
}

function RailCard({ title, children }: { title: string; children: ReactNode }): ReactNode {
  return (
    <section className="card">
      <div className="card-b stack">
        <h2>{title}</h2>
        {children}
      </div>
    </section>
  );
}

/** The owner's display name, asked of Jira as the signed-in user; the id is never shown raw. */
export function OwnerName({ accountId }: { accountId: string }): ReactNode {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    if (accountId.length === 0 || isErasedAccount(accountId)) return;
    let live = true;
    void requestJira(`/rest/api/3/user?accountId=${encodeURIComponent(accountId)}`)
      .then(async (r) => {
        if (!r.ok) return;
        const body = (await r.json()) as { displayName?: unknown };
        if (live && typeof body.displayName === 'string') setName(body.displayName);
      })
      .catch(() => {
        // Not available (for example outside Jira): the neutral label below stays.
      });
    return () => {
      live = false;
    };
  }, [accountId]);
  if (accountId.length === 0) return <span className="muted">Not in source</span>;
  // ADR 0024: the account was closed and its ID erased; an Editor can assign a new owner.
  if (isErasedAccount(accountId)) return <span className="muted">Erased account</span>;
  return <span>{name ?? 'Assigned owner'}</span>;
}

// ---- Summary: states, sentence, delta slot, four facts ------------------------------------------

/** The four state dimensions as chips (never merged), and when they were last evaluated. */
export function StateRow({ v }: { v: CommitmentViewModel }): ReactNode {
  const chips = dimensionChips({
    risk: v.status.risk,
    lifecycle: v.status.lifecycle,
    acceptance: v.status.acceptance,
    jira: v.evidence.map((e) => ({ key: e.issueKey, status: e.jiraStatus })),
  });
  return (
    <div className="row-between">
      <DimensionChips chips={chips} risk={v.status.risk} />
      <span className="muted sm">{v.status.evaluated ?? 'Not evaluated yet'}</span>
    </div>
  );
}

function Metric({ cell }: { cell: MetricCell }): ReactNode {
  return (
    <div className="metric">
      <span className="k">{cell.label}</span>
      <span className={cell.style === 'figure' ? 'big' : 'mid'}>{cell.figure}</span>
      {cell.note === null ? null : <span className={`sm tone-${cell.tone}`}>{cell.note}</span>}
    </div>
  );
}

/**
 * Slack, ARR, business consequence, warning lead time. A viewer has no ARR cell (metricCells
 * builds none), so the others share the row.
 */
export function MetricsBand({ v }: { v: CommitmentViewModel }): ReactNode {
  return (
    <div className="metrics">
      {metricCells(v).map((c) => (
        <Metric key={c.key} cell={c} />
      ))}
    </div>
  );
}

// ---- Why Kept shows this forecast ---------------------------------------------------------------

export function WhyCard({
  why,
  onReevaluate,
  busy,
}: {
  why: NonNullable<CommitmentViewModel['why']>;
  onReevaluate: (() => void) | null;
  busy: boolean;
}): ReactNode {
  return (
    <details className="card details" open>
      <summary className="card-h">
        <span>Why Kept shows this forecast</span>
        <span className="muted sm">{ENGINE_NOTE}</span>
      </summary>
      <div className="card-b stack">
        {whyRows(why).map((r) => (
          <div key={r.label} className="frow">
            <span className="k">{r.label}</span>
            <span>{r.text}</span>
          </div>
        ))}
        <p className="muted sm">{FORECAST_DISCLAIMER}</p>
        {onReevaluate === null ? null : (
          <div>
            <Btn disabled={busy} onClick={onReevaluate}>
              Re-evaluate now
            </Btn>
          </div>
        )}
      </div>
    </details>
  );
}

// ---- Next step ----------------------------------------------------------------------------------

export function NextStep({
  v,
  canAct,
  busy,
  onRun,
}: {
  v: CommitmentViewModel;
  canAct: boolean;
  busy: boolean;
  onRun: () => void;
}): ReactNode {
  const step = v.nextStep.action;
  return (
    <div className="banner info" role="status">
      <h3>Next step</h3>
      <div className="stack-sm">
        <span>{v.nextStep.text}</span>
        {step.kind === 'open-issue' && step.issueKey !== null ? (
          <div>
            <JiraLink issueKey={step.issueKey} />
          </div>
        ) : null}
        {canAct &&
        (step.kind === 'activate' ||
          step.kind === 'renegotiate' ||
          step.kind === 'mark-ready' ||
          step.kind === 'resolve-request' ||
          step.kind === 'retry-request') ? (
          <div>
            <Btn disabled={busy} onClick={onRun}>
              {step.label}
            </Btn>
          </div>
        ) : null}
      </div>
    </div>
  );
}

// ---- Delivery evidence from Jira ----------------------------------------------------------------

function JiraStatus({ status }: { status: string }): ReactNode {
  const s = jiraStatusText(status);
  return <span className={s.missing ? 'muted' : undefined}>{s.text}</span>;
}

function Version({ e }: { e: EvidenceRow }): ReactNode {
  return (
    <>
      <div>{e.fixVersion}</div>
      {e.fixVersionNote === null ? null : <div className="muted sm">{e.fixVersionNote}</div>}
    </>
  );
}

export function EvidenceCard({
  rows,
  note,
  children,
}: {
  rows: readonly EvidenceRow[];
  note: string | null;
  children?: ReactNode;
}): ReactNode {
  return (
    <Card title="Delivery evidence from Jira" note={EVIDENCE_NOTE}>
      <div className="stack">
        {rows.length === 0 ? (
          <p className="muted">No Jira work is linked, so delivery cannot be forecast.</p>
        ) : (
          <div className="tbl-wrap">
            <table className="tbl reflow">
              <caption className="sr-only">Delivery evidence from Jira</caption>
              <thead>
                <tr>
                  <th scope="col">Work item</th>
                  <th scope="col">Jira status</th>
                  <th scope="col">Fix version and date</th>
                  <th scope="col">Relationship</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.issueKey}>
                    <td data-label="Work item">
                      <b>
                        <JiraLink issueKey={e.issueKey} />
                      </b>
                      <div className="muted sm">{`Due ${e.dueDate}`}</div>
                    </td>
                    <td data-label="Jira status">
                      <JiraStatus status={e.jiraStatus} />
                    </td>
                    <td data-label="Fix version and date">
                      <Version e={e} />
                    </td>
                    <td data-label="Relationship">{e.role}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {note === null ? null : <p className="muted sm">{note}</p>}
        {children}
      </div>
    </Card>
  );
}

// ---- Timeline and audit -------------------------------------------------------------------------

function TimelineItem({ e }: { e: TimelineEntry }): ReactNode {
  const change = changeLine(e);
  return (
    <li className="tle">
      <div className="row">
        <b>{e.title}</b>
        <span className="pill neutral">{e.provenance}</span>
      </div>
      <div className="muted sm">
        {e.actorIsAccount ? (
          <>
            <OwnerName accountId={e.actor} /> · {e.when}
          </>
        ) : (
          actorLine(e)
        )}
      </div>
      {change === null ? null : (
        <div className="sm">
          <span className="muted">{change.before}</span>
          <span aria-label="changed to"> → </span>
          <b>{change.after}</b>
        </div>
      )}
      {e.explanation === null ? null : (
        <details className="sm">
          <summary>Explanation</summary>
          <p className="muted">{e.explanation}</p>
        </details>
      )}
    </li>
  );
}

export function TimelineCard({ entries }: { entries: readonly TimelineEntry[] }): ReactNode {
  return (
    <Card title="Timeline and audit" note={TIMELINE_NOTE}>
      {entries.length === 0 ? (
        <p className="muted">No activity yet.</p>
      ) : (
        <ol className="tl-list">
          {entries.map((e) => (
            <TimelineItem key={e.key} e={e} />
          ))}
        </ol>
      )}
    </Card>
  );
}

// ---- Right rail ---------------------------------------------------------------------------------

export function LifecycleCard({ v }: { v: CommitmentViewModel }): ReactNode {
  const t = v.lifecycleTracker;
  return (
    <RailCard title="Lifecycle">
      <ol className="steps" aria-label="Commitment lifecycle">
        {t.stages.map((s, i) => (
          <li key={s.label} data-s={stageIsComplete(t, i) ? 'done' : s.state}>
            {s.label}
          </li>
        ))}
      </ol>
      {t.waived ? <span className="pill neutral">Waived</span> : null}
      <p className="muted sm">{FULFILMENT_NOTE}</p>
    </RailCard>
  );
}

export function AcceptanceCard({ v }: { v: CommitmentViewModel }): ReactNode {
  return (
    <RailCard title="Customer acceptance">
      <b>{v.status.acceptance}</b>
      <p className="muted sm">{v.acceptanceText}</p>
    </RailCard>
  );
}

export function ContractCard({
  v,
  onEdit,
}: {
  v: CommitmentViewModel;
  onEdit: (() => void) | null;
}): ReactNode {
  return (
    <RailCard title="Contract">
      <div className="stack-sm">
        {contractRows(v.contract).map((r) => (
          <div key={r.label} className="frow">
            <span className="k">{r.label}</span>
            <span className={r.subdued ? 'muted' : undefined}>{r.text}</span>
          </div>
        ))}
        <div className="frow">
          <span className="k">Owner</span>
          <OwnerName accountId={v.ownerAccountId} />
        </div>
      </div>
      {onEdit === null ? null : (
        <div>
          <Btn onClick={onEdit}>Edit details</Btn>
        </div>
      )}
    </RailCard>
  );
}

export function SameWorkCard({
  related,
  onOpen,
}: {
  related: CommitmentViewModel['related'];
  onOpen: (id: string) => void;
}): ReactNode {
  return (
    <RailCard title="Same Jira work, other promises">
      <p className="muted sm">{related.length === 0 ? SAME_WORK_NONE : SAME_WORK_INTRO}</p>
      {related.map((r) => (
        <div key={r.id} className="stack-sm">
          <div className="row-between">
            <Btn
              kind="link"
              onClick={() => {
                onOpen(r.id);
              }}
            >
              {r.customerName}
            </Btn>
            {r.risk === null ? null : <RiskPill display={r.risk} />}
          </div>
          <span className="muted sm">{r.line}</span>
        </div>
      ))}
    </RailCard>
  );
}
