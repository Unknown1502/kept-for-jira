/**
 * LOCAL PREVIEW ONLY. A small DOM look-alike of the UI Kit components the Kept frontend uses, so the
 * real `src/frontend/*` code can be viewed in a browser. It is NOT Forge and does not reproduce
 * Atlassian's exact rendering, spacing, accessibility or behaviour.
 */
import { useEffect, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';

const px = (token: unknown): number => {
  const n = typeof token === 'string' ? Number(token.replace('space.', '')) : NaN;
  return Number.isFinite(n) ? Math.round(n * 0.08) : 0;
};

type Kids = { children?: ReactNode };

export function Box({ children }: Kids): ReactNode {
  return <div>{children}</div>;
}

export function Stack({ children, space }: Kids & { space?: string }): ReactNode {
  return <div style={{ display: 'flex', flexDirection: 'column', gap: px(space) }}>{children}</div>;
}

export function Inline({
  children,
  space,
  alignBlock,
  spread,
}: Kids & { space?: string; alignBlock?: string; spread?: string }): ReactNode {
  const align: Record<string, string> = { center: 'center', end: 'flex-end', start: 'flex-start' };
  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: px(space),
        alignItems: align[alignBlock ?? ''] ?? 'flex-start',
        justifyContent: spread === 'space-between' ? 'space-between' : 'flex-start',
      }}
    >
      {children}
    </div>
  );
}

export function Text({ children, weight }: Kids & { weight?: string }): ReactNode {
  return <span style={{ fontWeight: weight === 'bold' ? 600 : 400 }}>{children}</span>;
}

export function Heading({ children, size }: Kids & { size?: string }): ReactNode {
  const fs: Record<string, number> = { large: 24, medium: 18, small: 15 };
  return <div style={{ fontWeight: 600, fontSize: fs[size ?? 'medium'] ?? 18 }}>{children}</div>;
}

export function Button({
  children,
  onClick,
  appearance,
  isDisabled,
}: Kids & { onClick?: () => void; appearance?: string; isDisabled?: boolean }): ReactNode {
  const primary = appearance === 'primary';
  const danger = appearance === 'danger';
  return (
    <button
      disabled={isDisabled === true}
      onClick={onClick}
      style={{
        padding: '6px 12px',
        borderRadius: 3,
        border: primary || danger ? 'none' : '1px solid #c1c7d0',
        background: primary ? '#0c66e4' : danger ? '#c9372c' : '#f1f2f4',
        color: primary || danger ? '#fff' : '#172b4d',
        fontWeight: 500,
        cursor: isDisabled === true ? 'not-allowed' : 'pointer',
        opacity: isDisabled === true ? 0.5 : 1,
      }}
    >
      {children}
    </button>
  );
}

export function ButtonGroup({ children }: Kids): ReactNode {
  return <div style={{ display: 'flex', gap: 8 }}>{children}</div>;
}

const inputStyle: CSSProperties = {
  padding: '6px 8px',
  border: '1px solid #8590a2',
  borderRadius: 3,
  font: 'inherit',
  minWidth: 220,
};

interface FieldProps {
  id?: string;
  name?: string;
  value?: string;
  defaultValue?: string;
  placeholder?: string;
  onChange?: (e: unknown) => void;
}

export function Textfield({
  id,
  name,
  value,
  defaultValue,
  placeholder,
  onChange,
}: FieldProps): ReactNode {
  return (
    <input
      id={id}
      name={name}
      placeholder={placeholder}
      style={inputStyle}
      {...(value === undefined ? { defaultValue } : { value })}
      onChange={(e) => onChange?.(e)}
    />
  );
}

export function TextArea({ id, name, value, defaultValue, onChange }: FieldProps): ReactNode {
  return (
    <textarea
      id={id}
      name={name}
      rows={3}
      style={{ ...inputStyle, width: '100%' }}
      {...(value === undefined ? { defaultValue } : { value })}
      onChange={(e) => onChange?.(e)}
    />
  );
}

