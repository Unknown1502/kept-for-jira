import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import type { DiscoveryCandidate, DiscoveryInbox } from '../application/discovery';
import { callApi } from './api';
import { CommitmentForm } from './CommitmentForm';
import { useShortcut } from './ShortcutHost';
import {
  canApprove,
  canDecline,
  canReopen,
  dateText,
  filterCandidates,
  filterCount,
  FILTERS,
  inboxSummary,
  missingText,
  prefillForm,
  rejectProblem,
  statusText,
} from './discovery-view';
import type { CandidateFilter } from './discovery-view';
import { Banner, Btn, Dialog, ErrorBanner, Field, JiraLink, Loading, valueOf } from './ui';

interface Problem {
  code: string;
  message: string;
}

const PILL_CLASS = {
  info: 'pill info',
  warning: 'pill warning',
  success: 'pill eq-ok',
  neutral: 'pill neutral',
} as const;

/**
 * Jira issues that may be customer commitments, found by the rules an administrator set. Editors
 * decide: approve (one commitment, linked), reject with a reason, or dismiss. The list is read as
 * the signed-in user, so Jira's permissions decide what appears. Nothing becomes a commitment here
 * without an editor approving it, and Kept never fills in a customer or contract date Jira lacks.
 */
export function DiscoveryView({
  currency,
  onOpen,
  onSettings,
}: {
  currency: string;
  onOpen: (id: string) => void;
  onSettings: () => void;
}): ReactNode {
  const [inbox, setInbox] = useState<DiscoveryInbox | null>(null);
  const [error, setError] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<CandidateFilter>('OPEN');
  const [approving, setApproving] = useState<DiscoveryCandidate | null>(null);
  const [rejecting, setRejecting] = useState<DiscoveryCandidate | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    const r = await callApi<DiscoveryInbox>('getDiscoveryInbox');
    setLoading(false);
    if (r.ok) setInbox(r.data);
    else setError(r.error);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useShortcut('refresh', () => {
    if (approving !== null) return false;
    void load();
    return true;
  });

  const decide = async (
    c: DiscoveryCandidate,
    decision: 'DISMISS' | 'REOPEN',
    done: string,
  ): Promise<void> => {
    setBusyKey(c.issueKey);
    setMessage(null);
    const r = await callApi<unknown>('decideDiscoveryCandidate', {
      issueKey: c.issueKey,
      decision,
    });
    setBusyKey(null);
    if (r.ok) {
      setMessage(done);
      await load();
    } else setError(r.error);
  };

  if (approving !== null) {
    return (
      <CommitmentForm
        existing={null}
        currency={currency}
        discovery={{
          issueKey: approving.issueKey,
          initial: prefillForm(approving),
          jiraDueDateText: dateText(approving.jiraDueDate),
        }}
        onDone={onOpen}
        onCancel={() => {
          setApproving(null);
          void load();
        }}
      />
    );
  }

  const shown = inbox === null ? [] : filterCandidates(inbox.candidates, filter);

  return (
    <div className="stack-lg">
      <header className="stack-sm" style={{ gap: 2 }}>
        <h1>Discovery</h1>
        <p className="sub">
          Jira issues that may be customer promises. Nothing is recorded until an editor approves
          it, and Kept never fills in a customer or contract date that Jira does not hold.
        </p>
      </header>

      {message !== null ? <Banner appearance="success">{message}</Banner> : null}
      {loading && inbox === null ? (
        <Loading label="Searching Jira with the discovery rules" />
      ) : null}
      {error !== null ? <ErrorBanner error={error} onRetry={() => void load()} /> : null}

      {inbox !== null && inbox.state === 'NOT_CONFIGURED' ? (
        <Banner appearance="info" title="Discovery is not set up">
          <div className="stack-sm">
            <p>{inbox.message}</p>
            <p>
              A Jira administrator chooses what marks an issue as a possible promise: a label such
              as customer-commitment, a custom field that holds the contract date or the customer,
              or a JQL query. Projects and issue types only narrow the search.
            </p>
            {inbox.canConfigure ? (
              <div>
                <Btn kind="primary" onClick={onSettings}>
                  Set up discovery in Settings
                </Btn>
              </div>
            ) : null}
          </div>
        </Banner>
      ) : null}

      {inbox !== null && inbox.state === 'UNAVAILABLE' ? (
        <Banner appearance="warning" title="Jira did not answer the discovery search">
          <div className="stack-sm">
            <p>{inbox.message}</p>
            <div className="row">
              <Btn onClick={() => void load()}>Try again</Btn>
              {inbox.canConfigure ? <Btn onClick={onSettings}>Check the rules</Btn> : null}
            </div>
          </div>
        </Banner>
      ) : null}

      {inbox !== null && inbox.rules.length > 0 ? (
        <section className="card">
          <div className="card-h">
            <h2>Rules</h2>
            {inbox.canConfigure ? (
              <Btn kind="link" onClick={onSettings}>
                Change in Settings
              </Btn>
            ) : null}
          </div>
          <ul className="card-b bare-list">
            {inbox.rules.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {inbox !== null && inbox.state === 'READY' ? (
        <section className="card">
          <div className="card-h">
            <h2>Suggestions</h2>
            <Btn kind="subtle" disabled={loading} onClick={() => void load()}>
              {loading ? 'Refreshing...' : 'Refresh'}
            </Btn>
          </div>
          <div className="card-b stack">
            <p className="muted sm" role="status">
              {inboxSummary(inbox)}
            </p>
            <div className="seg" role="group" aria-label="Show">
              {FILTERS.map((f) => (
                <Btn
                  key={f.value}
                  pressed={filter === f.value}
                  onClick={() => {
                    setFilter(f.value);
                  }}
                >
                  {`${f.label} `}
                  <span className="count">{String(filterCount(inbox.candidates, f.value))}</span>
                </Btn>
              ))}
            </div>
          </div>
          {shown.length === 0 ? (
            <p className="card-b muted">
              {inbox.candidates.length === 0
                ? 'No Jira issue matches the rules right now.'
                : 'Nothing in this view.'}
            </p>
          ) : (
            <div className="tbl-wrap">
              <table className="tbl reflow">
                <caption className="sr-only">Jira issues suggested as customer promises</caption>
                <thead>
                  <tr>
                    <th scope="col">Issue</th>
                    <th scope="col">What Jira says</th>
                    <th scope="col">Why it is here</th>
                    <th scope="col">Status</th>
                    <th scope="col">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((c) => (
                    <Row
                      key={c.issueId}
                      c={c}
                      busy={busyKey === c.issueKey}
                      onOpen={onOpen}
                      onApprove={() => {
                        setMessage(null);
                        setApproving(c);
                      }}
                      onReject={() => {
                        setMessage(null);
                        setRejecting(c);
                      }}
                      onDismiss={() => void decide(c, 'DISMISS', `${c.issueKey} dismissed.`)}
                      onReopen={() =>
                        void decide(c, 'REOPEN', `${c.issueKey} is back in the review list.`)
                      }
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      {rejecting !== null ? (
        <RejectDialog
          c={rejecting}
          onClose={() => {
            setRejecting(null);
          }}
          onDone={() => {
            setMessage(`${rejecting.issueKey} rejected. The reason is kept in the audit history.`);
            setRejecting(null);
            void load();
          }}
        />
      ) : null}
    </div>
  );
}

function Row({
  c,
  busy,
  onOpen,
  onApprove,
  onReject,
  onDismiss,
  onReopen,
}: {
  c: DiscoveryCandidate;
  busy: boolean;
  onOpen: (id: string) => void;
  onApprove: () => void;
  onReject: () => void;
  onDismiss: () => void;
  onReopen: () => void;
}): ReactNode {
  const status = statusText(c.status);
  const missing = missingText(c);
  const contract = dateText(c.contractDate);
  return (
    <tr>
      <td data-label="Issue">
        <JiraLink issueKey={c.issueKey} />
        <div>{c.summary}</div>
        <div className="muted sm">{`${c.issueType} · ${c.statusName}`}</div>
      </td>
      <td data-label="What Jira says">
        <div>
          {c.customerReference === null ? (
            <span className="muted">No customer</span>
          ) : (
            `Customer: ${c.customerReference}`
          )}
        </div>
        <div>
          {contract === null ? (
            <span className="muted">
              {c.contractDateUnreadable ? 'Contract date unreadable' : 'No contract date'}
            </span>
          ) : (
            `Contract date: ${contract}`
          )}
        </div>
        {c.jiraDueDate === null ? null : (
          <div className="muted sm">{`Jira due date ${dateText(c.jiraDueDate) ?? ''} (not used)`}</div>
        )}
      </td>
      <td data-label="Why it is here">
        <ul className="bare-list">
          {c.reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
        {missing === null ? null : <div className="muted sm">{missing}</div>}
      </td>
      <td data-label="Status">
        <span className={PILL_CLASS[status.appearance]}>{status.text}</span>
        {c.decision?.reason == null ? null : (
          <div className="muted sm">{`Reason: ${c.decision.reason}`}</div>
        )}
        {c.trackedBy.map((t) => (
          <div key={t.id}>
            <Btn
              kind="link"
              onClick={() => {
                onOpen(t.id);
              }}
            >
              {`Open ${t.reference}`}
            </Btn>
          </div>
        ))}
      </td>
      <td data-label="Actions">
        <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
          {canApprove(c) ? (
            <Btn kind="primary" disabled={busy} onClick={onApprove}>
              Review and approve
            </Btn>
          ) : null}
          {canDecline(c) ? (
            <>
              <Btn disabled={busy} onClick={onReject}>
                Reject
              </Btn>
              <Btn kind="subtle" disabled={busy} onClick={onDismiss}>
                Dismiss
              </Btn>
            </>
          ) : null}
          {canReopen(c) ? (
            <Btn kind="subtle" disabled={busy} onClick={onReopen}>
              Reopen
            </Btn>
          ) : null}
        </div>
      </td>
    </tr>
  );
}

function RejectDialog({
  c,
  onClose,
  onDone,
}: {
  c: DiscoveryCandidate;
  onClose: () => void;
  onDone: () => void;
}): ReactNode {
  const [reason, setReason] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Problem | null>(null);
  const problem = rejectProblem(reason);

  const submit = async (): Promise<void> => {
    setShowErrors(true);
    if (problem !== null) return;
    setBusy(true);
    setError(null);
    const r = await callApi<unknown>('decideDiscoveryCandidate', {
      issueKey: c.issueKey,
      decision: 'REJECT',
      reason: reason.trim(),
    });
    setBusy(false);
    if (r.ok) onDone();
    else setError(r.error);
  };

  return (
    <Dialog
      title={`Reject ${c.issueKey}?`}
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Go back</Btn>
          <Btn kind="primary" disabled={busy} onClick={() => void submit()}>
            Reject
          </Btn>
        </>
      }
    >
      <div className="stack">
        <p>
          It will not be suggested for review again unless someone reopens it. The reason is kept in
          the audit history.
        </p>
        <Field
          id="reject-reason"
          label="Why is this not a customer promise? (required)"
          error={showErrors ? problem : null}
        >
          <textarea
            id="reject-reason"
            className="textarea"
            maxLength={500}
            value={reason}
            aria-invalid={showErrors && problem !== null}
            onChange={(e) => {
              setReason(valueOf(e));
            }}
          />
        </Field>
        {error !== null ? <ErrorBanner error={error} /> : null}
      </div>
    </Dialog>
  );
}
