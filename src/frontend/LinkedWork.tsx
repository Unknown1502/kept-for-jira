import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import type { IssueSummary, ProjectSummary } from '../application/ports';
import { callApi } from './api';
import { Btn, ErrorBanner, valueOf } from './ui';

interface LinkView {
  readonly issueId: string;
  readonly issueKey: string;
  readonly role: 'PRIMARY' | 'SUPPORTING';
}

interface Props {
  readonly commitmentId: string;
  readonly links: readonly LinkView[];
  readonly isEditor: boolean;
  /** The commitment is closed: links are shown but cannot change. */
  readonly locked: boolean;
  /** Reload the detail after a change (the row version moved). */
  readonly onChanged: () => void;
}

/** One line of what Jira says about the issue: assignee, due date, fix versions, parent. */
export function issueDetail(i: IssueSummary): string {
  const parts = [
    i.assigneeName === null ? 'Unassigned' : `Assignee ${i.assigneeName}`,
    i.dueDate === null ? null : `Due ${i.dueDate}`,
    i.fixVersions.length === 0
      ? null
      : `Fix version ${i.fixVersions
          .map((v) => (v.releaseDate === null ? v.name : `${v.name} (${v.releaseDate})`))
          .join(', ')}`,
    i.parentKey === null ? null : `Under ${i.parentKey}`,
  ];
  return parts.filter((p): p is string => p !== null).join(' · ');
}

/**
 * Linked Jira work: list, unlink, and search-then-link. Every action is a server call that checks
 * the editor group again; hiding the buttons for viewers is only a convenience. Search runs in Jira
 * as the signed-in user, so an editor is only ever offered issues they may see.
 */
export function LinkedWork({ commitmentId, links, isEditor, locked, onChanged }: Props): ReactNode {
  const [query, setQuery] = useState('');
  const [projectKey, setProjectKey] = useState('');
  const [projects, setProjects] = useState<readonly ProjectSummary[] | null>(null);
  const [projectError, setProjectError] = useState<string | null>(null);
  const [role, setRole] = useState<'PRIMARY' | 'SUPPORTING'>('PRIMARY');
  const [results, setResults] = useState<readonly IssueSummary[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const canEdit = isEditor && !locked;

  // The projects this user may browse in Jira; loaded once the editor can link work.
  useEffect(() => {
    if (!canEdit) return;
    let live = true;
    void callApi<readonly ProjectSummary[]>('listProjects', { query: '' }).then((r) => {
      if (!live) return;
      if (r.ok) setProjects(r.data);
      else setProjectError(r.error.message);
    });
    return () => {
      live = false;
    };
  }, [canEdit]);

  const canSearch = projectKey !== '' || query.trim().length >= 2;

  const search = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    const r = await callApi<readonly IssueSummary[]>('searchIssues', {
      query,
      ...(projectKey === '' ? {} : { projectKey }),
    });
    setBusy(false);
    if (r.ok) setResults(r.data);
    else setError(r.error);
  };

  const change = async (name: string, payload: Record<string, unknown>): Promise<void> => {
    setBusy(true);
    setError(null);
    const r = await callApi<unknown>(name, { id: commitmentId, ...payload });
    setBusy(false);
    if (r.ok) {
      setResults(null);
      setQuery('');
      onChanged();
    } else {
      setError(r.error);
    }
  };

  return (
    <div className="stack">
      <h3>Linked work</h3>
      {links.length === 0 ? (
        <p>
          No Jira work is linked yet, so delivery cannot be forecast.
          {canEdit ? ' Search below to link an epic or issue.' : ''}
        </p>
      ) : (
        <ul className="plain">
          {links.map((l) => (
            <li key={l.issueId} className="row">
              <span>{`${l.issueKey} (${l.role === 'PRIMARY' ? 'primary' : 'supporting'})`}</span>
              {canEdit ? (
                <Btn
                  disabled={busy}
                  onClick={() => void change('unlinkIssue', { issueId: l.issueId })}
                >
                  Unlink
                </Btn>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {canEdit ? (
        <div className="stack-sm">
          <div className="row">
            <select
              className="select"
              aria-label="Jira project"
              value={projectKey}
              onChange={(e) => {
                setProjectKey(valueOf(e));
                setResults(null);
              }}
            >
              <option value="">All projects I can browse</option>
              {(projects ?? []).map((p) => (
                <option key={p.key} value={p.key}>{`${p.name} (${p.key})`}</option>
              ))}
            </select>
            <input
              className="input grow"
              aria-label="Search Jira issues"
              placeholder="Issue key (for example ABC-123) or words from the title"
              value={query}
              onChange={(e) => {
                setQuery(valueOf(e));
              }}
            />
            <select
              className="select"
              aria-label="Link as"
              value={role}
              onChange={(e) => {
                setRole(valueOf(e) === 'SUPPORTING' ? 'SUPPORTING' : 'PRIMARY');
              }}
            >
              <option value="PRIMARY">Primary delivery work</option>
              <option value="SUPPORTING">Supporting work</option>
            </select>
            <Btn disabled={busy || !canSearch} onClick={() => void search()}>
              Search Jira
            </Btn>
          </div>
          {projectError === null ? null : (
            <p className="muted sm">{`Projects could not be listed: ${projectError}`}</p>
          )}
          {results === null ? null : results.length === 0 ? (
            <p>No matching issues you can access.</p>
          ) : (
            <ul className="plain">
              {results.map((i) => (
                <li key={i.issueId} className="row">
                  <span className="stack-sm" style={{ gap: 0 }}>
                    <span>{`${i.issueKey} · ${i.summary} (${i.issueType}, ${i.statusName})`}</span>
                    <span className="muted sm">{issueDetail(i)}</span>
                  </span>
                  <Btn
                    disabled={busy}
                    onClick={() => void change('linkIssue', { issueKey: i.issueKey, role })}
                  >
                    Link
                  </Btn>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
      {error === null ? null : <ErrorBanner error={error} />}
    </div>
  );
}
