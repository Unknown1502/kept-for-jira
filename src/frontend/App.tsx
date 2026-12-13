import { Button, ButtonGroup, Inline, SectionMessage, Stack, Text } from '@forge/react';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import type { EditorCommitmentView } from '../application/views';
import { callApi } from './api';
import { CommitmentForm } from './CommitmentForm';
import { DetailView } from './DetailView';
import { LedgerView } from './LedgerView';
import { ErrorBanner, Loading } from './parts';
import { SettingsView } from './SettingsView';

interface Me {
  readonly isEditor: boolean;
  readonly isAdmin: boolean;
  readonly currency: string;
  readonly timeZone: string;
  /** Set while the labelled demo clock is on (synthetic records only). */
  readonly demoClock: { readonly label: string; readonly date: string } | null;
}

type Screen =
  | { readonly name: 'ledger' }
  | { readonly name: 'detail'; readonly id: string }
  | { readonly name: 'create' }
  | { readonly name: 'edit'; readonly commitment: EditorCommitmentView }
  | { readonly name: 'settings' };

/**
 * Navigation and rendering only. Who may do what is decided by the server on every call; `me` is
 * used solely to decide which buttons to *show*, never to authorise anything.
 */
export function App(): ReactNode {
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [screen, setScreen] = useState<Screen>({ name: 'ledger' });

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

  const toLedger = (): void => {
    setScreen({ name: 'ledger' });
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
      {me.isAdmin && screen.name === 'ledger' ? (
        <Inline spread="space-between">
          <ButtonGroup>
            <Button
              onClick={() => {
                setScreen({ name: 'settings' });
              }}
            >
              Settings
            </Button>
          </ButtonGroup>
        </Inline>
      ) : null}
      {screen.name === 'ledger' ? (
        <LedgerView
          isEditor={me.isEditor}
          currency={me.currency}
          onOpen={(id) => {
            setScreen({ name: 'detail', id });
          }}
          onCreate={() => {
            setScreen({ name: 'create' });
          }}
        />
      ) : null}
      {screen.name === 'detail' ? (
        <DetailView
          id={screen.id}
          isEditor={me.isEditor}
          currency={me.currency}
          onBack={toLedger}
          onEdit={(commitment) => {
            setScreen({ name: 'edit', commitment });
          }}
        />
      ) : null}
      {screen.name === 'create' ? (
        <CommitmentForm
          existing={null}
          currency={me.currency}
          onDone={(id) => {
            setScreen({ name: 'detail', id });
          }}
          onCancel={toLedger}
        />
      ) : null}
      {screen.name === 'edit' ? (
        <CommitmentForm
          existing={screen.commitment}
          currency={me.currency}
          onDone={(id) => {
            setScreen({ name: 'detail', id });
          }}
          onCancel={() => {
            setScreen({ name: 'detail', id: screen.commitment.id });
          }}
        />
      ) : null}
      {screen.name === 'settings' ? (
        <SettingsView onBack={toLedger} onDemoChanged={() => void load()} />
      ) : null}
    </Stack>
  );
}
