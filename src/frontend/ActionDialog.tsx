import { useState } from 'react';
import type { ReactNode } from 'react';

import { callApi } from './api';
import { Btn, Dialog, ErrorBanner, Field, valueOf } from './ui';
import {
  READY_REASON_MIN,
  readyProblem,
  renegotiateProblems,
  WAIVER_REASON_MIN,
  waiverProblem,
} from './view-model';

export type ActionKind = 'renegotiate' | 'waive' | 'ready';

interface Props {
  readonly kind: ActionKind;
  readonly id: string;
  readonly reference: string;
  /** The row version the user last saw: a stale write is refused by the server. */
  readonly rowVersion: number;
  /** The current contract date (ISO) the new date is compared with. */
  readonly dueDate: string;
  /** The same date as the screen words it ("Jan 31, 2027"). */
  readonly contractDateLabel: string;
  readonly onClose: () => void;
  /** Called once the server accepted the change, with the sentence to tell the user. */
  readonly onDone: (message: string) => void;
}

/**
 * Renegotiate and waive, as one dialog used by the detail page and the Proof Inspector. The
 * platform's `<dialog>` owns focus; this only decides what is asked and sends it. Who may do this
 * is decided by the server on every call.
 */
export function ActionDialog({
  kind,
  id,
  reference,
  rowVersion,
  dueDate,
  contractDateLabel,
  onClose,
  onDone,
}: Props): ReactNode {
  const [newDate, setNewDate] = useState('');
  const [reason, setReason] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);

  const problems =
    kind === 'renegotiate'
      ? renegotiateProblems(newDate, dueDate, reason)
      : { date: null, reason: kind === 'ready' ? readyProblem(reason) : waiverProblem(reason) };

  const submit = async (): Promise<void> => {
    setShowErrors(true);
    if (problems.date !== null || problems.reason !== null) return;
    setBusy(true);
    setError(null);
    const r =
      kind === 'ready'
        ? await callApi<unknown>('markReadyForReacceptance', { id, reason: reason.trim() })
        : kind === 'waive'
          ? await callApi<unknown>('waiveCommitment', {
              id,
              expectedRowVersion: rowVersion,
              reason: reason.trim(),
            })
          : await callApi<unknown>('renegotiateCommitment', {
              id,
              expectedRowVersion: rowVersion,
              newDueDate: newDate,
              reason: reason.trim(),
            });
    setBusy(false);
    if (r.ok) {
      onDone(
        kind === 'ready'
          ? 'Marked ready. Kept asks the customer again once Jira shows the work Done.'
          : kind === 'waive'
            ? 'Commitment waived.'
            : 'Contract date renegotiated. The original date stays in the timeline.',
      );
    } else {
      setError(r.error);
    }
  };

  return (
    <Dialog
      title={
        kind === 'renegotiate'
          ? 'Renegotiate the contract date'
          : kind === 'ready'
            ? `Mark ${reference} ready for re-acceptance?`
            : `Record waiver for ${reference}?`
      }
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Go back</Btn>
          <Btn
            kind={kind === 'waive' ? 'danger' : 'primary'}
            disabled={busy}
            onClick={() => void submit()}
          >
            {kind === 'renegotiate'
              ? 'Save new date'
              : kind === 'ready'
                ? 'Mark ready'
                : 'Record waiver'}
          </Btn>
        </>
      }
    >
      <div className="stack">
        {kind === 'renegotiate' ? (
          <Field
            id="newDate"
            label={`New contract date (now ${contractDateLabel}; it stays in the timeline)`}
            error={showErrors ? problems.date : null}
          >
            <input
              id="newDate"
              type="date"
              className="input"
              value={newDate}
              aria-invalid={showErrors && problems.date !== null}
              onChange={(e) => {
                setNewDate(valueOf(e));
              }}
            />
          </Field>
        ) : kind === 'ready' ? (
          <p>
            The customer reported a gap. Marking this ready tells Kept the gap is fixed: it asks the
            customer again as soon as Jira shows the linked work Done. It does not mark anything
            delivered or fulfilled, and it is recorded in the timeline with your name.
          </p>
        ) : (
          <p>
            Waiving keeps the commitment and its timeline but stops tracking it. This cannot be
            undone.
          </p>
        )}
        <Field
          id="reason"
          label={kind === 'ready' ? 'What was fixed (required)' : 'Reason (required)'}
          error={showErrors ? problems.reason : null}
          {...(kind === 'waive'
            ? { help: `At least ${String(WAIVER_REASON_MIN)} characters.` }
            : kind === 'ready'
              ? { help: `At least ${String(READY_REASON_MIN)} characters.` }
              : {})}
        >
          <input
            id="reason"
            className="input"
            value={reason}
            aria-invalid={showErrors && problems.reason !== null}
            onChange={(e) => {
              setReason(valueOf(e));
            }}
          />
        </Field>
        {error !== null ? <ErrorBanner error={error} /> : null}
      </div>
    </Dialog>
  );
}
