import { useState } from 'react';
import type { ReactNode } from 'react';

import type { EditorCommitmentView } from '../application/views';
import { AutomationView } from './AutomationView';
import { CommitmentForm } from './CommitmentForm';
import { DetailView } from './DetailView';
import { DiscoveryView } from './DiscoveryView';
import {
  AutomationIcon,
  DiscoveryIcon,
  ImportIcon,
  LedgerIcon,
  DependencyIcon,
  ProtectionIcon,
  ReleaseIcon,
  RiskIcon,
  SettingsIcon,
} from './icons';
import { ImportView } from './ImportView';
import { ProofPackView } from './ProofPackView';
import { DependencyView } from './DependencyView';
import { ProtectionView } from './ProtectionView';
import { ReleaseImpactView } from './ReleaseImpactView';
import { LedgerView } from './LedgerView';
import { RiskView } from './RiskView';
import { SettingsView } from './SettingsView';
import { ShortcutHost, useOpenShortcutHelp, useShortcut } from './ShortcutHost';
import { useRoute } from './use-route';
import type { Route } from './routes';
import type { Me } from './startup';

/** Screens that sit over the routed page: they are not addressable by URL. */
type Overlay =
  | null
  | { readonly name: 'create' }
  | { readonly name: 'edit'; readonly commitment: EditorCommitmentView }
  | { readonly name: 'import' }
  | { readonly name: 'discovery' }
  | { readonly name: 'protection' }
  | { readonly name: 'dependencies' }
  | { readonly name: 'proof'; readonly id: string }
  | { readonly name: 'release'; readonly projectKey?: string }
  | { readonly name: 'settings' }
  | { readonly name: 'automation' };

/**
 * Navigation and rendering only. Who may do what is decided by the server on every call; `me` is
 * used solely to decide which buttons to *show*, never to authorise anything.
 */
export function App({ me }: { me: Me }): ReactNode {
  return (
    <ShortcutHost>
      <Shell me={me} />
    </ShortcutHost>
  );
}

function Shell({ me }: { me: Me }): ReactNode {
  const [overlay, setOverlay] = useState<Overlay>(null);
  const openHelp = useOpenShortcutHelp();
  const { route, navigate } = useRoute();

  const go = (next: Route): void => {
    setOverlay(null);
    navigate(next);
  };
  const openDetail = (id: string): void => {
    go({ name: 'detail', id });
  };
  const inLedger = overlay === null && (route.name === 'ledger' || route.name === 'detail');

  useShortcut('go-ledger', () => {
    go({ name: 'ledger' });
    return true;
  });
  useShortcut('go-risk', () => {
    go({ name: 'risk' });
    return true;
  });
  useShortcut('go-protection', () => {
    setOverlay({ name: 'protection' });
    return true;
  });
  useShortcut('go-dependencies', () => {
    setOverlay({ name: 'dependencies' });
    return true;
  });
  // The server still decides who may create; this only decides whether the key does anything.
  useShortcut('new-commitment', () => {
    if (!me.isEditor) return false;
    setOverlay({ name: 'create' });
    return true;
  });
  const items: {
    key: string;
    label: string;
    icon: ReactNode;
    current: boolean;
    onClick: () => void;
  }[] = [
    {
      key: 'protection',
      label: 'Promise Protection',
      icon: <ProtectionIcon />,
      current: overlay?.name === 'protection',
      onClick: () => {
        setOverlay({ name: 'protection' });
      },
    },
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
    {
      key: 'dependencies',
      label: 'Dependencies',
      icon: <DependencyIcon />,
      current: overlay?.name === 'dependencies',
      onClick: () => {
        setOverlay({ name: 'dependencies' });
      },
    },
    {
      key: 'release',
      label: 'Release impact',
      icon: <ReleaseIcon />,
      current: overlay?.name === 'release',
      onClick: () => {
        setOverlay({ name: 'release' });
      },
    },
    ...(me.isEditor
      ? [
          {
            key: 'discovery',
            label: 'Discovery',
            icon: <DiscoveryIcon />,
            current: overlay?.name === 'discovery',
            onClick: () => {
              setOverlay({ name: 'discovery' });
            },
          },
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
            <button type="button" className="tab" onClick={openHelp}>
              Keyboard shortcuts
            </button>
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
                onProofPack={(commitmentId) => {
                  setOverlay({ name: 'proof', id: commitmentId });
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
            {overlay?.name === 'proof' ? (
              <ProofPackView
                id={overlay.id}
                onBack={() => {
                  openDetail(overlay.id);
                }}
              />
            ) : null}
            {overlay?.name === 'protection' ? (
              <ProtectionView
                onOpen={openDetail}
                onRelease={(projectKey) => {
                  setOverlay({ name: 'release', projectKey });
                }}
                onSetup={(target) => {
                  setOverlay(target === 'settings' ? { name: 'settings' } : { name: 'automation' });
                }}
              />
            ) : null}
            {overlay?.name === 'dependencies' ? (
              <DependencyView
                onOpen={openDetail}
                onRelease={(projectKey) => {
                  setOverlay({ name: 'release', projectKey });
                }}
              />
            ) : null}
            {overlay?.name === 'release' ? (
              <ReleaseImpactView
                key={overlay.projectKey ?? ''}
                onOpen={openDetail}
                {...(overlay.projectKey === undefined
                  ? {}
                  : { initialProjectKey: overlay.projectKey })}
              />
            ) : null}
            {overlay?.name === 'discovery' ? (
              <DiscoveryView
                currency={me.currency}
                onOpen={openDetail}
                onSettings={() => {
                  setOverlay({ name: 'settings' });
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
