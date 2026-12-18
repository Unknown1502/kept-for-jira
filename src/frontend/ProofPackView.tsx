import type { ReactNode } from 'react';

import { formatDate } from '../application/presentation/format';
import type { ProofAuditEntry, ProofPack } from '../application/proof-pack';
import { callApi } from './api';
import { OwnerName } from './DetailParts';
import { ForecastDriftContent } from './ForecastDriftCard';
import {
  actorLabel,
  deliveryHeadline,
  fixVersionText,
  PRINT_HINT,
  statusLine,
} from './proof-pack-view';
import { Banner, Btn, ErrorBanner, Loading } from './ui';
import { useRemote } from './use-remote';

function Fact({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return (
    <div className="proof-fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Actor({ actor }: { actor: ProofAuditEntry['actor'] }): ReactNode {
  const fixed = actorLabel(actor);
  return fixed !== null ? <span>{fixed}</span> : <OwnerName accountId={actor.accountId ?? ''} />;
}

function Section({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children: ReactNode;
}): ReactNode {
  return (
    <section className="proof-sec stack-sm">
      <h2>{title}</h2>
      {note === undefined ? null : <p className="muted sm">{note}</p>}
      {children}
    </section>
  );
}

function Report({ p }: { p: ProofPack }): ReactNode {
  const pr = p.promise;
  const evidenceUnavailable = !p.evidence.read;
  return (
    <article className="proof stack-lg" aria-label={`Proof Pack for ${pr.reference}`}>
      <header className="proof-head stack-sm">
        <div className="muted strong">Kept · Customer commitment proof pack</div>
        <h1>{`${pr.reference} ${pr.title}`}</h1>
        <p>{pr.customerName}</p>
        <p className="muted sm">{`Report date ${formatDate(p.generatedOn)}. ${statusLine(p)}`}</p>
      </header>

      {p.status === 'INCOMPLETE' ? (
        <Banner appearance="warning" title="This report is incomplete">
          <ul className="bare-list stack-sm">
            {p.sections
              .filter((s) => s.state === 'UNAVAILABLE')
              .map((s) => (
                <li key={s.key}>{`${s.label}: ${s.note ?? 'Not available.'}`}</li>
              ))}
          </ul>
        </Banner>
      ) : null}

      <Section title="The promise">
        <dl className="proof-facts">
          <Fact label="Contract date">{formatDate(pr.contractDate)}</Fact>
          {pr.originalContractDate === pr.contractDate ? null : (
            <Fact label="Original contract date">{formatDate(pr.originalContractDate)}</Fact>
          )}
          <Fact label="Grace days">{String(pr.graceDays)}</Fact>
          <Fact label="Commitment owner">
            <OwnerName accountId={pr.ownerAccountId} />
          </Fact>
          <Fact label="Lifecycle">{pr.lifecycle}</Fact>
          <Fact label="Customer acceptance">{p.acceptance.label}</Fact>
        </dl>
        {pr.description === null ? null : <p>{pr.description}</p>}
        {pr.renegotiations.length === 0 ? null : (
          <>
            <h3>Contract date changes</h3>
            <ul className="bare-list stack-sm">
              {pr.renegotiations.map((r) => (
                <li key={`${r.atDay}:${r.to}`}>
                  {`${formatDate(r.atDay)}: ${formatDate(r.from)} to ${formatDate(r.to)}, by `}
                  <Actor actor={r.actor} />
                </li>
              ))}
            </ul>
          </>
        )}
      </Section>

      <Section
        title="Delivery forecast"
        note="An estimate made from the linked Jira work. It is not a delivery date."
      >
        {p.forecast.evaluated ? (
          <dl className="proof-facts">
            <Fact label="Forecast risk">{p.forecast.risk ?? ''}</Fact>
            <Fact label="Latest forecast">
              {p.forecast.forecastDate === null
                ? 'No forecast date'
                : formatDate(p.forecast.forecastDate)}
            </Fact>
            <Fact label="Promise Delta">{p.forecast.promiseDelta ?? 'Not available'}</Fact>
            <Fact label="Last evaluated">
              {p.forecast.lastEvaluatedOn === null
                ? 'Never'
                : formatDate(p.forecast.lastEvaluatedOn)}
            </Fact>
            <Fact label="Original forecast">
              {p.forecast.original === null
                ? 'Not enough history'
                : `${formatDate(p.forecast.original.forecastDate)}, evaluated ${formatDate(p.forecast.original.evaluatedOn)}`}
            </Fact>
          </dl>
        ) : (
          <p>This promise has not been evaluated yet, so there is no forecast.</p>
        )}
      </Section>

      <Section
        title="Actual delivery"
        note="What Jira reports about the work. This is a fact about Jira, not about the customer."
      >
        <p className="strong">{deliveryHeadline(p.delivery)}</p>
        <p className="muted sm">{p.delivery.note}</p>
      </Section>

      <Section title="Customer acceptance">
        <p className="strong">{p.acceptance.label}</p>
        <p className="muted sm">
          {p.acceptance.decidedOn === null
            ? p.acceptance.note
            : `${p.acceptance.note} Decision recorded ${formatDate(p.acceptance.decidedOn)}.`}
        </p>
      </Section>

      <Section
        title="Jira delivery evidence"
        note={`Read from Jira on ${formatDate(p.evidence.readOn)}.`}
      >
        {evidenceUnavailable && p.evidence.unavailableNote !== null ? (
          <p className="muted">{p.evidence.unavailableNote}</p>
        ) : null}
        {p.evidence.issues.length === 0 ? (
          <p>No Jira work is linked to this promise.</p>
        ) : (
          <table className="tbl proof-table">
            <thead>
              <tr>
                <th>Issue</th>
                <th>Jira status</th>
                <th>Assignee</th>
                <th>Fix version</th>
                <th>Last updated</th>
              </tr>
            </thead>
            <tbody>
              {p.evidence.issues.map((i) => (
                <tr key={i.issueKey}>
                  <td>
                    <span className="strong">{i.issueKey}</span>
                    <div className="muted sm">
                      {i.role === 'PRIMARY' ? 'Primary' : 'Supporting'}
                    </div>
                  </td>
                  <td>
                    {i.availability === 'OK'
                      ? (i.jiraStatus ?? 'Not read')
                      : i.availability === 'NOT_ACCESSIBLE'
                        ? 'Not accessible'
                        : 'Could not be read'}
                    {i.resolvedOn === null ? null : (
                      <div className="muted sm">{`Resolved ${formatDate(i.resolvedOn)}`}</div>
                    )}
                  </td>
                  <td>
                    {i.assigned === null ? 'Not read' : i.assigned ? 'Assigned' : 'Unassigned'}
                  </td>
                  <td>
                    {i.fixVersions.length === 0
                      ? i.availability === 'OK'
                        ? 'None'
                        : 'Not read'
                      : i.fixVersions.map((v) => <div key={v.name}>{fixVersionText(v)}</div>)}
                  </td>
                  <td>{i.lastUpdated === null ? 'Not read' : formatDate(i.lastUpdated)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {p.evidence.flags.length === 0 ? null : (
          <>
            <h3>Evidence quality</h3>
            <ul className="bare-list stack-sm">
              {p.evidence.flags.map((f) => (
                <li key={`${f.issueKey}:${f.title}`}>{`${f.issueKey}: ${f.title}. ${f.value}.`}</li>
              ))}
            </ul>
          </>
        )}
      </Section>

      <Section title="Forecast drift">
        {p.drift === null ? <p>Unavailable.</p> : <ForecastDriftContent d={p.drift} />}
      </Section>

      <Section
        title="Audit history"
        note="Recorded changes, oldest first. Notes and amounts are not part of this report."
      >
        {p.audit.entries.length === 0 ? (
          <p>No history could be shown.</p>
        ) : (
          <table className="tbl proof-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Event</th>
                <th>By</th>
                <th>Source</th>
              </tr>
            </thead>
            <tbody>
              {p.audit.entries.map((e) => (
                <tr key={`${e.at}:${e.title}`}>
                  <td>{formatDate(e.atDay)}</td>
                  <td>
                    {e.title}
                    {e.detail === null ? null : <div className="muted sm">{e.detail}</div>}
                  </td>
                  <td>
                    <Actor actor={e.actor} />
                  </td>
                  <td>{e.source}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {p.audit.truncated ? (
          <p className="muted sm">Only the most recent entries are shown.</p>
        ) : null}
      </Section>

      <footer className="proof-sec stack-sm">
        <h2>How to read this report</h2>
        <ul className="bare-list stack-sm">
          {p.notices.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      </footer>
    </article>
  );
}

/**
 * The printable Proof Pack of one commitment. The server builds the report from an allow-list; this
 * screen only lays it out. Printing uses the browser's own print dialog: nothing is sent anywhere.
 */
export function ProofPackView({ id, onBack }: { id: string; onBack: () => void }): ReactNode {
  const remote = useRemote<ProofPack>(() => callApi<ProofPack>('getProofPack', { id }), id);
  const pack = remote.data;
  const print = (): void => {
    try {
      window.print();
    } catch {
      // Printing can be blocked inside an embedded page; the hint beside the button says so.
    }
  };
  return (
    <div className="stack-lg">
      <div className="row-between no-print" style={{ flexWrap: 'wrap' }}>
        <Btn onClick={onBack}>Back to commitment</Btn>
        <div className="stack-sm" style={{ gap: 2, alignItems: 'flex-end' }}>
          <Btn kind="primary" disabled={pack === null} onClick={print}>
            Print
          </Btn>
          <span className="muted sm">{PRINT_HINT}</span>
          <span className="muted sm">
            If no dialog appears, your browser may be blocking printing inside an embedded page.
          </span>
        </div>
      </div>
      {pack !== null ? (
        <Report p={pack} />
      ) : remote.error !== null ? (
        <ErrorBanner error={remote.error} onRetry={remote.reload} />
      ) : (
        <Loading label="Building the Proof Pack" />
      )}
    </div>
  );
}
