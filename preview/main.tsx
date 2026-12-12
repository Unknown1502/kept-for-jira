import { useState } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from '../src/frontend/App';
import { IssuePanel } from '../src/frontend/IssuePanel';
import { createBackend, currentBackend } from './backend';
import type { Role } from './backend';

type View = 'ledger' | 'PLAT-12' | 'PLAT-20';

function Toolbar(): ReactNode {
  const b = currentBackend();
  const [role, setRole] = useState<Role>(b.role);
  const [view, setView] = useState<View>('ledger');
  const [epoch, setEpoch] = useState(0);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const apply = (nextRole: Role, nextView: View): void => {
    b.role = nextRole;
    b.host =
      nextView === 'ledger'
        ? null
        : { issueId: nextView === 'PLAT-12' ? '10001' : '10020', issueKey: nextView };
    window.__keptPreviewContext =
      nextView === 'ledger'
        ? { extension: { type: 'jira:globalPage' } }
        : {
            extension: {
              type: 'jira:issueContext',
              issue: { id: b.host?.issueId ?? '', key: nextView },
            },
          };
    setRole(nextRole);
    setView(nextView);
    setEpoch((n) => n + 1);
  };
  if (epoch === 0 && b.host === null && view === 'ledger') apply(role, view);

  const slip = async (date: string): Promise<void> => {
    setBusy(true);
    setMessage(await b.releaseEvent(date));
    setBusy(false);
    setEpoch((n) => n + 1);
  };

  return (
    <div style={{ fontFamily: 'system-ui, sans-serif', color: '#172b4d' }}>
      <div
        style={{
          background: '#fff7d6',
          borderBottom: '2px solid #e2b203',
          padding: '8px 16px',
          fontSize: 13,
        }}
      >
        <strong>LOCAL PREVIEW</strong> — the real Kept frontend and application code running on
        in-memory demo data in a browser, with a UI Kit look-alike. This is <strong>not</strong>{' '}
        Forge, Jira or JSM; how the real thing looks and behaves on Jira is still unverified.
      </div>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 12,
          alignItems: 'center',
          padding: '8px 16px',
          background: '#f7f8f9',
          borderBottom: '1px solid #dcdfe4',
          fontSize: 13,
        }}
      >
        <label>
          Signed in as{' '}
          <select value={role} onChange={(e) => apply(e.target.value as Role, view)}>
            <option value="editor">Commitment Editor (sees ARR)</option>
            <option value="viewer">Viewer (no ARR)</option>
            <option value="admin">Jira admin + editor (settings)</option>
          </select>
        </label>
        <label>
          Jira surface{' '}
          <select value={view} onChange={(e) => apply(role, e.target.value as View)}>
            <option value="ledger">Kept ledger (global page)</option>
            <option value="PLAT-12">Issue panel on PLAT-12 (shared epic)</option>
            <option value="PLAT-20">Issue panel on PLAT-20</option>
          </select>
        </label>
        <button disabled={busy} onClick={() => void slip('2027-02-12')}>
          Jira event: slip release 4.2 → 12 Feb
        </button>
        <button disabled={busy} onClick={() => void slip('2027-01-15')}>
          Jira event: restore 15 Jan
        </button>
        <button onClick={() => setEpoch((n) => n + 1)}>Reload</button>
      </div>
      {message === '' ? null : (
        <div style={{ padding: '6px 16px', background: '#e9f2ff', fontSize: 13 }}>{message}</div>
      )}
      <div
        style={{ maxWidth: 1100, margin: '16px auto', padding: '0 16px' }}
        key={`${String(epoch)}-${role}-${view}`}
      >
        {view === 'ledger' ? (
          <App />
        ) : (
          <div style={{ maxWidth: 560 }}>
            <IssuePanel />
          </div>
        )}
      </div>
    </div>
  );
}

async function start(): Promise<void> {
  await createBackend();
  const el = document.getElementById('root');
  if (el !== null) createRoot(el).render(<Toolbar />);
}
void start();
