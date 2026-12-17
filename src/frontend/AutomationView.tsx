import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import type { AutomationItem, AutomationStatus } from '../application/automation-status';
import { callApi } from './api';
import {
  describeError,
  describeInstant,
  describeSource,
  STATE_GLYPH,
  STATE_LABEL,
} from './automation-view';
import { Banner, Btn, ErrorBanner, Loading, PageHeader } from './ui';

function Item({ item }: { item: AutomationItem }): ReactNode {
  return (
    <section className="card" aria-labelledby={`auto-${item.key}`}>
      <div className="card-h">
        <h2 id={`auto-${item.key}`}>{item.name}</h2>
        <span className={`pill auto-${item.state}`}>
          <span aria-hidden="true">{STATE_GLYPH[item.state]}</span>
          {STATE_LABEL[item.state]}
        </span>
      </div>
      <div className="card-b stack-sm">
        <p>{item.what}</p>
        <dl className="kv">
          <dt className="k">Starts when</dt>
          <dd>{item.trigger}</dd>
          <dt className="k">Evidence</dt>
          <dd>{item.evidence}</dd>
          <dt className="k">Last activity</dt>
          <dd>{describeInstant(item.lastActivityAt)}</dd>
        </dl>
        {item.counts.length === 0 ? null : (
          <ul className="chips" aria-label="Counts">
            {item.counts.map((c) => (
              <li key={c.label} className="chip">{`${c.label}: ${String(c.value)}`}</li>
            ))}
          </ul>
        )}
        {item.required.length === 0 ? null : (
          <Banner appearance="warning" title="Still needed">
            <ul>
              {item.required.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </Banner>
        )}
        {item.manualChecks.length === 0 ? null : (
          <p className="muted">{item.manualChecks.join(' ')}</p>
        )}
      </div>
    </section>
  );
}

/**
 * Automation Center. Shows only the automations Kept really has, each with what it has actually
 * done. Nothing is "Working" unless the app has stored evidence of it working.
 */
export function AutomationView(): ReactNode {
  const [status, setStatus] = useState<AutomationStatus | null>(null);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    const r = await callApi<AutomationStatus>('getAutomationStatus');
    setBusy(false);
    if (r.ok) {
      setStatus(r.data);
      setError(null);
    } else setError(r.error);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (error !== null) return <ErrorBanner error={error} onRetry={() => void load()} />;
  if (status === null) return <Loading label="Loading automation status" />;

  return (
    <div className="stack-lg">
      <PageHeader
        title="Automation"
        subtitle={`What runs without anyone clicking, and what it has done. Checked ${describeInstant(status.generatedAt)}.`}
        actions={
          <Btn
            onClick={() => {
              void load();
            }}
            disabled={busy}
          >
            Refresh
          </Btn>
        }
      />
      <div className="stack">
        {status.items.map((i) => (
          <Item key={i.key} item={i} />
        ))}
      </div>

      <section className="card" aria-labelledby="auto-failures">
        <div className="card-h">
          <h2 id="auto-failures">Recent failures</h2>
        </div>
        <div className="card-b">
          {status.recentFailures.length === 0 ? (
            <p className="muted">No failed events or notifications are on record.</p>
          ) : (
            <div className="tbl-wrap">
              <table className="tbl reflow">
                <caption className="sr-only">Recent failed events and notifications</caption>
                <thead>
                  <tr>
                    <th scope="col">What</th>
                    <th scope="col">Outcome</th>
                    <th scope="col">Reason</th>
                    <th scope="col">Attempts</th>
                    <th scope="col">When</th>
                  </tr>
                </thead>
                <tbody>
                  {status.recentFailures.map((f) => (
                    <tr key={`${f.source}-${f.name}-${f.at}`}>
                      <td data-label="What">{describeSource(f.name)}</td>
                      <td data-label="Outcome">
                        {f.outcome === 'RETRY_PENDING' ? 'Will retry' : 'Failed'}
                      </td>
                      <td data-label="Reason">{describeError(f.errorCode)}</td>
                      <td data-label="Attempts">{f.attempts}</td>
                      <td data-label="When">{describeInstant(f.at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      <section className="card" aria-labelledby="auto-not">
        <div className="card-h">
          <h2 id="auto-not">Not automated</h2>
        </div>
        <div className="card-b">
          <ul>
            {status.notAutomated.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  );
}
