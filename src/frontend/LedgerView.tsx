import {
  Box,
  Button,
  EmptyState,
  Heading,
  Inline,
  Label,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Text,
  Textfield,
  xcss,
} from '@forge/react';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import type { LedgerView as LedgerModel } from '../application/presentation/ledger-view';
import { callApi } from './api';
import { LedgerRows } from './LedgerRows';
import { fullWidth } from './layout';
import { ErrorBanner, eventText, Loading } from './parts';
import type { TextEvent } from './parts';
import { useDebounced } from './use-debounced';
import { useRemote } from './use-remote';
import {
  DEFAULT_QUERY,
  DUE_OPTIONS,
  isFiltered,
  ledgerEmpty,
  pageRange,
  patchQuery,
  retainedNotice,
  sentenceSegments,
  sortOptions,
  statsLine,
} from './view-model';

interface Props {
  readonly isEditor: boolean;
  readonly onOpen: (id: string) => void;
  readonly onCreate: () => void;
  readonly onImport: () => void;
}

const field = xcss({ width: '100%', minWidth: '0px' });
const fieldWide = xcss({ width: '100%', maxWidth: '240px', minWidth: '0px' });

const SEARCH_DELAY_MS = 300;

export function LedgerView({ isEditor, onOpen, onCreate, onImport }: Props): ReactNode {
  const [query, setQuery] = useState(DEFAULT_QUERY);
  const [searchText, setSearchText] = useState('');
  // Remounts the search box when the filters are cleared (UI Kit text fields are uncontrolled).
  const [resetCount, setResetCount] = useState(0);
  const settled = useDebounced(searchText, SEARCH_DELAY_MS).trim();

  useEffect(() => {
    setQuery((q) => (q.search === settled ? q : patchQuery(q, { search: settled })));
  }, [settled]);

  const remote = useRemote<LedgerModel>(
    () => callApi<LedgerModel>('getLedgerView', { query }),
    JSON.stringify(query),
  );
  const view = remote.data;

  const clearFilters = (): void => {
    setSearchText('');
    setResetCount((n) => n + 1);
    setQuery(DEFAULT_QUERY);
  };

  if (view === null) {
    return (
      <Stack space="space.200">
        <Heading size="large">Commitments</Heading>
        {remote.error !== null ? (
          <ErrorBanner error={remote.error} onRetry={remote.reload} />
        ) : (
          <Loading label="Loading commitments" />
        )}
      </Stack>
    );
  }

  const canEdit = view.canEdit || isEditor;
  const empty = ledgerEmpty({ total: view.total, matching: view.matching, canEdit: view.canEdit });
  const filtered = isFiltered(query);
  const sorts = sortOptions(view.arrVisible);
  const customerOptions = [
    { label: 'All customers', value: '' },
    ...view.customers.map((c) => ({ label: c, value: c })),
  ];
  const range = pageRange({
    page: view.page,
    pageSize: view.pageSize,
    matching: view.matching,
    shown: view.rows.length,
  });

  return (
    <Stack space="space.200">
      <Inline space="space.200" alignBlock="start" spread="space-between" shouldWrap>
        <Stack space="space.050">
          <Heading size="large">Commitments</Heading>
          <Text color="color.text.subtle">
            Every customer promise, connected to the work that delivers it.
          </Text>
        </Stack>
        <Inline space="space.100" alignBlock="center" shouldWrap>
          {canEdit ? (
            <Button appearance="primary" onClick={onCreate}>
              New commitment
            </Button>
          ) : null}
          {canEdit ? <Button onClick={onImport}>Import CSV</Button> : null}
          <Button isDisabled={remote.loading} onClick={remote.reload}>
            Refresh
          </Button>
          {remote.loading ? <Spinner size="small" label="Refreshing" /> : null}
        </Inline>
      </Inline>

      {remote.error !== null ? (
        <SectionMessage appearance="warning" title="Could not refresh">
          <Stack space="space.100">
            <Text>{retainedNotice(remote.loadedAt ?? 'earlier')}</Text>
            <Box>
              <Button onClick={remote.reload}>Try again</Button>
            </Box>
          </Stack>
        </SectionMessage>
      ) : null}

      <Stack space="space.050">
        <Inline space="space.0" shouldWrap alignBlock="center">
          {sentenceSegments(view.sentence).map((p) =>
            p.bucket === undefined ? (
              <Text key={p.key}>{p.text}</Text>
            ) : (
              <Button
                key={p.key}
                appearance="subtle"
                spacing="none"
                onClick={() => {
                  setQuery((q) => patchQuery(q, { bucket: p.bucket ?? 'ALL' }));
                }}
              >
                {p.text}
              </Button>
            ),
          )}
        </Inline>
        <Text size="small" color="color.text.subtle">
          {statsLine(view.stats)}
        </Text>
      </Stack>

      {empty?.kind === 'none' ? null : (
        <>
          <Inline space="space.100" shouldWrap>
            {view.chips.map((chip) => (
              <Button
                key={chip.bucket}
                isSelected={chip.selected}
                onClick={() => {
                  setQuery((q) => patchQuery(q, { bucket: chip.bucket }));
                }}
              >
                {`${chip.label} ${String(chip.count)}`}
              </Button>
            ))}
          </Inline>

          <Inline space="space.150" alignBlock="end" shouldWrap>
            <Box xcss={fieldWide}>
              <Label labelFor="ledger-search">Search commitments or customers</Label>
              <Textfield
                key={resetCount}
                id="ledger-search"
                defaultValue={searchText}
                placeholder="Reference, title or customer"
                onChange={(e: TextEvent) => {
                  setSearchText(eventText(e));
                }}
              />
            </Box>
            <Box xcss={fieldWide}>
              <Label labelFor="ledger-customer">Customer</Label>
              <Select
                inputId="ledger-customer"
                options={customerOptions}
                value={
                  customerOptions.find((o) => o.value === (query.customer ?? '')) ??
                  customerOptions[0]
                }
                onChange={(o: { value: string } | null) => {
                  setQuery((q) =>
                    patchQuery(q, { customer: o === null || o.value === '' ? null : o.value }),
                  );
                }}
              />
            </Box>
            <Box xcss={fieldWide}>
              <Label labelFor="ledger-due">Contract date</Label>
              <Select
                inputId="ledger-due"
                options={[...DUE_OPTIONS]}
                value={DUE_OPTIONS.find((o) => o.value === query.due) ?? DUE_OPTIONS[0]}
                onChange={(o: { value: string } | null) => {
                  const next = DUE_OPTIONS.find((d) => d.value === o?.value);
                  if (next !== undefined) setQuery((q) => patchQuery(q, { due: next.value }));
                }}
              />
            </Box>
            <Box xcss={fieldWide}>
              <Label labelFor="ledger-sort">Sort by</Label>
              <Select
                inputId="ledger-sort"
                options={[...sorts]}
                value={sorts.find((o) => o.value === query.sort) ?? sorts[0]}
                onChange={(o: { value: string } | null) => {
                  const next = sorts.find((s) => s.value === o?.value);
                  if (next !== undefined) setQuery((q) => patchQuery(q, { sort: next.value }));
                }}
              />
            </Box>
            <Button
              onClick={() => {
                setQuery((q) =>
                  patchQuery(q, { direction: q.direction === 'asc' ? 'desc' : 'asc' }),
                );
              }}
            >
              {query.direction === 'asc' ? 'Order: ascending' : 'Order: descending'}
            </Button>
            {filtered ? (
              <Button appearance="subtle" onClick={clearFilters}>
                Clear filters
              </Button>
            ) : null}
          </Inline>
        </>
      )}

      <Box role="status" xcss={field}>
        <Text size="small" color="color.text.subtle">
          {range}
        </Text>
      </Box>

      {empty !== null ? (
        <EmptyState
          header={empty.header}
          description={empty.description}
          primaryAction={
            empty.kind === 'no-match' ? (
              <Button onClick={clearFilters}>Clear filters</Button>
            ) : canEdit ? (
              <Button appearance="primary" onClick={onCreate}>
                New commitment
              </Button>
            ) : undefined
          }
        />
      ) : (
        <Box xcss={fullWidth}>
          <LedgerRows view={view} onOpen={onOpen} />
        </Box>
      )}

      {view.truncated ? (
        <Text size="small" color="color.text.subtle">
          Only the first records are shown. Narrow the filters to see the rest.
        </Text>
      ) : null}

      {view.pageCount > 1 ? (
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Button
            isDisabled={view.page <= 1 || remote.loading}
            onClick={() => {
              setQuery((q) => patchQuery(q, { page: Math.max(1, view.page - 1) }));
            }}
          >
            Previous page
          </Button>
          <Text>{`Page ${String(view.page)} of ${String(view.pageCount)}`}</Text>
          <Button
            isDisabled={view.page >= view.pageCount || remote.loading}
            onClick={() => {
              setQuery((q) => patchQuery(q, { page: Math.min(view.pageCount, view.page + 1) }));
            }}
          >
            Next page
          </Button>
        </Inline>
      ) : null}
    </Stack>
  );
}
