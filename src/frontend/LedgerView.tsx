import { Button, DynamicTable, EmptyState, Inline, Select, Stack, Text } from '@forge/react';
import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import type { LedgerPage, LedgerPreset } from '../application/ledger-service';
import { callApi } from './api';
import { ErrorBanner, LifecycleLozenge, Loading, PageHeader, StatusLozenge } from './parts';
import { formatMoney } from './view-model';

const PAGE_SIZE = 25;

const PRESETS: readonly { label: string; value: LedgerPreset }[] = [
  { label: 'All commitments', value: 'all' },
  { label: 'Active', value: 'active' },
  { label: 'At risk', value: 'at-risk' },
  { label: 'Breached', value: 'breached' },
  { label: 'Status unknown', value: 'unknown' },
  { label: 'Fulfilled', value: 'fulfilled' },
];

interface Props {
  readonly isEditor: boolean;
  readonly currency: string;
  readonly onOpen: (id: string) => void;
  readonly onCreate: () => void;
}

export function LedgerView({ isEditor, currency, onOpen, onCreate }: Props): ReactNode {
  const [preset, setPreset] = useState<LedgerPreset>('all');
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<LedgerPage | null>(null);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);

  const load = useCallback(async () => {
    setError(null);
    setPage(null);
    const r = await callApi<LedgerPage>('listCommitments', {
      preset,
      offset,
      limit: PAGE_SIZE,
      sortBy: 'dueDate',
      direction: 'asc',
    });
    if (r.ok) setPage(r.data);
    else setError(r.error);
  }, [preset, offset]);

  useEffect(() => {
    void load();
  }, [load]);

  const head = {
    cells: [
      { key: 'customer', content: 'Customer' },
      { key: 'title', content: 'Commitment' },
      { key: 'due', content: 'Due date' },
      { key: 'forecast', content: 'Forecast' },
      { key: 'status', content: 'Status' },
      { key: 'state', content: 'State' },
      ...(isEditor ? [{ key: 'arr', content: 'ARR' }] : []),
      { key: 'open', content: '' },
    ],
  };

  const rows = (page?.items ?? []).map((c) => ({
    key: c.id,
    cells: [
      { key: 'customer', content: <Text>{c.customerName}</Text> },
      { key: 'title', content: <Text>{c.title}</Text> },
      { key: 'due', content: <Text>{c.dueDate}</Text> },
      { key: 'forecast', content: <Text>{c.forecastDate ?? 'No forecast'}</Text> },
      { key: 'status', content: <StatusLozenge status={c.riskStatus} /> },
      { key: 'state', content: <LifecycleLozenge state={c.lifecycleState} /> },
      // `arr` exists only on the editor shape the server sends to editors.
      ...(isEditor
        ? [{ key: 'arr', content: <Text>{'arr' in c ? formatMoney(c.arr, currency) : ''}</Text> }]
        : []),
      {
        key: 'open',
        content: (
          <Button
            onClick={() => {
              onOpen(c.id);
            }}
          >
            Open
          </Button>
        ),
      },
    ],
  }));

  return (
    <Stack space="space.200">
      <PageHeader
        title="Customer commitments"
        actions={
          isEditor ? (
            <Button appearance="primary" onClick={onCreate}>
              New commitment
            </Button>
          ) : undefined
        }
      />
      <Inline space="space.200" alignBlock="center">
        <Text>Show</Text>
        <Select
          inputId="preset"
          options={[...PRESETS]}
          defaultValue={PRESETS[0]}
          onChange={(option: { value: LedgerPreset } | null) => {
            setOffset(0);
            setPreset(option?.value ?? 'all');
          }}
        />
      </Inline>

      {isEditor && page?.exposure !== undefined ? (
        <Text>
          ARR at risk or breached: {formatMoney(page.exposure.totalExposedMinor, currency)} across{' '}
          {page.exposure.exposedCount} commitment(s)
          {page.exposureTruncated === true
            ? ' (partial: more commitments than could be summed)'
            : ''}
        </Text>
      ) : null}

      {error !== null ? <ErrorBanner error={error} onRetry={() => void load()} /> : null}
      {error === null && page === null ? <Loading label="Loading commitments" /> : null}
      {page !== null && page.items.length === 0 ? (
        <EmptyState
          header={preset === 'all' ? 'No commitments yet' : 'Nothing matches this view'}
          description={
            preset === 'all'
              ? isEditor
                ? 'Record the first promise you made to a customer.'
                : 'Commitment Editors have not recorded any promises yet.'
              : 'Try another view.'
          }
          primaryAction={
            isEditor && preset === 'all' ? (
              <Button appearance="primary" onClick={onCreate}>
                New commitment
              </Button>
            ) : undefined
          }
        />
      ) : null}
      {page !== null && page.items.length > 0 ? (
        <Stack space="space.100">
          <DynamicTable head={head} rows={rows} />
          <Inline space="space.100" alignBlock="center">
            <Button
              isDisabled={offset === 0}
              onClick={() => {
                setOffset(Math.max(0, offset - PAGE_SIZE));
              }}
            >
              Previous
            </Button>
            <Text>
              {offset + 1}-{offset + page.items.length} of {page.total}
            </Text>
            <Button
              isDisabled={offset + PAGE_SIZE >= page.total}
              onClick={() => {
                setOffset(offset + PAGE_SIZE);
              }}
            >
              Next
            </Button>
          </Inline>
        </Stack>
      ) : null}
    </Stack>
  );
}
