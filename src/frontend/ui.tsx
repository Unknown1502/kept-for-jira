import { router } from '@forge/bridge';
import { useEffect, useRef } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';

import type { SlackText } from '../application/presentation/format';
import type { ArrCell } from '../application/presentation/portfolio';
import type { RiskDisplay } from '../application/presentation/status';
import type { Failure } from './diagnostics';
import { errorMessage } from './view-model';

/**
 * Small, framework-free building blocks shared by every screen. Nothing here decides a status,
 * a date or a permission: each takes what the server sent and words or draws it.
 */

type BtnKind = 'default' | 'primary' | 'subtle' | 'danger' | 'link';

export function Btn({
  kind = 'default',
  pressed,
  className,
  type = 'button',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: BtnKind; pressed?: boolean }): ReactNode {
  return (
    <button
      type={type}
      className={`btn ${kind === 'default' ? '' : kind} ${className ?? ''}`.trim()}
      {...(pressed === undefined ? {} : { 'aria-pressed': pressed })}
      {...rest}
    />
  );
}

const GLYPH: Readonly<Record<string, string>> = {
  ON_TRACK: '✓',
  WATCH: '◔',
  AT_RISK: '▲',
  BREACHED: '✕',
  UNPLANNED: '+',
  UNKNOWN: '?',
  DELIVERED: '✓',
};

/** Forecast risk: glyph + word + colour. The word is always there, so colour is never alone. */
export function RiskPill({ display }: { display: RiskDisplay }): ReactNode {
  return (
    <span className={`pill risk-${display.status}`}>
      <span aria-hidden="true">{GLYPH[display.status] ?? '?'}</span>
      {display.label}
    </span>
  );
}

/** A raw evaluation status (simulation results) through the one status mapping. */
export function Pill({
  tone = 'neutral',
  children,
}: {
  tone?: 'neutral' | 'info';
  children: ReactNode;
}): ReactNode {
  return <span className={`pill ${tone}`}>{children}</span>;
}

/** The slack figure in the server's wording and tone, never re-derived. */
export function SlackValue({ slack, words }: { slack: SlackText; words?: boolean }): ReactNode {
  return (
    <span className="stack-sm" style={{ gap: 0 }}>
      <span className={`strong tone-${slack.tone}`}>{slack.figure}</span>
      {words === true ? <span className="muted sm">{slack.words}</span> : null}
    </span>
  );
}

/** ARR as the server sent it: an amount, "Not in source", "Not set" or "Restricted". */
export function ArrValue({ cell }: { cell: ArrCell }): ReactNode {
  return <span className={cell.kind === 'value' ? '' : 'muted'}>{cell.text}</span>;
}

/** A Jira key as a link. Inside Jira the bridge navigates the whole page (not just this frame). */
export function JiraLink({ issueKey }: { issueKey: string }): ReactNode {
  const href = `/browse/${encodeURIComponent(issueKey)}`;
  return (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault();
        void router.navigate(href).catch(() => {
          // Outside Jira (local preview) there is nowhere to go; the link is inert there.
        });
      }}
    >
      {issueKey}
    </a>
  );
}

export function Spinner({ label }: { label: string }): ReactNode {
  return <span className="spinner" role="img" aria-label={label} />;
}

export function Loading({ label }: { label: string }): ReactNode {
  return (
    <div className="row" role="status">
      <Spinner label="" />
      <span>{label}</span>
    </div>
  );
}

export function Banner({
  appearance,
  title,
  children,
  live,
}: {
  appearance: 'warning' | 'error' | 'success' | 'info';
  title?: string;
  children: ReactNode;
  live?: boolean;
}): ReactNode {
  return (
    <div
      className={`banner ${appearance}`}
      role={live === false ? undefined : appearance === 'error' ? 'alert' : 'status'}
    >
      {title === undefined ? null : <h3>{title}</h3>}
      <div>{children}</div>
    </div>
  );
}

export function ErrorBanner({
  error,
  onRetry,
  deniedHint,
}: {
  error: { code: string; message: string; failure?: Failure };
  onRetry?: () => void;
  /** Said under the generic text when the server refused: who can use this screen, and what to do. */
  deniedHint?: string;
}): ReactNode {
  const denied = error.code === 'FORBIDDEN';
  return (
    <Banner
      appearance={denied ? 'warning' : 'error'}
      title={denied ? 'Permission needed' : 'Something went wrong'}
    >
      <div className="stack-sm">
        <span>{errorMessage(error)}</span>
        {denied && deniedHint !== undefined ? <span>{deniedHint}</span> : null}
        {error.failure === undefined ? null : (
          <span className="muted sm">Reference {error.failure.reference}</span>
        )}
        {onRetry !== undefined && !denied ? (
          <div>
            <Btn onClick={onRetry}>Try again</Btn>
          </div>
        ) : null}
      </div>
    </Banner>
  );
}

export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
}): ReactNode {
  return (
    <header className="row-between">
      <div className="stack-sm" style={{ gap: 2 }}>
        <h1>{title}</h1>
        {subtitle === undefined ? null : <p className="sub">{subtitle}</p>}
      </div>
      {actions === undefined ? null : <div className="row">{actions}</div>}
    </header>
  );
}

/** A quiet bordered group of related fields: title, one-line purpose, the fields. */
export function FormSection({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children: ReactNode;
}): ReactNode {
  return (
    <section className="card">
      <div className="card-h">
        <div className="stack-sm" style={{ gap: 0 }}>
          <h2>{title}</h2>
          {note === undefined ? null : <p className="muted sm">{note}</p>}
        </div>
      </div>
      <div className="card-b">
        <div className="stack">{children}</div>
      </div>
    </section>
  );
}

export function Field({
  id,
  label,
  required,
  help,
  error,
  children,
}: {
  id: string;
  label: string;
  required?: boolean;
  help?: string;
  error?: string | null | undefined;
  children: ReactNode;
}): ReactNode {
  return (
    <div className="field">
      <label htmlFor={id}>
        {label}
        {required === true ? (
          <span className="req" aria-hidden="true">
            {' '}
            *
          </span>
        ) : null}
      </label>
      {children}
      {error !== undefined && error !== null && error.length > 0 ? (
        <span className="err" id={`${id}-err`} role="alert">
          {error}
        </span>
      ) : help === undefined ? null : (
        <span className="help" id={`${id}-help`}>
          {help}
        </span>
      )}
    </div>
  );
}

/**
 * A modal dialog on the platform's own `<dialog>`: focus moves in, stays inside, Escape closes
 * and focus returns to the control that opened it. Backdrop clicks do not close it (a stray click
 * must not discard typed text).
 */
export function Dialog({
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}): ReactNode {
  const ref = useRef<HTMLDialogElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const d = ref.current;
    if (d === null) return;
    if (!d.open) d.showModal();
    const handle = (): void => {
      closeRef.current();
    };
    d.addEventListener('close', handle);
    return () => {
      d.removeEventListener('close', handle);
      if (d.open) d.close();
    };
  }, []);
  return (
    <dialog ref={ref} className={`dlg${wide === true ? ' wide' : ''}`} aria-label={title}>
      <div className="dlg-h">
        <h2>{title}</h2>
        <Btn
          kind="subtle"
          aria-label="Close"
          onClick={() => {
            ref.current?.close();
          }}
        >
          ✕
        </Btn>
      </div>
      <div className="dlg-b">{children}</div>
      {footer === undefined ? null : <div className="dlg-f">{footer}</div>}
    </dialog>
  );
}

/** The typed text of an input/textarea change event. */
export function valueOf(e: { target: { value: string } }): string {
  return e.target.value;
}
