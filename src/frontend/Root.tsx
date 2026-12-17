import { view } from '@forge/bridge';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { App } from './App';
import { callApi } from './api';
import { ErrorBoundary } from './ErrorBoundary';
import { FatalPanel } from './FatalPanel';
import { IssuePanel } from './IssuePanel';
import { PortalAcceptance } from './PortalAcceptance';
import { report } from './report';
import { FRESH, STARTUP_STEPS, runStartup } from './startup';
import type { Me, Progress, StartupResult, StartupStep } from './startup';
import { Loading } from './ui';

type View =
  | { readonly kind: 'loading'; readonly step: StartupStep }
  | { readonly kind: 'ready'; readonly result: Extract<StartupResult, { ok: true }> }
  | { readonly kind: 'failed'; readonly result: Extract<StartupResult, { ok: false }> };

/**
 * One bundle serves every Kept module; start-up decides which screen to show and shows each step
 * while it runs. A failed step is shown as an error with a retry that resumes at that step (steps
 * that worked are not repeated). The screens themselves load their own data and show their own
 * loading and error states.
 */
export function Root(): ReactNode {
  const [shown, setShown] = useState<View>({ kind: 'loading', step: 'context' });
  const progress = useRef<Progress>(FRESH);
  const running = useRef(false);

  const start = useCallback((): void => {
    // One run at a time: a second effect pass or a double click must not repeat a step.
    if (running.current) return;
    running.current = true;
    void runStartup(
      {
        getContext: () => view.getContext(),
        whoAmI: () => callApi<Me>('whoAmI'),
        report,
      },
      progress.current,
      (step) => {
        setShown({ kind: 'loading', step });
      },
    )
      .then((result) => {
        progress.current = result.progress;
        setShown(result.ok ? { kind: 'ready', result } : { kind: 'failed', result });
      })
      .finally(() => {
        running.current = false;
      });
  }, []);

  useEffect(() => {
    start();
  }, [start]);

  if (shown.kind === 'loading') return <Boot step={shown.step} />;
  if (shown.kind === 'failed') {
    return (
      <FatalPanel
        title="Kept could not start"
        failure={shown.result.failure}
        environment={progress.current.context?.environment ?? 'unknown'}
        onRetry={() => {
          setShown({ kind: 'loading', step: shown.result.step });
          start();
        }}
      />
    );
  }
  const { surface, me, environment } = shown.result;
  return (
    <ErrorBoundary environment={environment}>
      {surface === 'panel' ? (
        <IssuePanel />
      ) : surface === 'portal' ? (
        <PortalAcceptance />
      ) : me !== null ? (
        <App me={me} />
      ) : null}
    </ErrorBoundary>
  );
}

/** Start-up progress: the steps, the one running now and the ones already done. */
function Boot({ step }: { step: StartupStep }): ReactNode {
  const current = STARTUP_STEPS.findIndex((s) => s.step === step);
  return (
    <div className="page">
      <div className="stack-sm" aria-live="polite">
        <Loading label={STARTUP_STEPS[current]?.label ?? 'Loading Kept'} />
        <ol className="boot-steps muted sm">
          {STARTUP_STEPS.map((s, i) => (
            <li key={s.step} aria-current={i === current ? 'step' : undefined}>
              {i < current ? 'Done: ' : i === current ? 'Now: ' : 'Next: '}
              {s.label}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
