import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import type { PortalAcceptance as Acceptance } from '../application/presentation/portal-view';
import { callApi } from './api';
import { Banner, Btn, ErrorBanner, Field, Loading, valueOf } from './ui';

/** Must match MIN_GAP_NOTE on the server, which enforces it; this only avoids a wasted click. */
const MIN_NOTE = 10;

/**
 * The panel a JSM portal customer sees on their own delivery-confirmation request. It shows the
 * server's allow-listed payload only (vendor, promise, contract date, delivery date, decision) and
 * offers the two decisions. Who may decide, and whether the request is still open, is decided by
 * the server; the buttons simply reflect `canDecide`. A request that is not a Kept request, or not
 * this customer's, answers NOT_FOUND and the panel renders nothing at all.
 */
export function PortalAcceptance(): ReactNode {
  const [view, setView] = useState<Acceptance | null>(null);
  const [hidden, setHidden] = useState(false);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [gapOpen, setGapOpen] = useState(false);
  const [note, setNote] = useState('');
  const [noteError, setNoteError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await callApi<Acceptance>('getPortalAcceptance');
    if (r.ok) {
      setView(r.data);
      setError(null);
    } else if (r.error.code === 'NOT_FOUND') setHidden(true);
    else setError(r.error);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (hidden) return null;
  if (error !== null) return <ErrorBanner error={error} onRetry={() => void load()} />;
  if (view === null) return <Loading label="Loading delivery confirmation" />;

  const decide = async (name: 'confirmDelivery' | 'reportGap'): Promise<void> => {
    setBusy(true);
    setNoteError(null);
    const r = await callApi<Acceptance>(name, name === 'reportGap' ? { note } : {});
    setBusy(false);
    if (r.ok) {
      setView(r.data);
      setGapOpen(false);
    } else if (r.error.field === 'note') setNoteError(r.error.message);
    else setError(r.error);
  };

  return (
    <div className="stack">
      <div className="stack-sm">
        <h2>{`Delivery of: ${view.promise}`}</h2>
        <div className="stack-sm">
          {[
            ['Supplier', view.vendor],
            ['Contract date', view.contractDate],
            ['Delivered', view.deliveredOn ?? 'Not yet recorded'],
            [
              'Your response',
              view.decidedAt === null ? view.decision : `${view.decision} on ${view.decidedAt}`,
            ],
          ].map(([label, text]) => (
            <div key={label} className="frow">
              <span className="k">{label}</span>
              <span>{text}</span>
            </div>
          ))}
        </div>
      </div>

      {view.decision === 'Gap reported' && view.gapNote !== null ? (
        <Banner appearance="warning" title="You reported a gap">
          {view.gapNote}
        </Banner>
      ) : null}
      {view.decision === 'Accepted' ? (
        <Banner appearance="success">Thank you. You confirmed this delivery.</Banner>
      ) : null}

      {view.canDecide ? (
        gapOpen ? (
          <div className="stack-sm">
            <Field
              id="gap-note"
              label="What is missing?"
              required
              help="Tell the supplier what you expected and did not receive."
              error={noteError}
            >
              <textarea
                id="gap-note"
                className="textarea"
                rows={4}
                value={note}
                maxLength={1000}
                aria-invalid={noteError !== null}
                onChange={(e) => {
                  setNote(valueOf(e));
                }}
              />
            </Field>
            <div className="row">
              <Btn
                kind="primary"
                disabled={busy || note.trim().length < MIN_NOTE}
                onClick={() => void decide('reportGap')}
              >
                Send gap report
              </Btn>
              <Btn
                disabled={busy}
                onClick={() => {
                  setGapOpen(false);
                }}
              >
                Cancel
              </Btn>
            </div>
          </div>
        ) : (
          <div className="row">
            <Btn kind="primary" disabled={busy} onClick={() => void decide('confirmDelivery')}>
              Confirm delivery
            </Btn>
            <Btn
              disabled={busy}
              onClick={() => {
                setGapOpen(true);
              }}
            >
              Report a gap
            </Btn>
          </div>
        )
      ) : null}
    </div>
  );
}
