import { Button, Heading, Inline, Select, Stack, Text, Textfield } from '@forge/react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import type { IssueSummary } from '../application/ports';
import { callApi } from './api';
import { ErrorBanner, eventText } from './parts';
import type { TextEvent } from './parts';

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
  readonly onChanged: () => Promise<void>;
}

const ROLE_OPTIONS = [
  { label: 'Primary delivery work', value: 'PRIMARY' },
  { label: 'Supporting work', value: 'SUPPORTING' },
];

/**
 * Linked Jira work: list, unlink, and search-then-link. Every action is a server call that checks
 * the editor group again; hiding the buttons for viewers is only a convenience. Search runs in Jira
 * as the signed-in user, so an editor is only ever offered issues they may see.
 */
export function LinkedWork({ commitmentId, links, isEditor, locked, onChanged }: Props): ReactNode {
  const [query, setQuery] = useState('');
  const [role, setRole] = useState<'PRIMARY' | 'SUPPORTING'>('PRIMARY');
  const [results, setResults] = useState<readonly IssueSummary[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const canEdit = isEditor && !locked;

  const search = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    const r = await callApi<readonly IssueSummary[]>('searchIssues', { query });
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
      await onChanged();
    } else {
      setError(r.error);
    }
  };

  return (
    <Stack space="space.100">
      <Heading size="medium">Linked work</Heading>
      {links.length === 0 ? (
        <Text>
          No Jira work is linked yet, so delivery cannot be forecast.
          {canEdit ? ' Search below to link an epic or issue.' : ''}
        </Text>
      ) : (
        <Stack space="space.050">
          {links.map((l) => (
            <Inline key={l.issueId} space="space.100" alignBlock="center">
              <Text>
                {l.issueKey} ({l.role === 'PRIMARY' ? 'primary' : 'supporting'})
              </Text>
              {canEdit ? (
                <Button
                  isDisabled={busy}
                  onClick={() => void change('unlinkIssue', { issueId: l.issueId })}
                >
                  Unlink
                </Button>
              ) : null}
            </Inline>
          ))}
        </Stack>
      )}

      {canEdit ? (
        <Stack space="space.100">
          <Inline space="space.100" alignBlock="end">
            <Textfield
              name="issueSearch"
              placeholder="Issue key (PLAT-12) or words from the title"
              value={query}
              onChange={(e: TextEvent) => {
                setQuery(eventText(e));
              }}
            />
            <Select
              inputId="link-role"
              options={ROLE_OPTIONS}
              defaultValue={ROLE_OPTIONS[0]}
              onChange={(o: { value: string } | null) => {
                setRole(o?.value === 'SUPPORTING' ? 'SUPPORTING' : 'PRIMARY');
              }}
            />
            <Button isDisabled={busy || query.trim().length < 2} onClick={() => void search()}>
              Search Jira
            </Button>
          </Inline>
          {results === null ? null : results.length === 0 ? (
            <Text>No matching issues you can access.</Text>
          ) : (
            <Stack space="space.050">
              {results.map((i) => (
                <Inline key={i.issueId} space="space.100" alignBlock="center">
                  <Text>
                    {i.issueKey} · {i.summary} ({i.issueType}, {i.statusName})
                  </Text>
                  <Button
                    isDisabled={busy}
                    onClick={() => void change('linkIssue', { issueKey: i.issueKey, role })}
                  >
                    Link
                  </Button>
                </Inline>
              ))}
            </Stack>
          )}
        </Stack>
      ) : null}
      {error === null ? null : <ErrorBanner error={error} />}
    </Stack>
  );
}
