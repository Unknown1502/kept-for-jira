import { useState } from 'react';
import type { ReactNode } from 'react';

import { APP_VERSION } from './build-info';
import { formatDiagnostics, userMessage } from './diagnostics';
import type { Failure, FailureStep } from './diagnostics';
import { diagnosticsLog } from './report';
import { Btn } from './ui';

const STEP_LABEL: Readonly<Record<FailureStep, string>> = {
  boot: 'Starting Kept',
  theme: 'Applying the Jira theme',
  context: 'Connecting to Jira',
  user: 'Checking your access',
  data: 'Loading data',
  render: 'Drawing the screen',
  runtime: 'Running Kept',
};

/**
 * The error state of the whole app: what failed, what to do, and a reference to quote. Technical
 * details are folded away and contain only the safe fields of a `Failure`. The copy button puts
 * the same safe text on the clipboard; where the page may not write to the clipboard (a sandboxed
 * iframe), the text is shown selected for manual copying instead.
 */
export function FatalPanel({
  title,
  failure,
  environment,
  onRetry,
}: {
  title: string;
  failure: Failure;
  environment: string;
  onRetry?: () => void;
}): ReactNode {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'manual'>('idle');
  const text = formatDiagnostics(
    diagnosticsLog.recent().length > 0 ? diagnosticsLog.recent() : [failure],
    { version: APP_VERSION, environment },
  );

  const copyDiagnostics = (): void => {
    const write = (navigator as { clipboard?: { writeText?: (t: string) => Promise<void> } })
      .clipboard?.writeText;
    if (write === undefined) {
      setCopy('manual');
      return;
    }
    void write
      .call(navigator.clipboard, text)
      .then(() => {
        setCopy('copied');
      })
      .catch(() => {
        setCopy('manual');
      });
  };

  return (
    <div className="page">
      <div className="banner error fatal" role="alert">
        <h3>{title}</h3>
        <div className="stack-sm">
          <span>{userMessage(failure)}</span>
          <span className="muted sm">
            Reference <strong>{failure.reference}</strong>
          </span>
          <div className="row">
            {onRetry !== undefined && failure.retryable ? (
              <Btn kind="primary" onClick={onRetry}>
                Try again
              </Btn>
            ) : null}
            <Btn
              onClick={() => {
                window.location.reload();
              }}
            >
              Reload Kept
            </Btn>
            <Btn onClick={copyDiagnostics}>Copy diagnostics</Btn>
            <span className="muted sm" role="status">
              {copy === 'copied' ? 'Diagnostics copied.' : ''}
            </span>
          </div>
          {copy === 'manual' ? (
            <label className="stack-sm">
              <span className="muted sm">Copy this text and send it to support.</span>
              <textarea
                readOnly
                rows={8}
                value={text}
                onFocus={(e) => {
                  e.currentTarget.select();
                }}
              />
            </label>
          ) : null}
          <details>
            <summary>Technical details</summary>
            <dl className="kv">
              <dt>Application version</dt>
              <dd>{APP_VERSION}</dd>
              <dt>Environment</dt>
              <dd>{environment}</dd>
              <dt>Failed step</dt>
              <dd>{STEP_LABEL[failure.step]}</dd>
              <dt>Resolver</dt>
              <dd>{failure.resolver ?? 'Not applicable'}</dd>
              <dt>Error code</dt>
              <dd>{failure.code ?? 'None'}</dd>
              <dt>Reference</dt>
              <dd>{failure.reference}</dd>
              <dt>Time (UTC)</dt>
              <dd>{failure.at}</dd>
            </dl>
          </details>
        </div>
      </div>
    </div>
  );
}
