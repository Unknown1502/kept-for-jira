import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import type { SimulationResult } from '../application/issue-context';
import type { CommitmentDetail } from '../application/ledger-service';
import type {
  CommitmentViewModel,
  TimelineEntry,
} from '../application/presentation/commitment-view';
import type { LedgerRow } from '../application/presentation/ledger-view';
import { riskDisplay } from '../application/presentation/status';
import { ActionDialog } from './ActionDialog';
import type { ActionKind } from './ActionDialog';
import { callApi } from './api';
import { OwnerName } from './DetailParts';
import { allowedActions, auditMeta } from './detail-view-model';
import { evidenceLines, jiraChipValue, QUICK_SHIFTS, riskChipValue } from './horizon-view';
import { clampDelay, delayLabel, MAX_SLIDER_DAYS } from './issue-view-model';
import { Btn, ErrorBanner, JiraLink, Loading, Pill, RiskPill } from './ui';
import { EvidenceQualityBody } from './EvidenceQualityCard';
import { ForecastDriftBody } from './ForecastDriftCard';
import { useRemote } from './use-remote';

interface Props {
  /** The selected ledger row: it already carries every word the evidence section needs. */
  readonly row: LedgerRow;
  readonly isEditor: boolean;
  /** Opens the full commitment dossier (the detail page). */
  readonly onOpenDossier: (id: string) => void;
  /** Called after a renegotiation or waiver, so the ledger reloads. */
  readonly onChanged: () => void;
}

const AUDIT_ROWS = 6;
const SLIDER_DELAY_MS = 250;

function Section({ title, children }: { title: string; children: ReactNode }): ReactNode {
  return (
    <section className="insp-sec">
      <h3 className="eyebrow">{title}</h3>
      {children}
    </section>
  );
}

