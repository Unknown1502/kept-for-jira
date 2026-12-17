import { Component } from 'react';
import type { ReactNode } from 'react';

import { FatalPanel } from './FatalPanel';
import type { Failure } from './diagnostics';
import { report } from './report';

interface Props {
  readonly children: ReactNode;
  readonly environment: string;
}

interface State {
  /** Set the moment a child throws, so the failed children are not rendered a second time. */
  readonly crashed: boolean;
  readonly failure: Failure | null;
}

/**
 * Catches an error thrown while a screen renders, so one broken component shows a Kept error state
 * (with retry, reload and a reference) instead of a blank page. It covers rendering only: a script
 * that never loads, or an error in an event handler or a promise, never reaches a boundary; those
 * are captured by `runtime-errors.ts`. Only the error's name and sanitised message are kept; the
 * component stack is never displayed.
 */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { crashed: false, failure: null };

  static getDerivedStateFromError(): Partial<State> {
    return { crashed: true };
  }

  override componentDidCatch(error: unknown): void {
    const name = error instanceof Error ? error.name : 'Error';
    const message = error instanceof Error ? error.message : '';
    this.setState({
      failure: report({
        step: 'render',
        category: 'render',
        resolver: null,
        code: name.slice(0, 40),
        message: message === '' ? 'A screen failed to draw.' : message,
        retryable: true,
        durationMs: null,
      }),
    });
  }

  private readonly retry = (): void => {
    this.setState({ crashed: false, failure: null });
  };

  override render(): ReactNode {
    const { crashed, failure } = this.state;
    if (!crashed) return this.props.children;
    // The report is made in componentDidCatch, right after this first render of the crashed state.
    if (failure === null) return null;
    return (
      <FatalPanel
        title="This screen could not be shown"
        failure={failure}
        environment={this.props.environment}
        onRetry={this.retry}
      />
    );
  }
}
