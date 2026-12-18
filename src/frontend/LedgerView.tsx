import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import type { LedgerExport } from '../application/ledger-export';
import type { LedgerView as LedgerModel } from '../application/presentation/ledger-view';
import { callApi } from './api';
import { downloadText } from './download';
import { exportSummary } from './ledger-export-view';
import { selectedRow } from './horizon-view';
import { BUILT_IN_VIEWS, activeFilters, activeView } from './ledger-filters';
import { HorizonMatrix } from './Matrix';
import { ProofInspector } from './ProofInspector';
import { SetupGuide } from './SetupGuide';
import { useShortcut } from './ShortcutHost';
import { stepSelection } from './shortcuts';
import { Banner, Btn, Dialog, ErrorBanner, Loading, Spinner, valueOf } from './ui';
import { useDebounced } from './use-debounced';
import { useMedia } from './use-media';
import { useRemote } from './use-remote';
import {
  DEFAULT_QUERY,
  DUE_OPTIONS,
  LINKED_OPTIONS,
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
  /** Setup steps that leave the ledger (settings, automation) are handled by the app shell. */
  readonly onSetup: (target: 'settings' | 'automation') => void;
}

const SEARCH_DELAY_MS = 300;

/** Who is looking: the role decides whether ARR and the editing actions are shown. */
function RolePill({ canEdit }: { canEdit: boolean }): ReactNode {
  return <span className="clock">{`Role: ${canEdit ? 'Editor' : 'Viewer'}`}</span>;
}

