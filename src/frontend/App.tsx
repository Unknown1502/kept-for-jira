import { Box, Button, Inline, SectionMessage, Stack, Text } from '@forge/react';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import type { EditorCommitmentView } from '../application/views';
import { callApi } from './api';
import { CommitmentForm } from './CommitmentForm';
import { DetailView } from './DetailView';
import { ImportView } from './ImportView';
import { LedgerView } from './LedgerView';
import { ErrorBanner, Loading } from './parts';
import { RiskView } from './RiskView';
import { SettingsView } from './SettingsView';
import { useRoute } from './use-route';

interface Me {
  readonly isEditor: boolean;
  readonly isAdmin: boolean;
  readonly currency: string;
  readonly timeZone: string;
  /** Set while the labelled demo clock is on (synthetic records only). */
  readonly demoClock: { readonly label: string; readonly date: string } | null;
}

/** Screens that sit over the routed page: they are not addressable by URL. */
type Overlay =
  | null
  | { readonly name: 'create' }
  | { readonly name: 'edit'; readonly commitment: EditorCommitmentView }
  | { readonly name: 'import' }
  | { readonly name: 'settings' };

/**
 * Navigation and rendering only. Who may do what is decided by the server on every call; `me` is
 * used solely to decide which buttons to *show*, never to authorise anything.
 */
export function App(): ReactNode {
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [overlay, setOverlay] = useState<Overlay>(null);
  const { route, navigate } = useRoute();

  const load = async (): Promise<void> => {
    setError(null);
    const r = await callApi<Me>('whoAmI');
    if (r.ok) setMe(r.data);
    else setError(r.error);
  };

  useEffect(() => {
    void load();
  }, []);

  if (error !== null) return <ErrorBanner error={error} onRetry={() => void load()} />;
  if (me === null) return <Loading label="Loading Kept" />;

  const go = (next: Parameters<typeof navigate>[0]): void => {
    setOverlay(null);
    navigate(next);
  };
  const openDetail = (id: string): void => {
    go({ name: 'detail', id });
  };

  return (
    <Stack space="space.200">
      {me.demoClock !== null ? (
        <SectionMessage appearance="discovery" title={me.demoClock.label}>
          <Text>
            Synthetic demo records are evaluated as of {me.demoClock.date}. Real records use
            today&apos;s date.
          </Text>
        </SectionMessage>
      ) : null}

      {overlay === null ? (
        <Inline space="space.100" shouldWrap alignBlock="center">
          <Button
            isSelected={route.name === 'ledger' || route.name === 'detail'}
            onClick={() => {
              go({ name: 'ledger' });
            }}
          >
            Commitments
          </Button>
          <Button
            isSelected={route.name === 'risk'}
            onClick={() => {
              go({ name: 'risk' });
            }}
          >
            Risk
          </Button>
          {me.isAdmin ? (
            <Button
              onClick={() => {
                setOverlay({ name: 'settings' });
              }}
            >
              Settings
            </Button>
          ) : null}
        </Inline>
      ) : null}

      <Box>
        {overlay === null && route.name === 'ledger' ? (
          <LedgerView
            isEditor={me.isEditor}
            onOpen={openDetail}
            onCreate={() => {
              setOverlay({ name: 'create' });
            }}
            onImport={() => {
              setOverlay({ name: 'import' });
            }}
          />
        ) : null}
        {overlay === null && route.name === 'risk' ? <RiskView onOpen={openDetail} /> : null}
        {overlay === null && route.name === 'detail' ? (
          <DetailView
            key={route.id}
            id={route.id}
            isEditor={me.isEditor}
            onBack={() => {
              go({ name: 'ledger' });
            }}
            onEdit={(commitment) => {
              setOverlay({ name: 'edit', commitment });
            }}
          />
        ) : null}
        {overlay?.name === 'create' ? (
          <CommitmentForm
            existing={null}
            currency={me.currency}
            onDone={openDetail}
            onCancel={() => {
              setOverlay(null);
            }}
          />
        ) : null}
        {overlay?.name === 'edit' ? (
          <CommitmentForm
            existing={overlay.commitment}
            currency={me.currency}
            onDone={openDetail}
            onCancel={() => {
              setOverlay(null);
            }}
          />
        ) : null}
        {overlay?.name === 'import' ? (
          <ImportView
            onClose={() => {
              setOverlay(null);
            }}
          />
        ) : null}
        {overlay?.name === 'settings' ? (
          <SettingsView
            onBack={() => {
              setOverlay(null);
            }}
            onDemoChanged={() => void load()}
          />
        ) : null}
      </Box>
    </Stack>
  );
}
