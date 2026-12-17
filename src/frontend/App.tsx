import { useState } from 'react';
import type { ReactNode } from 'react';

import type { EditorCommitmentView } from '../application/views';
import { AutomationView } from './AutomationView';
import { CommitmentForm } from './CommitmentForm';
import { DetailView } from './DetailView';
import { AutomationIcon, ImportIcon, LedgerIcon, RiskIcon, SettingsIcon } from './icons';
import { ImportView } from './ImportView';
import { LedgerView } from './LedgerView';
import { RiskView } from './RiskView';
import { SettingsView } from './SettingsView';
import { useRoute } from './use-route';
import type { Route } from './routes';
import type { Me } from './startup';

/** Screens that sit over the routed page: they are not addressable by URL. */
type Overlay =
  | null
  | { readonly name: 'create' }
  | { readonly name: 'edit'; readonly commitment: EditorCommitmentView }
  | { readonly name: 'import' }
  | { readonly name: 'settings' }
  | { readonly name: 'automation' };

/**
 * Navigation and rendering only. Who may do what is decided by the server on every call; `me` is
 * used solely to decide which buttons to *show*, never to authorise anything.
 */
export function App({ me }: { me: Me }): ReactNode {
  const [overlay, setOverlay] = useState<Overlay>(null);
  const { route, navigate } = useRoute();

  const go = (next: Route): void => {
    setOverlay(null);
    navigate(next);
  };
  const openDetail = (id: string): void => {
    go({ name: 'detail', id });
  };
  const inLedger = overlay === null && (route.name === 'ledger' || route.name === 'detail');
  const items: {
    key: string;
    label: string;
    icon: ReactNode;
    current: boolean;
    onClick: () => void;
  }[] = [
    {
      key: 'ledger',
      label: 'Commitments',
      icon: <LedgerIcon />,
      current: inLedger,
      onClick: () => {
        go({ name: 'ledger' });
      },
    },
    {
      key: 'risk',
      label: 'Risk',
      icon: <RiskIcon />,
      current: overlay === null && route.name === 'risk',
      onClick: () => {
        go({ name: 'risk' });
      },
    },
    ...(me.isEditor
      ? [
          {
            key: 'import',
            label: 'Import',
            icon: <ImportIcon />,
            current: overlay?.name === 'import',
            onClick: () => {
              setOverlay({ name: 'import' });
            },
          },
        ]
      : []),
    ...(me.isAdmin
      ? [
          {
            key: 'automation',
            label: 'Automation',
            icon: <AutomationIcon />,
            current: overlay?.name === 'automation',
            onClick: () => {
              setOverlay({ name: 'automation' });
            },
          },
          {
            key: 'settings',
            label: 'Settings',
            icon: <SettingsIcon />,
            current: overlay?.name === 'settings',
            onClick: () => {
              setOverlay({ name: 'settings' });
            },
          },
        ]
      : []),
  ];

  return (
    <div className="shell">
      <nav className="rail" aria-label="Kept">
        <div className="logo" aria-hidden="true">
          K
        </div>
        {items.map((i) => (
          <button
            key={i.key}
            type="button"
            className="rail-item"
            aria-current={i.current ? 'page' : undefined}
            onClick={i.onClick}
          >
            {i.icon}
            {i.label}
          </button>
        ))}
      </nav>
      <div className="page">
        <div className="page-inner stack-lg">
          <nav className="tabs" aria-label="Kept">
            {items.map((i) => (
              <button
                key={i.key}
                type="button"
                className="tab"
                aria-current={i.current ? 'page' : undefined}
                onClick={i.onClick}
              >
                {i.label}
              </button>
            ))}
          </nav>

          <main>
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
                onSetup={(target) => {
                  setOverlay(target === 'settings' ? { name: 'settings' } : { name: 'automation' });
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
                onOpen={openDetail}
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
            {overlay?.name === 'automation' ? <AutomationView /> : null}
            {overlay?.name === 'settings' ? (
              <SettingsView
                onBack={() => {
                  setOverlay(null);
                }}
              />
            ) : null}
          </main>
        </div>
      </div>
    </div>
  );
}