function Fact({ label, value }: { label: string; value: string }): ReactNode {
  return (
    <div className="fact">
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
}

// ---- 2. Deterministic date evidence ----------------------------------------------------------------
function Evidence({ row }: { row: LedgerRow }): ReactNode {
  const e = evidenceLines(row);
  return (
    <div className="stack-sm">
      <Fact label="Contract date" value={e.contract} />
      <Fact label="Forecast date" value={e.forecast} />
      {e.forecastSource !== null ? (
        <p className="muted sm">{`Source: ${e.forecastSource}`}</p>
      ) : null}
      <Fact label="Slack margin" value={e.slack} />
      {e.formula !== null ? (
        <p className="formula">{e.formula}</p>
      ) : row.slack !== null ? (
        <p className="muted sm">{row.slack.words}</p>
      ) : null}
    </div>
  );
}

// ---- 3. Shared Jira issue blast radius ------------------------------------------------------------
function BlastRadius({
  row,
  related,
}: {
  row: LedgerRow;
  related: CommitmentViewModel['related'];
}): ReactNode {
  if (row.jira.length === 0) {
    return (
      <p className="muted">No Jira work is linked, so no other promise depends on this one.</p>
    );
  }
  const all = 1 + related.length;
  return (
    <div className="stack-sm">
      <div className="row">
        <span className="muted">Linked Jira work</span>
        {row.jira.map((j) => (
          <JiraLink key={j.key} issueKey={j.key} />
        ))}
      </div>
      <p className="muted">{`Commitments on this work (${String(all)}):`}</p>
      <div>
        <div>{`${row.reference} ${row.customerName}`}</div>
        <div className="muted sm">{`Promised ${row.promised.date} · ${row.slack?.figure ?? 'No slack'}`}</div>
      </div>
      {related.map((r) => (
        <div key={r.id}>
          <div>{`${r.reference} ${r.customerName}`}</div>
          <div className="muted sm">
            {r.line.replace(new RegExp(`^${r.reference}\\s*·\\s*`), '')}
          </div>
        </div>
      ))}
      {related.length > 0 ? (
        <p className="muted sm">{`One date change moves ${String(all)} promises together.`}</p>
      ) : null}
    </div>
  );
}

// ---- 4. What-if (never saved) ----------------------------------------------------------------------
function resultingSlack(result: SimulationResult, id: string): string | null {
  const mine = result.commitments.find((c) => c.id === id);
  if (mine === undefined) return null;
  const after = mine.after.slackDays;
  const label = riskDisplay(mine.after.status).label;
  const slack =
    after === null
      ? 'no forecast'
      : `${after > 0 ? '+' : after < 0 ? '−' : ''}${String(Math.abs(after))} days`;
  return `Resulting slack: ${slack} · ${mine.statusChanged ? `Now ${label}` : `Still ${label}`}`;
}

function WhatIf({ id, hasWork }: { id: string; hasWork: boolean }): ReactNode {
  const [days, setDays] = useState(0);
  const [result, setResult] = useState<SimulationResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const sequence = useRef(0);

  const run = async (n: number): Promise<void> => {
    const mine = ++sequence.current;
    setBusy(true);
    setError(null);
    const r = await callApi<SimulationResult>('simulateCommitmentSlip', { id, delayDays: n });
    if (mine !== sequence.current) return; // a newer answer is on its way
    setBusy(false);
    if (r.ok) setResult(r.data);
    else setError(r.error);
  };

  // The slider simulates after a short pause, so dragging does not send a request per pixel.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (days === 0) return;
    const t = setTimeout(() => {
      void run(days);
    }, SLIDER_DELAY_MS);
    return () => {
      clearTimeout(t);
    };
    // `run` is recreated every render; the pause is keyed on the chosen shift only.
  }, [days]);

  const reset = (): void => {
    sequence.current++;
    setDays(0);
    setResult(null);
    setError(null);
    setBusy(false);
  };

  return (
    <div className="stack-sm">
      <div className="row">
        <Pill tone="info">Preview only — not saved</Pill>
        {busy ? <span className="muted sm">Simulating…</span> : null}
      </div>
      {hasWork ? (
        <>
          <label htmlFor={`slip-${id}`} className="muted">
            Shift the linked work&apos;s delivery date
          </label>
          <div className="range">
            <input
              id={`slip-${id}`}
              type="range"
              min={0}
              max={MAX_SLIDER_DAYS}
              step={1}
              value={days}
              onChange={(e) => {
                setDays(clampDelay(Number(e.target.value)));
              }}
            />
            <output htmlFor={`slip-${id}`}>{days === 0 ? 'No shift' : delayLabel(days)}</output>
          </div>
          <div className="row">
            {QUICK_SHIFTS.map((d) => (
              <Btn
                key={d}
                pressed={days === d}
                disabled={busy}
                onClick={() => {
                  setDays(d);
                }}
              >
                {`+${String(d)}d`}
              </Btn>
            ))}
            <Btn kind="subtle" disabled={busy || (days === 0 && result === null)} onClick={reset}>
              Reset
            </Btn>
          </div>
        </>
      ) : (
        <p className="muted">Link Jira work to this commitment to preview a date change.</p>
      )}
      {error !== null ? <ErrorBanner error={error} /> : null}
      <div role="status" aria-live="polite">
        {result !== null ? (
          <div className="result stack-sm">
            <div className="strong">{`Simulation, not saved: ${result.issueKey} moved ${String(result.delayDays)} days.`}</div>
            {resultingSlack(result, id) !== null ? <div>{resultingSlack(result, id)}</div> : null}
            {result.commitments
              .filter((c) => c.id !== id)
              .map((c) => (
                <div key={c.id} className="sm">{`${c.reference}: ${c.summary}`}</div>
              ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** "date · who · source", the person by display name and never by account id. */
function AuditMeta({ entry }: { entry: TimelineEntry }): ReactNode {
  const m = auditMeta(entry);
  return (
    <div className="muted sm">
      {m.accountId === null ? null : (
        <>
          <OwnerName accountId={m.accountId} />
          {' · '}
        </>
      )}
      {m.text}
    </div>
  );
}

// ---- 6. Immutable audit trail ----------------------------------------------------------------------
function AuditTrail({ entries }: { entries: readonly TimelineEntry[] }): ReactNode {
  // Newest first; the full, oldest-first history is on the dossier.
  const shown = [...entries].reverse().slice(0, AUDIT_ROWS);
  if (shown.length === 0) return <p className="muted">No activity yet.</p>;
  return (
    <>
      <ul className="trail">
        {shown.map((e) => (
          <li key={e.key}>
            <div>
              <div className="sm">{e.title}</div>
              <AuditMeta entry={e} />
            </div>
          </li>
        ))}
      </ul>
      {entries.length > AUDIT_ROWS ? (
        <p className="muted sm">{`Showing the latest ${String(AUDIT_ROWS)} of ${String(entries.length)}. Open the dossier for all.`}</p>
      ) : null}
    </>
  );
}

/**
 * The Proof Inspector: six sections for the selected commitment, in a fixed order: header,
 * deterministic date evidence, shared Jira blast radius, what-if (never saved), accountability
 * actions, immutable audit trail. Every number is the server's; the what-if goes through the same
 * engine as the Jira issue panel. Remount it (key = commitment id) when the selection changes.
 */
export function ProofInspector({ row, isEditor, onOpenDossier, onChanged }: Props): ReactNode {
  const model = useRemote<CommitmentViewModel>(
    () => callApi<CommitmentViewModel>('getCommitmentView', { id: row.id }),
    row.id,
  );
  // The editable shape (row version, ISO contract date) exists only for editors.
  const editor = useRemote<CommitmentDetail>(
    () =>
      isEditor
        ? callApi<CommitmentDetail>('getCommitment', { id: row.id })
        : Promise.resolve({
            ok: false as const,
            error: { code: 'FORBIDDEN' as const, message: 'Editors only.', field: null },
          }),
    `${row.id}:${String(isEditor)}`,
  );
  const [dialog, setDialog] = useState<ActionKind | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Bumped after a renegotiation or waiver so the evidence and drift sections reload too.
  const [revision, setRevision] = useState(0);
  const v = model.data;
  const detail = editor.data;
  const canAct = isEditor && (v?.canEdit ?? false);
  const actions =
    v === null || detail === null
      ? { renegotiate: false, waive: false }
      : allowedActions(v.lifecycleState, canAct, true);

  return (
    <div className="insp" data-testid="proof-inspector">
      <div className="insp-b">
        {/* 1. Header */}
        <div className="stack-sm">
          <p className="eyebrow">{`${row.reference} · ${row.customerName}`}</p>
          <h2 style={{ fontSize: 18 }}>{row.title}</h2>
          <div className="row">
            <Pill>Selected</Pill>
            {row.risk !== null ? (
              <RiskPill display={row.risk} />
            ) : (
              <span className="muted sm">{`Forecast risk: ${riskChipValue(row)}`}</span>
            )}
          </div>
          <p className="muted sm">
            {`Lifecycle: ${row.lifecycle.label} · Customer acceptance: ${row.acceptance} · Jira: ${jiraChipValue(row.jira)}`}
          </p>
        </div>

        <Section title="Deterministic date evidence">
          <Evidence row={row} />
        </Section>

        <Section title="Evidence quality">
          <EvidenceQualityBody id={row.id} revision={revision} />
        </Section>

        <Section title="Forecast drift">
          <ForecastDriftBody id={row.id} revision={revision} />
        </Section>

        <Section title="Shared Jira issue blast radius">
          {v === null && model.error === null ? (
            <Loading label="Loading linked commitments" />
          ) : (
            <BlastRadius row={row} related={v?.related ?? []} />
          )}
        </Section>

        <Section title="What-if date shift">
          <WhatIf id={row.id} hasWork={row.jira.length > 0} />
        </Section>

        <Section title="Accountability actions">
          <div className="stack-sm">
            <div className="row">
              {actions.renegotiate ? (
                <Btn
                  onClick={() => {
                    setNotice(null);
                    setDialog('renegotiate');
                  }}
                >
                  Renegotiate
                </Btn>
              ) : null}
              {actions.waive ? (
                <Btn
                  onClick={() => {
                    setNotice(null);
                    setDialog('waive');
                  }}
                >
                  Request Waiver
                </Btn>
              ) : null}
              <Btn
                kind="primary"
                onClick={() => {
                  onOpenDossier(row.id);
                }}
              >
                Open Full Dossier
              </Btn>
            </div>
            {!isEditor ? <p className="muted sm">Only editors can renegotiate or waive.</p> : null}
            <div role="status">{notice !== null ? <p className="strong">{notice}</p> : null}</div>
          </div>
        </Section>

        <Section title="Immutable audit trail">
          {v === null ? (
            model.error !== null ? (
              <ErrorBanner error={model.error} onRetry={model.reload} />
            ) : (
              <Loading label="Loading audit trail" />
            )
          ) : (
            <AuditTrail entries={v.timeline} />
          )}
        </Section>
      </div>

      {dialog !== null && v !== null && detail !== null ? (
        <ActionDialog
          kind={dialog}
          id={row.id}
          reference={row.reference}
          rowVersion={detail.commitment.rowVersion}
          dueDate={detail.commitment.dueDate}
          contractDateLabel={v.contract.contractDate}
          onClose={() => {
            setDialog(null);
          }}
          onDone={(message) => {
            setDialog(null);
            setNotice(message);
            model.reload();
            editor.reload();
            setRevision((r) => r + 1);
            onChanged();
          }}
        />
      ) : null}
    </div>
  );
}