export function LedgerView({ isEditor, onOpen, onCreate, onImport, onSetup }: Props): ReactNode {
  const [query, setQuery] = useState(DEFAULT_QUERY);
  const [searchText, setSearchText] = useState('');
  const settled = useDebounced(searchText, SEARCH_DELAY_MS).trim();
  // The row the Proof Inspector shows. Null means "the first (most urgent) row".
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Below 1100px the inspector opens as a dialog instead of docking beside the matrix.
  const docked = useMedia('(min-width: 1100px)');
  const [sheetOpen, setSheetOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState<string | null>(null);

  useEffect(() => {
    setQuery((q) => (q.search === settled ? q : patchQuery(q, { search: settled })));
  }, [settled]);

  const remote = useRemote<LedgerModel>(
    () => callApi<LedgerModel>('getLedgerView', { query }),
    JSON.stringify(query),
  );
  const view = remote.data;

  const exportCsv = async (): Promise<void> => {
    setExporting(true);
    setExportNote(null);
    const r = await callApi<LedgerExport>('exportLedgerCsv', { query });
    setExporting(false);
    if (!r.ok) {
      setExportNote('The export could not be prepared. Try again.');
      return;
    }
    const started = downloadText(r.data.filename, r.data.csv);
    setExportNote(
      started ? exportSummary(r.data) : 'Your browser did not allow the download. Try again.',
    );
  };

  // Keyboard shortcuts. Each returns false when it could not act, so the key keeps its default.
  const moveSelection = (delta: -1 | 1): boolean => {
    if (view === null || view.rows.length === 0) return false;
    const current = selectedRow(view.rows, selectedId);
    const next = stepSelection(
      view.rows.map((r) => r.id),
      current?.id ?? null,
      delta,
    );
    if (next === null) return false;
    setSelectedId(next);
    requestAnimationFrame(() => {
      document.querySelector('.mx-row.sel')?.scrollIntoView({ block: 'nearest' });
    });
    return true;
  };
  const goToPage = (delta: -1 | 1): boolean => {
    if (view === null || remote.loading) return false;
    const target = view.page + delta;
    if (target < 1 || target > view.pageCount) return false;
    setQuery((q) => patchQuery(q, { page: target }));
    return true;
  };
  useShortcut('focus-search', () => {
    if (searchRef.current === null) return false;
    searchRef.current.focus();
    searchRef.current.select();
    return true;
  });
  useShortcut('next-row', () => moveSelection(1));
  useShortcut('previous-row', () => moveSelection(-1));
  useShortcut('open-selected', () => {
    const row = view === null ? null : selectedRow(view.rows, selectedId);
    if (row === null) return false;
    onOpen(row.id);
    return true;
  });
  useShortcut('next-page', () => goToPage(1));
  useShortcut('previous-page', () => goToPage(-1));
  useShortcut('refresh', () => {
    if (remote.loading) return false;
    remote.reload();
    return true;
  });
  useShortcut('clear-search', () => {
    if (searchText === '') return false;
    setSearchText('');
    return true;
  });

  const clearFilters = (): void => {
    setSearchText('');
    setQuery(DEFAULT_QUERY);
  };

  if (view === null) {
    return (
      <div className="stack">
        <h1>Commitments Ledger</h1>
        {remote.error !== null ? (
          <ErrorBanner error={remote.error} onRetry={remote.reload} />
        ) : (
          <Loading label="Loading commitments" />
        )}
      </div>
    );
  }

  const canEdit = view.canEdit || isEditor;
  const empty = ledgerEmpty({ total: view.total, matching: view.matching, canEdit: view.canEdit });
  const filtered = isFiltered(query);
  const currentView = activeView(query);
  const chips = activeFilters(query);
  const selected = selectedRow(view.rows, selectedId);
  const sorts = sortOptions(view.arrVisible);
  const range = pageRange({
    page: view.page,
    pageSize: view.pageSize,
    matching: view.matching,
    shown: view.rows.length,
  });
  const inspector = (inSheet: boolean): ReactNode =>
    selected === null ? null : (
      <ProofInspector
        key={selected.id}
        row={selected}
        isEditor={canEdit}
        onOpenDossier={(id) => {
          if (inSheet) setSheetOpen(false);
          onOpen(id);
        }}
        onChanged={remote.reload}
      />
    );

  return (
    <div className="stack-lg">
      <header className="row-between">
        <div className="stack-sm" style={{ gap: 2 }}>
          <h1>Commitments Ledger</h1>
          <p className="sub">
            {`${String(view.total)} ${view.total === 1 ? 'commitment' : 'commitments'} · Forecasts from Jira data · ${sorts.find((o) => o.value === query.sort)?.label ?? 'Sorted'}`}
          </p>
        </div>
        <div className="stack-sm" style={{ alignItems: 'flex-end' }}>
          <RolePill canEdit={canEdit} />
          <div className="row">
            {canEdit ? (
              <Btn kind="primary" onClick={onCreate}>
                New commitment
              </Btn>
            ) : null}
            {canEdit ? <Btn onClick={onImport}>Import CSV</Btn> : null}
            <Btn
              disabled={exporting}
              onClick={() => {
                void exportCsv();
              }}
            >
              {exporting ? 'Preparing…' : 'Export CSV'}
            </Btn>
            <Btn disabled={remote.loading} onClick={remote.reload}>
              Refresh
            </Btn>
            {remote.loading ? <Spinner label="Refreshing" /> : null}
          </div>
        </div>
      </header>

      {exportNote === null ? null : (
        <p className="muted sm" role="status">
          {exportNote}
        </p>
      )}

      <SetupGuide
        refreshKey={String(view.total)}
        onAct={(target) => {
          if (target === 'create') onCreate();
          else if (target === 'settings' || target === 'automation') onSetup(target);
          else if (target === 'unlinked') {
            setSearchText('');
            setQuery(BUILT_IN_VIEWS.find((v) => v.id === 'unlinked')?.query ?? DEFAULT_QUERY);
          } else clearFilters();
        }}
      />

      {remote.error !== null ? (
        <Banner appearance="warning" title="Could not refresh">
          <div className="row">
            <span>{retainedNotice(remote.loadedAt ?? 'earlier')}</span>
            <Btn onClick={remote.reload}>Try again</Btn>
          </div>
        </Banner>
      ) : null}

      <div className="stack-sm summary">
        <p>
          {sentenceSegments(view.sentence).map((p) =>
            p.bucket === undefined ? (
              <span key={p.key}>{p.text}</span>
            ) : (
              <Btn
                key={p.key}
                kind="link"
                onClick={() => {
                  setQuery((q) => patchQuery(q, { bucket: p.bucket ?? 'ALL' }));
                }}
              >
                {p.text}
              </Btn>
            ),
          )}
        </p>
        <p className="muted sm">{statsLine(view.stats)}</p>
      </div>

      {empty?.kind === 'none' ? null : (
        <div className="stack-sm">
          <div className="seg" role="group" aria-label="Views">
            {BUILT_IN_VIEWS.map((v) => (
              <Btn
                key={v.id}
                pressed={currentView?.id === v.id}
                onClick={() => {
                  setSearchText('');
                  setQuery(v.query);
                }}
              >
                {v.label}
              </Btn>
            ))}
          </div>
          <div className="seg" role="group" aria-label="Filter by forecast risk">
            {view.chips.map((chip) => (
              <Btn
                key={chip.bucket}
                pressed={chip.selected}
                onClick={() => {
                  setQuery((q) => patchQuery(q, { bucket: chip.bucket }));
                }}
              >
                {`${chip.label} `}
                <span className="count">{String(chip.count)}</span>
              </Btn>
            ))}
          </div>
          <div className="filters">
            <div className="field" style={{ flexBasis: 220 }}>
              <label htmlFor="ledger-search">Search commitments or customers</label>
              <input
                id="ledger-search"
                ref={searchRef}
                className="input"
                type="search"
                value={searchText}
                placeholder="Reference, title or customer"
                onChange={(e) => {
                  setSearchText(valueOf(e));
                }}
              />
            </div>
            <div className="field">
              <label htmlFor="ledger-customer">Customer</label>
              <select
                id="ledger-customer"
                className="select"
                value={query.customer ?? ''}
                onChange={(e) => {
                  const v = valueOf(e);
                  setQuery((q) => patchQuery(q, { customer: v === '' ? null : v }));
                }}
              >
                <option value="">All customers</option>
                {view.customers.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="ledger-due">Contract date</label>
              <select
                id="ledger-due"
                className="select"
                value={query.due}
                onChange={(e) => {
                  const next = DUE_OPTIONS.find((d) => d.value === valueOf(e));
                  if (next !== undefined) setQuery((q) => patchQuery(q, { due: next.value }));
                }}
              >
                {DUE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="ledger-linked">Jira work</label>
              <select
                id="ledger-linked"
                className="select"
                value={query.linked}
                onChange={(e) => {
                  const next = LINKED_OPTIONS.find((o) => o.value === valueOf(e));
                  if (next !== undefined) setQuery((q) => patchQuery(q, { linked: next.value }));
                }}
              >
                {LINKED_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="ledger-owner">Owner</label>
              <select
                id="ledger-owner"
                className="select"
                value={query.owner}
                onChange={(e) => {
                  setQuery((q) => patchQuery(q, { owner: valueOf(e) === 'ME' ? 'ME' : 'ANY' }));
                }}
              >
                <option value="ANY">Anyone</option>
                <option value="ME">Me</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="ledger-sort">Sort by</label>
              <select
                id="ledger-sort"
                className="select"
                value={query.sort}
                onChange={(e) => {
                  const next = sorts.find((s) => s.value === valueOf(e));
                  if (next !== undefined) setQuery((q) => patchQuery(q, { sort: next.value }));
                }}
              >
                {sorts.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
            <Btn
              onClick={() => {
                setQuery((q) =>
                  patchQuery(q, { direction: q.direction === 'asc' ? 'desc' : 'asc' }),
                );
              }}
            >
              {query.direction === 'asc' ? 'Order: ascending' : 'Order: descending'}
            </Btn>
            {filtered ? (
              <Btn kind="subtle" onClick={clearFilters}>
                Clear filters
              </Btn>
            ) : null}
          </div>
          {chips.length > 0 ? (
            <div className="seg" role="group" aria-label="Active filters">
              {chips.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  className="chip-x"
                  aria-label={`Remove filter: ${c.label}`}
                  onClick={() => {
                    if (c.key === 'search') setSearchText('');
                    setQuery((q) => patchQuery(q, c.clear));
                  }}
                >
                  {c.label}
                  <span aria-hidden="true"> ✕</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      )}

      <p className="muted sm" role="status">
        {range}
      </p>

      {empty !== null ? (
        <div className="card">
          <div className="card-b stack-sm" style={{ alignItems: 'flex-start' }}>
            <h2>{empty.header}</h2>
            <p className="muted">{empty.description}</p>
            {empty.kind === 'no-match' ? (
              <Btn onClick={clearFilters}>Clear filters</Btn>
            ) : canEdit ? (
              <Btn kind="primary" onClick={onCreate}>
                New commitment
              </Btn>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="split">
          <div className="stack">
            <HorizonMatrix view={view} selectedId={selected?.id ?? ''} onSelect={setSelectedId} />
            {selected !== null && !docked ? (
              <div className="dock-bar row" style={{ display: 'flex' }}>
                <span className="muted">{`Selected: ${selected.reference} ${selected.customerName}`}</span>
                <Btn
                  kind="primary"
                  onClick={() => {
                    setSheetOpen(true);
                  }}
                >
                  Open Proof Inspector
                </Btn>
              </div>
            ) : null}
          </div>
          {docked && selected !== null ? <aside className="dock">{inspector(false)}</aside> : null}
        </div>
      )}

      {sheetOpen && !docked && selected !== null ? (
        <Dialog
          wide
          title={`Proof Inspector: ${selected.reference}`}
          onClose={() => {
            setSheetOpen(false);
          }}
          footer={
            <Btn
              onClick={() => {
                setSheetOpen(false);
              }}
            >
              Close
            </Btn>
          }
        >
          {inspector(true)}
        </Dialog>
      ) : null}

      {view.truncated ? (
        <p className="muted sm">
          Only the first records are shown. Narrow the filters to see the rest.
        </p>
      ) : null}

      {view.pageCount > 1 ? (
        <div className="row">
          <Btn
            disabled={view.page <= 1 || remote.loading}
            onClick={() => {
              setQuery((q) => patchQuery(q, { page: Math.max(1, view.page - 1) }));
            }}
          >
            Previous page
          </Btn>
          <span>{`Page ${String(view.page)} of ${String(view.pageCount)}`}</span>
          <Btn
            disabled={view.page >= view.pageCount || remote.loading}
            onClick={() => {
              setQuery((q) => patchQuery(q, { page: Math.min(view.pageCount, view.page + 1) }));
            }}
          >
            Next page
          </Btn>
        </div>
      ) : null}
    </div>
  );
}