export function DatePicker({
  id,
  defaultValue,
  onChange,
}: {
  id?: string;
  defaultValue?: string;
  onChange?: (v: string) => void;
}): ReactNode {
  return (
    <input
      id={id}
      type="date"
      defaultValue={defaultValue}
      style={inputStyle}
      onChange={(e) => onChange?.(e.target.value)}
    />
  );
}

export function UserPicker({
  name,
  defaultValue,
  onChange,
}: {
  label?: string;
  name?: string;
  defaultValue?: string;
  onChange?: (u: { id: string } | null) => void;
}): ReactNode {
  return (
    <input
      name={name}
      placeholder="Jira account id (preview)"
      style={inputStyle}
      defaultValue={defaultValue}
      onChange={(e) => onChange?.(e.target.value === '' ? null : { id: e.target.value })}
    />
  );
}

export function Select({
  inputId,
  options,
  defaultValue,
  onChange,
}: {
  inputId?: string;
  options: readonly { label: string; value: string }[];
  defaultValue?: { value: string };
  onChange?: (o: { label: string; value: string } | null) => void;
}): ReactNode {
  return (
    <select
      id={inputId}
      defaultValue={defaultValue?.value}
      style={{ ...inputStyle, minWidth: 160 }}
      onChange={(e) => onChange?.(options.find((o) => o.value === e.target.value) ?? null)}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Range({
  name,
  min,
  max,
  step,
  defaultValue,
  onChange,
}: {
  name?: string;
  min?: number;
  max?: number;
  step?: number;
  defaultValue?: number;
  onChange?: (v: number) => void;
}): ReactNode {
  return (
    <input
      name={name}
      type="range"
      min={min}
      max={max}
      step={step}
      defaultValue={defaultValue}
      style={{ width: 320 }}
      onChange={(e) => onChange?.(Number(e.target.value))}
    />
  );
}

export function Label({ children, labelFor }: Kids & { labelFor?: string }): ReactNode {
  return (
    <label htmlFor={labelFor} style={{ fontWeight: 600, fontSize: 12, color: '#44546f' }}>
      {children}
    </label>
  );
}

export function RequiredAsterisk(): ReactNode {
  return <span style={{ color: '#c9372c' }}> *</span>;
}

export function ErrorMessage({ children }: Kids): ReactNode {
  return <div style={{ color: '#c9372c', fontSize: 12 }}>{children}</div>;
}

export function HelperMessage({ children }: Kids): ReactNode {
  return <div style={{ color: '#626f86', fontSize: 12 }}>{children}</div>;
}

const LOZENGE: Record<string, [string, string]> = {
  success: ['#dcfff1', '#216e4e'],
  inprogress: ['#cfe1fd', '#0055cc'],
  moved: ['#fff7d6', '#946f00'],
  removed: ['#ffd5d2', '#ae2e24'],
  new: ['#e9d8fd', '#5e4db2'],
  default: ['#dcdfe4', '#44546f'],
};

export function Lozenge({ children, appearance }: Kids & { appearance?: string }): ReactNode {
  const [bg, fg] = LOZENGE[appearance ?? 'default'] ?? LOZENGE['default']!;
  return (
    <span
      style={{
        background: bg,
        color: fg,
        borderRadius: 3,
        padding: '1px 6px',
        fontSize: 11,
        fontWeight: 700,
        textTransform: 'uppercase',
        whiteSpace: 'nowrap',
      }}
    >
      {children}
    </span>
  );
}

export function Spinner({ label }: { size?: string; label?: string }): ReactNode {
  return (
    <span
      role="status"
      aria-label={label}
      style={{
        width: 16,
        height: 16,
        border: '2px solid #c1c7d0',
        borderTopColor: '#0c66e4',
        borderRadius: '50%',
        display: 'inline-block',
        animation: 'spin 0.8s linear infinite',
      }}
    />
  );
}

const MESSAGE: Record<string, [string, string]> = {
  warning: ['#fff7d6', '#e2b203'],
  error: ['#ffeceb', '#c9372c'],
  confirmation: ['#dcfff1', '#22a06b'],
  success: ['#dcfff1', '#22a06b'],
  discovery: ['#f8eefe', '#a54fd1'],
  information: ['#e9f2ff', '#1d7afc'],
};

export function SectionMessage({
  children,
  title,
  appearance,
}: Kids & { title?: string; appearance?: string }): ReactNode {
  const [bg, bar] = MESSAGE[appearance ?? 'information'] ?? MESSAGE['information']!;
  return (
    <div style={{ background: bg, borderLeft: `4px solid ${bar}`, padding: 12, borderRadius: 3 }}>
      {title === undefined ? null : <div style={{ fontWeight: 700, marginBottom: 4 }}>{title}</div>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>{children}</div>
    </div>
  );
}

export function EmptyState({
  header,
  description,
}: {
  header?: string;
  description?: string;
}): ReactNode {
  return (
    <div style={{ textAlign: 'center', padding: 32, color: '#44546f' }}>
      <div style={{ fontWeight: 600, fontSize: 18 }}>{header}</div>
      <div>{description}</div>
    </div>
  );
}

interface Cell {
  key: string;
  content?: ReactNode;
}

export function DynamicTable({
  head,
  rows,
}: {
  head?: { cells: Cell[] };
  rows?: { key?: string; cells: Cell[] }[];
}): ReactNode {
  return (
    <table style={{ borderCollapse: 'collapse', width: '100%' }}>
      <thead>
        <tr>
          {head?.cells.map((c) => (
            <th
              key={c.key}
              style={{
                textAlign: 'left',
                padding: '6px 8px',
                borderBottom: '2px solid #dcdfe4',
                fontSize: 12,
                color: '#44546f',
              }}
            >
              {c.content}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows?.map((r, i) => (
          <tr key={r.key ?? i}>
            {r.cells.map((c) => (
              <td
                key={c.key}
                style={{ padding: '8px', borderBottom: '1px solid #dcdfe4', verticalAlign: 'top' }}
              >
                {c.content}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const NAMES: Record<string, string> = {
  'acct-owner-1': 'Olivia Owner',
  'acct-owner-acme': 'Acme owner',
  'acct-owner-globex': 'Globex owner',
  'acct-editor-1': 'Eddie Editor',
  'acct-admin-1': 'Ada Admin',
  'acct-viewer-1': 'Vic Viewer',
  'system:kept': 'Kept (system)',
};

export function User({ accountId }: { accountId: string }): ReactNode {
  return <span>{NAMES[accountId] ?? accountId}</span>;
}

export function Modal({ children, onClose }: Kids & { onClose?: () => void }): ReactNode {
  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(9,30,66,.5)',
        display: 'grid',
        placeItems: 'center',
        zIndex: 10,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ background: '#fff', borderRadius: 4, padding: 24, width: 520, maxWidth: '90vw' }}
      >
        {children}
      </div>
    </div>
  );
}
export const ModalHeader = ({ children }: Kids): ReactNode => (
  <div style={{ marginBottom: 12 }}>{children}</div>
);
export const ModalTitle = ({ children }: Kids): ReactNode => (
  <div style={{ fontWeight: 600, fontSize: 20 }}>{children}</div>
);
export const ModalBody = ({ children }: Kids): ReactNode => (
  <div style={{ marginBottom: 16 }}>{children}</div>
);
export const ModalFooter = ({ children }: Kids): ReactNode => (
  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>{children}</div>
);

interface PreviewContext {
  extension: { type: string; issue?: { id: string; key: string } };
}

declare global {
  interface Window {
    __keptPreviewContext?: PreviewContext;
  }
}

/** Like Forge, the context is `undefined` while "loading" (here: a short delay). */
export function useProductContext(): PreviewContext | undefined {
  const [ctx, setCtx] = useState<PreviewContext | undefined>(undefined);
  useEffect(() => {
    const t = setTimeout(
      () => setCtx(window.__keptPreviewContext ?? { extension: { type: 'jira:globalPage' } }),
      400,
    );
    return () => clearTimeout(t);
  }, []);
  return ctx;
}

const ForgeReconciler = {
  render(): void {
    /* the preview mounts components itself */
  },
};
export default ForgeReconciler;
