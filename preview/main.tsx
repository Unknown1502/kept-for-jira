import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from '../src/frontend/App';
import { IssuePanel } from '../src/frontend/IssuePanel';
import { SUBPAGES } from '../src/frontend/routes';
import { createBackend, currentBackend } from './backend';
import type { Role } from './backend';

type Surface = 'page' | 'PLAT-12' | 'PLAT-20' | 'PLAT-31';
type Data = 'demo' | 'empty';
type Connection = 'normal' | 'slow' | 'offline' | 'jira-down';

const ISSUE_ID: Record<Exclude<Surface, 'page'>, string> = {
  'PLAT-12': '10001',
  'PLAT-20': '10020',
  'PLAT-31': '10031',
};

const bar = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 12,
  alignItems: 'center',
  padding: '8px 16px',
  fontSize: 13,
} as const;

function Toolbar(): ReactNode {
  const [role, setRole] = useState<Role>('editor');
  const [surface, setSurface] = useState<Surface>('page');
  const [data, setData] = useState<Data>('demo');
  const [conn, setConn] = useState<Connection>('normal');
  const [frame, setFrame] = useState('fluid');
  const [epoch, setEpoch] = useState(0);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  // Point the (singleton) backend at the current choices and re-mount the Kept UI.
  const apply = (next: { role?: Role; surface?: Surface; conn?: Connection }): void => {
    const b = currentBackend();
    const r = next.role ?? role;
    const s = next.surface ?? surface;
    const c = next.conn ?? conn;
    b.role = r;
    b.host = s === 'page' ? null : { issueId: ISSUE_ID[s], issueKey: s };
    b.latencyMs = c === 'slow' ? 1500 : 0;
    b.offline = c === 'offline';
    b.jiraDown = c === 'jira-down';
    window.__keptPreviewContext =
      s === 'page'
        ? { extension: { type: 'jira:globalPage' } }
        : { extension: { type: 'jira:issueContext', issue: { id: ISSUE_ID[s], key: s } } };
    setRole(r);
    setSurface(s);
    setConn(c);
    // A connection change keeps the screen mounted, so "Refresh" can show last-known data.
    if (next.conn === undefined) setEpoch((n) => n + 1);
  };

  useEffect(() => {
    apply({});
    const onLink = (e: Event): void => {
      const href = (e as CustomEvent<{ href: string }>).detail.href;
      setMessage(`In Jira this link opens ${href}. The preview does not open Jira.`);
    };
    const onNavigate = (e: Event): void => {
      const target = (e as CustomEvent<{ target: { path?: string } }>).detail.target;
      setSurface('page');
      window.__keptPreviewContext = { extension: { type: 'jira:globalPage' } };
      currentBackend().host = null;
      window.location.hash = target.path ?? '/commitments';
      setEpoch((n) => n + 1);
      setMessage(`Opened the Kept page at ${target.path ?? '/commitments'} (as Jira would).`);
    };
    window.addEventListener('kept-preview-link', onLink);
    window.addEventListener('kept-preview-navigate', onNavigate);
    return () => {
      window.removeEventListener('kept-preview-link', onLink);
      window.removeEventListener('kept-preview-navigate', onNavigate);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const changeData = async (next: Data): Promise<void> => {
    setBusy(true);
    const prev = currentBackend();
    const b = await createBackend({ seed: next === 'demo' });
    b.role = prev.role;
    setData(next);
    setBusy(false);
    apply({});
  };

  const slip = async (date: string): Promise<void> => {
    setBusy(true);
    setMessage(await currentBackend().releaseEvent(date));
    setBusy(false);
    setEpoch((n) => n + 1);
  };

  // Adds four more active promises on PLAT-12, to see the panel's five-row limit and Show more.
  const addMany = async (): Promise<void> => {
    setBusy(true);
    const b = currentBackend();
    const failures: string[] = [];
    const names = ['Contoso', 'Fabrikam', 'Tailwind Traders', 'Wingtip Toys'];
    for (const [i, customerName] of names.entries()) {
      const made = await b.invoke('createCommitment', {
        activate: true,
        commitment: {
          customerName,
          title: `Preview extra promise ${String(i + 1)}`,
          description: null,
          dueDate: `2027-0${String(2 + i)}-15`,
          graceDays: 0,
          arr: (i + 1) * 5_000_000,
          consequence: null,
          ownerAccountId: 'acct-owner-1',
          sourceRef: null,
        },
      });
      const res = made as {
        ok: boolean;
        data?: { id?: string; commitment?: { id?: string } };
        error?: { message: string };
      };
      if (!res.ok) failures.push(res.error?.message ?? 'create failed');
      const id = res.data?.id;
      if (id === undefined) failures.push('no id returned');
      else {
        const linked = (await b.invoke('linkIssue', {
          id,
          issueKey: 'PLAT-12',
          role: 'PRIMARY',
        })) as { ok: boolean; error?: { message: string } };
        if (!linked.ok) failures.push(linked.error?.message ?? 'link failed');
      }
    }
    setMessage(
      failures.length === 0
        ? 'Added 4 promises linked to PLAT-12 (6 in total).'
        : `Could not add: ${failures.join('; ')}`,
    );
    setBusy(false);
    setEpoch((n) => n + 1);
  };

  const go = (route: string): void => {
    setSurface('page');
    currentBackend().host = null;
    window.__keptPreviewContext = { extension: { type: 'jira:globalPage' } };
    window.location.hash = `/${route}`;
    setEpoch((n) => n + 1);
  };

  return (
    <div style={{ fontFamily: 'system-ui, sans-serif', color: '#172b4d' }}>
      <div style={{ ...bar, background: '#fff7d6', borderBottom: '2px solid #e2b203' }}>
        <span>
          <strong>LOCAL PREVIEW</strong> â€” the real Kept frontend and application code running on
          in-memory demo data in a browser, with a UI Kit look-alike. This is <strong>not</strong>{' '}
          Forge, Jira or JSM; how the real thing looks and behaves on Jira is still unverified.
        </span>
      </div>
      <div style={{ ...bar, background: '#f7f8f9', borderBottom: '1px solid #dcdfe4' }}>
        <label>
          Signed in as{' '}
          <select value={role} onChange={(e) => apply({ role: e.target.value as Role })}>
            <option value="editor">Commitment Editor (sees ARR)</option>
            <option value="viewer">Viewer (no ARR)</option>
            <option value="admin">Jira admin + editor (settings)</option>
          </select>
        </label>
        <label>
          Jira surface{' '}
          <select value={surface} onChange={(e) => apply({ surface: e.target.value as Surface })}>
            <option value="page">Kept page (global page)</option>
            <option value="PLAT-12">Issue panel on PLAT-12 (shared epic)</option>
            <option value="PLAT-20">Issue panel on PLAT-20</option>
            <option value="PLAT-31">Issue panel on PLAT-31</option>
          </select>
        </label>
        <label>
          Data{' '}
          <select
            value={data}
            disabled={busy}
            onChange={(e) => void changeData(e.target.value as Data)}
          >
            <option value="demo">Demo scenario loaded</option>
            <option value="empty">Fresh install (no data)</option>
          </select>
        </label>
        <label>
          Connection{' '}
          <select value={conn} onChange={(e) => apply({ conn: e.target.value as Connection })}>
            <option value="normal">Normal</option>
            <option value="slow">Slow (1.5 s)</option>
            <option value="offline">Kept unreachable</option>
            <option value="jira-down">Jira unreachable</option>
          </select>
        </label>
        {surface === 'page' ? null : (
          <label>
            Panel width{' '}
            <select value={frame} onChange={(e) => setFrame(e.target.value)}>
              <option value="fluid">Fluid (560 px max)</option>
              <option value="320">320 px</option>
              <option value="390">390 px</option>
              <option value="480">480 px</option>
            </select>
          </label>
        )}
        <button disabled={busy} onClick={() => void slip('2027-02-12')}>
          Jira event: slip release 4.2 â†’ 12 Feb
        </button>
        <button disabled={busy} onClick={() => void slip('2027-01-15')}>
          Jira event: restore 15 Jan
        </button>
        <button disabled={busy} onClick={() => void addMany()}>
          Add 4 promises to PLAT-12
        </button>
        <button onClick={() => setEpoch((n) => n + 1)}>Reload</button>
      </div>
      {surface === 'page' ? (
        <nav
          aria-label="Jira sidebar (simulated)"
          style={{ ...bar, background: '#fff', borderBottom: '1px solid #dcdfe4' }}
        >
          <strong>Jira sidebar (simulated): Kept</strong>
          {SUBPAGES.map((p) => (
            <button key={p.route} onClick={() => go(p.route)}>
              {p.title}
            </button>
          ))}
        </nav>
      ) : null}
      {message === '' ? null : (
        <div role="status" style={{ padding: '6px 16px', background: '#e9f2ff', fontSize: 13 }}>
          {message}
        </div>
      )}
      <div
        style={{ maxWidth: 1100, margin: '16px auto', padding: '0 16px' }}
        key={`${String(epoch)}-${role}-${surface}-${data}`}
      >
        {surface === 'page' ? (
          <App />
        ) : (
          <div
            style={{
              width: frame === 'fluid' ? undefined : Number(frame),
              maxWidth: frame === 'fluid' ? 560 : '100%',
            }}
          >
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
