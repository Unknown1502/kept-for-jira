import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import type {
  DependencyView as DependencyData,
  DependentPromise,
} from '../application/dependency-impact';
import { formatDate } from '../application/presentation/format';
import { riskDisplay } from '../application/presentation/status';
import { callApi } from './api';
import {
  coverageNotes,
  issueStateText,
  onlyShared,
  promiseCountText,
  summaryLine,
  versionStateText,
} from './dependency-view';
import { Banner, Btn, ErrorBanner, JiraLink, Loading, RiskPill, valueOf } from './ui';

interface Problem {
  code: string;
  message: string;
}

/**
 * Which customer promises depend on the same Jira issue or release. Read-only: opening this screen
 * changes nothing in Kept or Jira. No money appears here, for any role.
 */
export function DependencyView({
  onOpen,
  onRelease,
}: {
  onOpen: (id: string) => void;
  onRelease: (projectKey: string) => void;
}): ReactNode {
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [sharedOnly, setSharedOnly] = useState(false);
  const [data, setData] = useState<DependencyData | null>(null);
  const [error, setError] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    const r = await callApi<DependencyData>('getDependencyImpact', { query: { search } });
    setLoading(false);
    if (r.ok) setData(r.data);
    else setError(r.error);
  }, [search]);

  useEffect(() => {
    void load();
  }, [load]);

  const notes = data === null ? [] : coverageNotes(data);
  const byIssue = data === null ? [] : onlyShared(data.byIssue, sharedOnly);
  const byVersion = data === null ? [] : onlyShared(data.byVersion, sharedOnly);

  return (
    <div className="stack-lg">
      <header className="stack-sm" style={{ gap: 2 }}>
        <h1>Dependencies</h1>
        <p className="sub">
          Which customer promises rely on the same Jira issue or release. Read-only: nothing here
          changes Kept or Jira.
        </p>
      </header>

      <section className="card">
        <form
          className="card-b filters"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(draft.trim());
          }}
        >
          <div className="field">
            <label htmlFor="dep-search">Search by issue key or release name</label>
            <input
              id="dep-search"
              className="input"
              type="search"
              maxLength={100}
              value={draft}
              onChange={(e) => {
                setDraft(valueOf(e));
              }}
            />
          </div>
          <Btn kind="primary" type="submit">
            Search
          </Btn>
          <Btn
            pressed={sharedOnly}
            onClick={() => {
              setSharedOnly(!sharedOnly);
            }}
          >
            Shared by two or more promises
          </Btn>
        </form>
      </section>

      {loading ? <Loading label="Reading linked Jira work" /> : null}
      {error !== null ? <ErrorBanner error={error} onRetry={() => void load()} /> : null}

      {data !== null ? (
        <>
          <p className="muted sm" role="status">
            {summaryLine(data)}
            {data.search === '' ? '' : ` · matching “${data.search}”`}
          </p>
          {notes.length > 0 ? (
            <Banner appearance="warning" title="Partial view">
              <ul>
                {notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            </Banner>
          ) : null}

          <section className="card">
            <div className="card-h">
              <h2>By Jira issue</h2>
              <span className="muted sm">Most promises first</span>
            </div>
            {byIssue.length === 0 ? (
              <p className="card-b muted">
                {data.coverage.linkedIssues === 0
                  ? 'No promise is linked to Jira work yet.'
                  : 'No issues match.'}
              </p>
            ) : (
              <div className="tbl-wrap">
                <table className="tbl reflow">
                  <caption className="sr-only">
                    Jira issues and the promises that depend on them
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Issue</th>
                      <th scope="col">Jira status</th>
                      <th scope="col">Releases</th>
                      <th scope="col">Promises</th>
                    </tr>
                  </thead>
                  <tbody>
                    {byIssue.map((r) => (
                      <tr key={r.issueKey}>
                        <td data-label="Issue">
                          <JiraLink issueKey={r.issueKey} />
                          {r.shared ? <span className="pill info">Shared</span> : null}
                        </td>
                        <td data-label="Jira status">{issueStateText(r)}</td>
                        <td data-label="Releases">
                          {r.availability !== 'OK' ? (
                            <span className="muted">Unknown</span>
                          ) : r.fixVersions.length === 0 ? (
                            <span className="muted">No release set</span>
                          ) : (
                            r.fixVersions.join(', ')
                          )}
                        </td>
                        <td data-label="Promises">
                          <Promises list={r.commitments} onOpen={onOpen} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="card">
            <div className="card-h">
              <h2>By release</h2>
              <span className="muted sm">Fix versions Jira reports for linked issues</span>
            </div>
            {!data.versions.available ? (
              <p className="card-b muted">{data.versions.note}</p>
            ) : byVersion.length === 0 ? (
              <p className="card-b muted">No releases match.</p>
            ) : (
              <div className="tbl-wrap">
                <table className="tbl reflow">
                  <caption className="sr-only">
                    Releases and the promises that depend on them
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Release</th>
                      <th scope="col">Release date</th>
                      <th scope="col">Linked issues</th>
                      <th scope="col">Promises</th>
                      <th scope="col">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {byVersion.map((v) => (
                      <tr key={v.id}>
                        <td data-label="Release">
                          {v.name}
                          {v.shared ? <span className="pill info">Shared</span> : null}
                          <div className="muted sm">{versionStateText(v)}</div>
                        </td>
                        <td data-label="Release date">
                          {v.releaseDate === null ? (
                            <span className="muted">No date</span>
                          ) : (
                            formatDate(v.releaseDate)
                          )}
                        </td>
                        <td data-label="Linked issues">
                          {v.issueKeys.map((k, n) => (
                            <span key={k}>
                              {n > 0 ? ', ' : ''}
                              <JiraLink issueKey={k} />
                            </span>
                          ))}
                        </td>
                        <td data-label="Promises">
                          <Promises list={v.commitments} onOpen={onOpen} />
                        </td>
                        <td data-label="Actions">
                          {v.released || v.projectKey === '' ? null : (
                            <Btn
                              onClick={() => {
                                onRelease(v.projectKey);
                              }}
                            >
                              Preview a slip
                            </Btn>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {data.withoutVersion.length > 0 ? (
            <section className="card">
              <div className="card-h">
                <h2>Linked work with no release</h2>
                <span className="muted sm">Jira answered, and no fix version is set</span>
              </div>
              <ul className="card-b bare-list">
                {data.withoutVersion.map((r) => (
                  <li key={r.issueKey}>
                    <JiraLink issueKey={r.issueKey} />{' '}
                    {` · ${promiseCountText(r.commitments.length)}`}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {data.unlinked.length > 0 ? (
            <section className="card">
              <div className="card-h">
                <h2>Promises with no Jira work linked</h2>
                <span className="muted sm">In neither table above</span>
              </div>
              <div className="card-b">
                <Promises list={data.unlinked} onOpen={onOpen} />
              </div>
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function Promises({
  list,
  onOpen,
}: {
  list: readonly DependentPromise[];
  onOpen: (id: string) => void;
}): ReactNode {
  return (
    <ul className="bare-list">
      {list.map((p) => (
        <li key={p.id}>
          <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <Btn
              kind="link"
              onClick={() => {
                onOpen(p.id);
              }}
            >
              {`${p.reference} ${p.customerName}`}
            </Btn>
            {p.risk === null ? (
              <span className="muted sm">Not evaluated</span>
            ) : (
              <RiskPill display={riskDisplay(p.risk)} />
            )}
            <span className="muted sm">{`Due ${formatDate(p.dueDate)}`}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
