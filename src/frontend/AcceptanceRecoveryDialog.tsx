import { useState } from 'react';
import type { ReactNode } from 'react';

import { callApi } from './api';
import { Btn, Dialog, ErrorBanner, Field, valueOf } from './ui';
import { recoveryProblems } from './view-model';
import type { RecoveryChoice } from './view-model';

interface Props {
  /** 'resolve': the outcome is unknown. 'retry': JSM refused the request. */
  readonly mode: 'resolve' | 'retry';
  readonly id: string;
  readonly reference: string;
  readonly onClose: () => void;
  /** Called once the server accepted the decision, with the sentence to tell the user. */
  readonly onDone: (message: string) => void;
}

/**
 * An Editor's decision on a JSM acceptance request Kept could not confirm (ADR 0023). It never sends
 * anything itself: the server verifies a link against Jira, and a new request goes out later through
 * the normal claim. Who may decide is checked by the server on every call.
 */
export function AcceptanceRecoveryDialog({
  mode,
  id,
  reference,
  onClose,
  onDone,
}: Props): ReactNode {
  const [choice, setChoice] = useState<RecoveryChoice>('LINK');
  const [requestKey, setRequestKey] = useState('');
  const [reason, setReason] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);

  const problems = recoveryProblems(mode, choice, requestKey, reason, acknowledged);

  const submit = async (): Promise<void> => {
    setShowErrors(true);
    if (
      problems.requestKey !== null ||
      problems.reason !== null ||
      problems.acknowledged !== null
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    const r =
      mode === 'retry'
        ? await callApi<unknown>('retryRefusedAcceptance', { id, reason: reason.trim() })
        : choice === 'LINK'
          ? await callApi<unknown>('resolveUnknownAcceptance', {
              id,
              action: 'LINK',
              requestKey: requestKey.trim(),
              reason: reason.trim(),
            })
          : await callApi<unknown>('resolveUnknownAcceptance', {
              id,
              action: 'RAISE_NEW',
              reason: reason.trim(),
              acknowledgeDuplicateRisk: true,
            });
    setBusy(false);
    if (r.ok) {
      onDone(
        mode === 'retry'
          ? 'Retry recorded. Kept raises the request again on its next check.'
          : choice === 'LINK'
            ? 'Request linked. The customer can now answer it.'
            : 'New request authorised. Kept raises it on its next check.',
      );
    } else {
      setError(r.error);
    }
  };

  return (
    <Dialog
      title={
        mode === 'retry'
          ? `Retry the acceptance request for ${reference}?`
          : `Resolve the acceptance request for ${reference}`
      }
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Go back</Btn>
          <Btn kind="primary" disabled={busy} onClick={() => void submit()}>
            {mode === 'retry'
              ? 'Retry request'
              : choice === 'LINK'
                ? 'Link request'
                : 'Raise a new request'}
          </Btn>
        </>
      }
    >
      <div className="stack">
        {mode === 'retry' ? (
          <p>
            Jira Service Management refused the request, so none was created. Check that the service
            desk, the request type and the customer contact are set up, then retry. Kept raises one
            request on its next check. Your decision is recorded in the timeline with your name.
          </p>
        ) : (
          <>
            <p>
              Kept could not confirm whether this request was created and sends nothing more by
              itself. Search the service desk first. Your decision is recorded in the timeline with
              your name.
            </p>
            <fieldset className="stack-sm">
              <legend>What did you find?</legend>
              <label className="row" htmlFor="recovery-link" style={{ gap: 8 }}>
                <input
                  id="recovery-link"
                  type="radio"
                  name="recovery-choice"
                  checked={choice === 'LINK'}
                  onChange={() => {
                    setChoice('LINK');
                  }}
                />
                The request exists. Link it.
              </label>
              <label className="row" htmlFor="recovery-new" style={{ gap: 8 }}>
                <input
                  id="recovery-new"
                  type="radio"
                  name="recovery-choice"
                  checked={choice === 'RAISE_NEW'}
                  onChange={() => {
                    setChoice('RAISE_NEW');
                  }}
                />
                No request exists. Raise a new one.
              </label>
            </fieldset>
            {choice === 'LINK' ? (
              <Field
                id="requestKey"
                label="Request key"
                help="Kept reads the request from Jira and links it only if it carries this request's marker."
                error={showErrors ? problems.requestKey : null}
              >
                <input
                  id="requestKey"
                  className="input"
                  value={requestKey}
                  autoComplete="off"
                  aria-invalid={showErrors && problems.requestKey !== null}
                  onChange={(e) => {
                    setRequestKey(valueOf(e));
                  }}
                />
              </Field>
            ) : (
              <div className="stack-sm">
                <p>
                  A new request is allowed only after at least 15 minutes without an answer, and
                  only if a fresh search finds no request carrying the marker.
                </p>
                <label className="row" htmlFor="recovery-ack" style={{ gap: 8 }}>
                  <input
                    id="recovery-ack"
                    type="checkbox"
                    checked={acknowledged}
                    aria-invalid={showErrors && problems.acknowledged !== null}
                    onChange={(e) => {
                      setAcknowledged(e.target.checked);
                    }}
                  />
                  I understand the customer may receive a duplicate request.
                </label>
                {showErrors && problems.acknowledged !== null ? (
                  <span className="err" role="alert">
                    {problems.acknowledged}
                  </span>
                ) : null}
              </div>
            )}
          </>
        )}
        <Field
          id="recovery-reason"
          label="What you checked (required)"
          help="At least 15 characters."
          error={showErrors ? problems.reason : null}
        >
          <input
            id="recovery-reason"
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
