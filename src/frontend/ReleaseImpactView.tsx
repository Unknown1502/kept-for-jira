import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import type { ProjectSummary } from '../application/ports';
import { formatDate } from '../application/presentation/format';
import { riskDisplay } from '../application/presentation/status';
import type {
  ReleaseImpactReady,
  ReleaseImpactResult,
  ReleaseVersionList,
} from '../application/release-impact';
import { callApi } from './api';
import {
  deltaChangeText,
  previewProblems,
  RELEASE_IMPACT_DENIED_HINT,
  rowFlags,
  statTiles,
} from './release-impact-view';
import { Banner, Btn, ErrorBanner, Field, JiraLink, Loading, RiskPill, valueOf } from './ui';

interface Problem {
  code: string;
  message: string;
}
const day = (d: string | null): string =>
  d === null ? 'No forecast' : formatDate(d as Parameters<typeof formatDate>[0]);

/**
 * "What happens to our customer promises if this release slips?" The preview is read-only: the
 * server never saves it, never changes Jira and never notifies. This screen only asks for a
 * project, a release and a date, and words the answer.
 */
export function ReleaseImpactView({
  onOpen,
  initialProjectKey,
}: {
  onOpen: (id: string) => void;
  /** A project to start on, from a link elsewhere in Kept. The person can still change it. */
  initialProjectKey?: string;
}): ReactNode {
  const [projects, setProjects] = useState<readonly ProjectSummary[] | null>(null);
  const [projectsError, setProjectsError] = useState<Problem | null>(null);
  const [projectKey, setProjectKey] = useState(initialProjectKey ?? '');
  const [versions, setVersions] = useState<ReleaseVersionList | null>(null);
  const [versionsError, setVersionsError] = useState<Problem | null>(null);
  const [versionId, setVersionId] = useState('');
  const [date, setDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ReleaseImpactResult | null>(null);
  const [error, setError] = useState<Problem | null>(null);
  const [showHint, setShowHint] = useState(false);

  useEffect(() => {
    let live = true;
    void callApi<readonly ProjectSummary[]>('listProjects', { query: '' }).then((r) => {
      if (!live) return;
      if (r.ok) setProjects(r.data);
      else setProjectsError(r.error);
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    setVersions(null);
    setVersionsError(null);
    setVersionId('');
    setResult(null);
    if (projectKey === '') return;
    let live = true;
    void callApi<ReleaseVersionList>('listReleaseVersions', { projectKey }).then((r) => {
      if (!live) return;
      if (r.ok) setVersions(r.data);
      else setVersionsError(r.error);
    });
    return () => {
      live = false;
    };
  }, [projectKey]);

  const options = versions?.versions ?? [];
  const problem = previewProblems(projectKey, versionId, date, options);
  const chosen = options.find((v) => v.id === versionId);

  const run = async (): Promise<void> => {
    setShowHint(true);
    if (!problem.ready) return;
    setBusy(true);
    setError(null);
    setResult(null);
    const r = await callApi<ReleaseImpactResult>('previewReleaseSlip', {
      projectKey,
      versionId,
      proposedDate: date,
    });
    setBusy(false);
    if (r.ok) setResult(r.data);
    else setError(r.error);
  };

  const forget = (): void => {
    setResult(null);
    setError(null);
  };

  return (
    <div className="stack-lg">
      <header className="stack-sm" style={{ gap: 2 }}>
        <h1>Release impact</h1>
        <p className="sub">
          What happens to customer promises if a release date moves? Kept re-runs its forecast on
          the real Jira work, with only that release changed.
        </p>
      </header>

      <section className="card">
        <div className="card-b stack">
          {projectsError !== null ? (
            <ErrorBanner error={projectsError} deniedHint={RELEASE_IMPACT_DENIED_HINT} />
          ) : null}
          <div className="filters">
            <Field
              id="rel-project"
              label="Jira project"
              error={showHint && problem.field === 'project' ? problem.hint : null}
            >
              <select
                id="rel-project"
                className="select"
                value={projectKey}
                disabled={projects === null}
                onChange={(e) => {
                  setProjectKey(valueOf(e));
                  setShowHint(false);
                }}
              >
                <option value="">
                  {projects === null ? 'Loading projects…' : 'Choose a project'}
                </option>
                {(projects ?? []).map((p) => (
                  <option key={p.key} value={p.key}>{`${p.name} (${p.key})`}</option>
                ))}
              </select>
            </Field>
            <Field
              id="rel-version"
              label="Release (fix version)"
              error={showHint && problem.field === 'version' ? problem.hint : null}
              {...(versions !== null && versions.hiddenCount > 0
                ? {
                    help: `${String(versions.hiddenCount)} released or archived ${versions.hiddenCount === 1 ? 'version is' : 'versions are'} not listed: a released date cannot slip.`,
                  }
                : {})}
            >
              <select
                id="rel-version"
                className="select"
                value={versionId}
                disabled={versions === null || options.length === 0}
                onChange={(e) => {
                  setVersionId(valueOf(e));
                  forget();
                }}
              >
                <option value="">
                  {projectKey === ''
                    ? 'Choose a project first'
                    : versions === null && versionsError === null
                      ? 'Loading releases…'
                      : options.length === 0
                        ? 'No unreleased versions'
                        : 'Choose a release'}
                </option>
                {options.map((v) => (
                  <option key={v.id} value={v.id}>
                    {`${v.name} · ${v.releaseDate === null ? 'no release date' : formatDate(v.releaseDate)}`}
                  </option>
                ))}
              </select>
            </Field>
            <Field
              id="rel-date"
              label={
                chosen?.releaseDate === undefined || chosen.releaseDate === null
                  ? 'Proposed release date'
                  : `Proposed release date (now ${formatDate(chosen.releaseDate)})`
              }
              error={showHint && problem.field === 'date' ? problem.hint : null}
            >
              <input
                id="rel-date"
                type="date"
                className="input"
                value={date}
                onChange={(e) => {
                  setDate(valueOf(e));
                  forget();
                }}
              />
            </Field>
            <Btn kind="primary" disabled={busy} onClick={() => void run()}>
              Preview impact
            </Btn>
          </div>
          {versionsError !== null ? (
            <ErrorBanner error={versionsError} deniedHint={RELEASE_IMPACT_DENIED_HINT} />
          ) : null}
          <p className="muted sm">
            Preview only. Nothing is saved, no Jira release or issue is changed, and nobody is
            notified.
          </p>
        </div>
      </section>

      {busy ? <Loading label="Re-running the forecast for each affected commitment" /> : null}
      {error !== null ? (
        <ErrorBanner
          error={error}
          onRetry={() => void run()}
          deniedHint={RELEASE_IMPACT_DENIED_HINT}
        />
      ) : null}
      {result?.state === 'UNAVAILABLE' ? (
        <Banner appearance="warning" title="This preview cannot be completed">
          <p>{result.message}</p>
          <p className="muted sm">{result.notice}</p>
        </Banner>
      ) : null}
      {result?.state === 'READY' ? <Ready r={result} onOpen={onOpen} /> : null}
    </div>
  );
}

function Ready({ r, onOpen }: { r: ReleaseImpactReady; onOpen: (id: string) => void }): ReactNode {
  return (
    <div className="stack-lg" data-testid="release-impact-result">
      <Banner appearance="info" title={r.notice}>
        {`Release ${r.version.name}: ${formatDate(r.version.currentReleaseDate)} → ${formatDate(r.version.proposedReleaseDate)} (${String(Math.abs(r.version.shiftDays))} ${Math.abs(r.version.shiftDays) === 1 ? 'day' : 'days'} ${r.version.direction === 'LATER' ? 'later' : 'earlier'}).`}
      </Banner>

      <section className="card">
        <div className="card-b stack">
          <h2 className="sentence" role="status">
            {r.summary.sentence}
          </h2>
          <dl className="tiles">
            {statTiles(r.summary).map((t) => (
              <div key={t.label} className="tile">
                <dd>{String(t.value)}</dd>
                <dt>{t.label}</dt>
              </div>
            ))}
          </dl>
        </div>
      </section>

      {!r.coverage.complete ? (
        <Banner appearance="warning" title="Partial result">
          <ul>
            {r.coverage.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </Banner>
      ) : null}

      {r.commitments.length > 0 ? (
        <section className="card">
          <div className="card-h">
            <h2>Affected commitments</h2>
            <span className="muted sm">Worst proposed outcome first</span>
          </div>
          <div className="tbl-wrap">
            <table className="tbl reflow">
              <caption className="sr-only">
                Before and after comparison for each commitment affected by release {r.version.name}
              </caption>
              <thead>
                <tr>
                  <th scope="col">Commitment</th>
                  <th scope="col">Contract date</th>
                  <th scope="col">Forecast now → proposed</th>
                  <th scope="col">Risk now → proposed</th>
                  <th scope="col">Promise Delta</th>
                  <th scope="col">What changes</th>
                  <th scope="col">Jira work</th>
                </tr>
              </thead>
              <tbody>
                {r.commitments.map((c) => (
                  <tr key={c.id}>
                    <td data-label="Commitment">
                      <Btn
                        kind="link"
                        onClick={() => {
                          onOpen(c.id);
                        }}
                      >
                        {`${c.reference} ${c.customerName}`}
                      </Btn>
                      <div className="muted sm">{c.title}</div>
                    </td>
                    <td data-label="Contract date">{formatDate(c.contractDate)}</td>
                    <td data-label="Forecast now → proposed">
                      {`${day(c.before.forecastDate)} → ${day(c.after.forecastDate)}`}
                    </td>
                    <td data-label="Risk now → proposed">
                      <span className="row" style={{ gap: 6 }}>
                        <RiskPill display={riskDisplay(c.before.status)} />
                        <span aria-label="changes to">→</span>
                        <RiskPill display={riskDisplay(c.after.status)} />
                      </span>
                    </td>
                    <td data-label="Promise Delta">{deltaChangeText(c)}</td>
                    <td data-label="What changes">
                      {rowFlags(c).length === 0 ? (
                        <span className="muted">No change in risk</span>
                      ) : (
                        <ul className="rel-flags">
                          {rowFlags(c).map((f) => (
                            <li key={f}>{f}</li>
                          ))}
                        </ul>
                      )}
                    </td>
                    <td data-label="Jira work">
                      {c.linkedIssues.map((i, n) => (
                        <span key={i.issueKey}>
                          {n > 0 ? ', ' : ''}
                          <JiraLink issueKey={i.issueKey} />
                        </span>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}
