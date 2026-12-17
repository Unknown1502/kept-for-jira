import type { ReactNode } from 'react';

import type { SetupStatus, SetupTarget } from '../application/setup-status';
import { callApi } from './api';
import {
  nextStep,
  SETUP_ACTION_LABEL,
  SETUP_STATE_GLYPH,
  SETUP_STATE_LABEL,
  setupHeadline,
} from './setup-view';
import { Btn } from './ui';
import { useRemote } from './use-remote';

interface Props {
  /** Bump to re-read the evidence, for example after the ledger itself changed. */
  readonly refreshKey: string;
  readonly onAct: (target: SetupTarget) => void;
}

/**
 * The first-time checklist. It reads the backend's evidence on every load, so a step is shown as
 * done only when it is. It disappears once everything the person can see is complete, and it is
 * silent if it cannot load: setup help must never get in the way of the ledger.
 */
export function SetupGuide({ refreshKey, onAct }: Props): ReactNode {
  const remote = useRemote<SetupStatus>(() => callApi<SetupStatus>('getSetupStatus'), refreshKey);
  const status = remote.data;
  if (status === null || status.complete) return null;
  const next = nextStep(status);

  return (
    <details
      className="setup"
      open={status.steps.every((s) => s.state === 'NOT_STARTED' || s.state === 'UNAVAILABLE')}
    >
      <summary>
        <strong>Get started with Kept</strong>
        <span className="muted sm">{` ${setupHeadline(status)}`}</span>
        {next !== null ? <span className="muted sm">{` · Next: ${next.title}`}</span> : null}
      </summary>
      <ol className="setup-steps">
        {status.steps.map((s) => (
          <li key={s.key} className={`setup-step setup-${s.state}`}>
            <div className="setup-line">
              <span className="setup-state">
                <span aria-hidden="true">{SETUP_STATE_GLYPH[s.state]}</span>
                {` ${SETUP_STATE_LABEL[s.state]}`}
              </span>
              <strong>{s.title}</strong>
            </div>
            <p className="muted sm">{s.evidence}</p>
            {s.note !== null ? <p className="muted sm">{s.note}</p> : null}
            {s.target !== null && s.state !== 'COMPLETED' ? (
              <Btn
                onClick={() => {
                  if (s.target !== null) onAct(s.target);
                }}
              >
                {SETUP_ACTION_LABEL[s.target]}
              </Btn>
            ) : null}
          </li>
        ))}
      </ol>
      {status.truncated ? (
        <p className="muted sm">Counts above cover the first commitments only.</p>
      ) : null}
    </details>
  );
}
