/**
 * LOCAL PREVIEW ONLY. A DOM look-alike of the UI Kit components the Kept frontend uses, so the real
 * `src/frontend/*` code can be viewed in a browser and exercised by component tests. It is NOT
 * Forge and does not reproduce Atlassian's exact rendering, spacing, accessibility or behaviour.
 *
 * What it does model, because the frontend relies on it: `xcss` (token colours, percentage
 * widths, breakpoints, dashed borders), `role`, `Icon`, `Link`, a dialog that traps focus and
 * closes on Escape, and the lozenge tones the status language uses.
 */
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react';

type Kids = { children?: ReactNode };

// ---------------------------------------------------------------------------------------------
// Tokens and xcss
// ---------------------------------------------------------------------------------------------

const px = (token: unknown): number => {
  const n = typeof token === 'string' ? Number(token.replace('space.', '')) : NaN;
  return Number.isFinite(n) ? Math.round(n * 0.08) : 0;
};

/** Approximate ADS light-theme values; the real tokens resolve inside Jira. */
const COLOR: Record<string, string> = {
  'color.text': '#172b4d',
  'color.text.subtle': '#44546f',
  'color.text.subtlest': '#626f86',
  'color.text.danger': '#ae2e24',
  'color.text.warning': '#a54800',
  'color.text.success': '#216e4e',
  'color.icon': '#44546f',
  'color.icon.subtle': '#626f86',
  'color.icon.danger': '#c9372c',
  'color.icon.warning': '#e56910',
  'color.icon.success': '#22a06b',
  'color.icon.accent.yellow': '#b38600',
  'color.border': '#091e4224',
  'color.border.bold': '#7d8998',
  'color.border.selected': '#0c66e4',
  'elevation.surface': '#ffffff',
  'elevation.surface.sunken': '#f7f8f9',
  'color.background.neutral': '#091e420f',
  'color.background.neutral.subtle': 'transparent',
};
const color = (v: unknown): string => {
  if (typeof v === 'string') return COLOR[v] ?? v;
  if (typeof v === 'object' && v !== null && 'light' in v)
    return String((v as { light: string }).light);
  return 'currentColor';
};
const SIZE: Record<string, string> = {
  'border.width': '1px',
  'border.width.selected': '2px',
  'border.width.0': '0',
  'border.radius': '3px',
  'border.radius.100': '4px',
  'border.radius.200': '8px',
};
const SPACE_PROPS = /^(margin|padding)/;
const COLOR_PROPS = /(color|Color)$/;

function cssValue(prop: string, value: unknown): string {
  if (typeof value === 'number') return String(value);
  const v = String(value);
  if (prop === 'backgroundColor' || COLOR_PROPS.test(prop)) return color(v);
  if (SPACE_PROPS.test(prop) && v.startsWith('space.')) return `${String(px(v))}px`;
  if (prop.includes('Width') && SIZE[v] !== undefined) return SIZE[v];
  if (prop.includes('Radius') && SIZE[v] !== undefined) return SIZE[v];
  if (prop === 'boxShadow') return 'none';
  return v;
}

const kebab = (s: string): string => s.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);

function declarations(obj: Record<string, unknown>): string {
  return Object.entries(obj)
    .filter(([k, v]) => !k.startsWith('@') && !k.startsWith(':') && typeof v !== 'object')
    .map(([k, v]) => `${kebab(k)}:${cssValue(k, v)}`)
    .join(';');
}

let sheet: HTMLStyleElement | null = null;
const known = new Map<string, string>();

/** One class per distinct xcss object, with its media queries and pseudo-classes. */
function xcssClass(obj: Record<string, unknown>): string {
  const key = JSON.stringify(obj);
  const hit = known.get(key);
  if (hit !== undefined) return hit;
  const name = `x${String(known.size + 1)}`;
  known.set(key, name);
  let css = `.${name}{${declarations(obj)}}`;
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v !== 'object' || v === null) continue;
    const inner = declarations(v as Record<string, unknown>);
    css += k.startsWith('@') ? `${k}{.${name}{${inner}}}` : `.${name}${k}{${inner}}`;
  }
  if (typeof document !== 'undefined') {
    if (sheet === null) {
      sheet = document.createElement('style');
      sheet.id = 'kept-xcss';
      document.head.appendChild(sheet);
    }
    sheet.appendChild(document.createTextNode(css));
  }
  return name;
}

export type IconProps = { glyph: string; color?: string; label?: string; size?: string };
export const xcss = <T extends Record<string, unknown>>(style: T): T => style;
type Xcss = Record<string, unknown>;

// ---------------------------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------------------------

export function Box({
  children,
  xcss: style,
  role,
  testId,
  padding,
}: Kids & { xcss?: Xcss; role?: string; testId?: string; padding?: string }): ReactNode {
  return (
    <div
      className={style === undefined ? undefined : xcssClass(style)}
      role={role}
      data-testid={testId}
      style={padding === undefined ? undefined : { padding: px(padding) }}
    >
      {children}
    </div>
  );
}

export function Stack({
  children,
  space,
  alignInline,
}: Kids & { space?: string; alignInline?: string }): ReactNode {
  const align: Record<string, string> = { center: 'center', end: 'flex-end', start: 'flex-start' };
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: px(space),
        alignItems: align[alignInline ?? ''] ?? 'stretch',
        minWidth: 0,
      }}
    >
      {children}
    </div>
  );
}

export function Inline({
  children,
  space,
  alignBlock,
  spread,
  shouldWrap,
}: Kids & {
  space?: string;
  alignBlock?: string;
  spread?: string;
  shouldWrap?: boolean;
}): ReactNode {
  const align: Record<string, string> = { center: 'center', end: 'flex-end', start: 'flex-start' };
  return (
    <div
      style={{
        display: 'flex',
        flexWrap: shouldWrap === false ? 'nowrap' : 'wrap',
        gap: px(space),
        alignItems: align[alignBlock ?? ''] ?? 'flex-start',
        justifyContent: spread === 'space-between' ? 'space-between' : 'flex-start',
        minWidth: 0,
      }}
    >
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------------------------

export function Text({
  children,
  weight,
  size,
  color: tone,
  align,
  maxLines,
}: Kids & {
  weight?: string;
  size?: string;
  color?: string;
  align?: string;
  maxLines?: number;
}): ReactNode {
  const style: CSSProperties = {
    fontWeight: weight === 'bold' ? 600 : 400,
    fontSize: size === 'small' ? 12 : size === 'large' ? 16 : 14,
    color: tone === undefined ? undefined : color(tone),
    textAlign: align as CSSProperties['textAlign'],
    overflowWrap: 'anywhere',
  };
  if (maxLines !== undefined) {
    Object.assign(style, {
      display: '-webkit-box',
      WebkitLineClamp: maxLines,
      WebkitBoxOrient: 'vertical',
      overflow: 'hidden',
    });
  }
  return <span style={style}>{children}</span>;
}

export function Heading({ children, size, as }: Kids & { size?: string; as?: string }): ReactNode {
  const fs: Record<string, number> = {
    xxlarge: 29,
    xlarge: 24,
    large: 20,
    medium: 16,
    small: 14,
    xsmall: 12,
  };
  const Tag = (as ?? 'div') as 'div';
  return (
    <Tag style={{ fontWeight: 600, fontSize: fs[size ?? 'medium'] ?? 16, margin: 0 }}>
      {children}
    </Tag>
  );
}

// ---------------------------------------------------------------------------------------------
// Icons, links, lozenges
// ---------------------------------------------------------------------------------------------

const GLYPH: Record<string, string> = {
  'check-circle': '✓',
  warning: '▲',
  error: '✕',
  'question-circle': '?',
  'add-circle': '+',
  clock: '◷',
  shortcut: '↗',
  'cross-circle': '⊘',
  edit: '✎',
  refresh: '↻',
  upload: '⇧',
  add: '+',
  'arrow-left': '←',
};

/** Stands in for an Atlassian icon. An empty label means decorative, exactly as in UI Kit. */
export function Icon({
  glyph,
  label,
  color: tone,
}: {
  glyph: string;
  label: string;
  color?: string;
  size?: string;
}): ReactNode {
  return (
    <span
      role={label === '' ? undefined : 'img'}
      aria-label={label === '' ? undefined : label}
      aria-hidden={label === '' ? true : undefined}
      style={{
        display: 'inline-flex',
        width: 16,
        height: 16,
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: 12,
        fontWeight: 700,
        lineHeight: 1,
        color: tone === undefined ? '#44546f' : color(tone),
      }}
    >
      {GLYPH[glyph] ?? '•'}
    </span>
  );
}

export function Link({
  children,
  href,
  openNewTab,
}: Kids & { href: string; openNewTab?: boolean }): ReactNode {
  return (
    <a
      href={href}
      target={openNewTab === true ? '_blank' : undefined}
      rel={openNewTab === true ? 'noreferrer' : undefined}
      onClick={(e) => {
        // The preview is not Jira: a /browse/ link must not navigate away from it.
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('kept-preview-link', { detail: { href } }));
      }}
      style={{ color: '#0c66e4' }}
    >
      {children}
    </a>
  );
}

const LOZENGE: Record<string, [string, string]> = {
  success: ['#baf3db', '#164b35'],
  danger: ['#ffd5d2', '#5d1f1a'],
  warning: ['#fce4a6', '#693200'],
  information: ['#cfe1fd', '#09326c'],
  neutral: ['#dcdfe4', '#2c3e5d'],
  discovery: ['#dfd8fd', '#352c63'],
  'accent-yellow': ['#f8e6a0', '#533f04'],
  new: ['#dfd8fd', '#352c63'],
  inprogress: ['#cfe1fd', '#09326c'],
  moved: ['#fce4a6', '#693200'],
  removed: ['#ffd5d2', '#5d1f1a'],
  default: ['#dcdfe4', '#2c3e5d'],
};

export function Lozenge({
  children,
  appearance,
}: Kids & { appearance?: string; isBold?: boolean; maxWidth?: string | number }): ReactNode {
  const [bg, fg] = LOZENGE[appearance ?? 'default'] ?? (LOZENGE['default'] as [string, string]);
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

// ---------------------------------------------------------------------------------------------
// Buttons and fields
// ---------------------------------------------------------------------------------------------

export function Button({
  children,
  onClick,
  appearance,
  isDisabled,
  isSelected,
  shouldFitContainer,
  spacing,
}: Kids & {
  onClick?: () => void;
  appearance?: string;
  isDisabled?: boolean;
  isSelected?: boolean;
  shouldFitContainer?: boolean;
  spacing?: string;
  iconBefore?: string;
}): ReactNode {
  const primary = appearance === 'primary';
  const danger = appearance === 'danger';
  const warning = appearance === 'warning';
  const link = appearance === 'link' || appearance === 'subtle-link';
  const subtle = appearance === 'subtle';
  const bg =
    isSelected === true
      ? '#cfe1fd'
      : primary
        ? '#0c66e4'
        : danger
          ? '#c9372c'
          : warning
            ? '#f5cd47'
            : subtle || link
              ? 'transparent'
              : '#091e420f';
  return (
    <button
      type="button"
      disabled={isDisabled === true}
      aria-pressed={isSelected === undefined ? undefined : isSelected}
      onClick={onClick}
      style={{
        padding: spacing === 'none' ? 0 : '6px 12px',
        minHeight: spacing === 'none' ? undefined : 32,
        borderRadius: 3,
        border: 'none',
        background: bg,
        color:
          primary || danger
            ? '#fff'
            : link
              ? '#0c66e4'
              : isSelected === true
                ? '#09326c'
                : '#172b4d',
        textDecoration: link ? 'underline' : 'none',
        fontWeight: 500,
        font: 'inherit',
        textAlign: 'left',
        width: shouldFitContainer === true ? '100%' : undefined,
        cursor: isDisabled === true ? 'not-allowed' : 'pointer',
        opacity: isDisabled === true ? 0.5 : 1,
      }}
    >
      {children}
    </button>
  );
}

export function ButtonGroup({ children }: Kids): ReactNode {
  return <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>{children}</div>;
}

const inputStyle: CSSProperties = {
  padding: '6px 8px',
  border: '1px solid #8590a2',
  borderRadius: 3,
  font: 'inherit',
  minWidth: 0,
  width: '100%',
  boxSizing: 'border-box',
};

interface FieldProps {
  id?: string;
  name?: string;
  value?: string;
  defaultValue?: string;
  placeholder?: string;
  isDisabled?: boolean;
  isInvalid?: boolean;
  'aria-label'?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onChange?: (e: any) => void;
}

export function Textfield({
  id,
  name,
  value,
  defaultValue,
  placeholder,
  isDisabled,
  isInvalid,
  'aria-label': ariaLabel,
  onChange,
}: FieldProps): ReactNode {
  return (
    <input
      id={id}
      name={name}
      placeholder={placeholder}
      disabled={isDisabled}
      aria-invalid={isInvalid}
      aria-label={ariaLabel}
      style={inputStyle}
      {...(value === undefined ? { defaultValue } : { value })}
      onChange={(e) => onChange?.(e)}
    />
  );
}

export function TextArea({
  id,
  name,
  value,
  defaultValue,
  placeholder,
  onChange,
}: FieldProps): ReactNode {
  return (
    <textarea
      id={id}
      name={name}
      rows={8}
      placeholder={placeholder}
      style={inputStyle}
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
  value,
  isDisabled,
  onChange,
  'aria-label': ariaLabel,
}: {
  inputId?: string;
  options: readonly { label: string; value: string }[];
  defaultValue?: { value: string } | undefined;
  value?: { value: string } | null | undefined;
  isDisabled?: boolean;
  'aria-label'?: string;
  onChange?: (o: { label: string; value: string } | null) => void;
}): ReactNode {
  return (
    <select
      id={inputId}
      aria-label={ariaLabel}
      disabled={isDisabled}
      {...(value === undefined
        ? { defaultValue: defaultValue?.value }
        : { value: value?.value ?? '' })}
      style={{ ...inputStyle, minWidth: 140 }}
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
  id,
}: {
  id?: string;
  name?: string;
  min?: number;
  max?: number;
  step?: number;
  defaultValue?: number;
  onChange?: (v: number) => void;
}): ReactNode {
  return (
    <input
      id={id}
      name={name}
      type="range"
      min={min}
      max={max}
      step={step}
      defaultValue={defaultValue}
      style={{ width: '100%', maxWidth: 360, margin: 0, boxSizing: 'border-box' }}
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
  return (
    <div role="alert" style={{ color: '#c9372c', fontSize: 12 }}>
      {children}
    </div>
  );
}

export function HelperMessage({ children }: Kids): ReactNode {
  return <div style={{ color: '#626f86', fontSize: 12 }}>{children}</div>;
}

// ---------------------------------------------------------------------------------------------
// Feedback
// ---------------------------------------------------------------------------------------------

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
  const [bg, bar] =
    MESSAGE[appearance ?? 'information'] ?? (MESSAGE['information'] as [string, string]);
  return (
    <div
      role={appearance === 'error' ? 'alert' : undefined}
      style={{ background: bg, borderLeft: `4px solid ${bar}`, padding: 12, borderRadius: 3 }}
    >
      {title === undefined ? null : <div style={{ fontWeight: 700, marginBottom: 4 }}>{title}</div>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>{children}</div>
    </div>
  );
}

export function EmptyState({
  header,
  description,
  primaryAction,
}: {
  header?: string;
  description?: string;
  primaryAction?: ReactNode;
}): ReactNode {
  return (
    <div style={{ textAlign: 'center', padding: 32, color: '#44546f' }}>
      <div style={{ fontWeight: 600, fontSize: 18 }}>{header}</div>
      <div>{description}</div>
      {primaryAction === undefined ? null : <div style={{ marginTop: 12 }}>{primaryAction}</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Tables, users, dialog
// ---------------------------------------------------------------------------------------------

interface Cell {
  key: string;
  content?: ReactNode;
  width?: number;
}

export function DynamicTable({
  head,
  rows,
  caption,
  label,
  isFixedSize,
  emptyView,
}: {
  head?: { cells: Cell[] };
  rows?: { key?: string; cells: Cell[] }[];
  caption?: string;
  label?: string;
  isFixedSize?: boolean;
  emptyView?: ReactNode;
}): ReactNode {
  return (
    <table
      aria-label={label}
      style={{
        borderCollapse: 'collapse',
        width: '100%',
        tableLayout: isFixedSize === true ? 'fixed' : 'auto',
      }}
    >
      {caption === undefined ? null : <caption style={{ textAlign: 'left' }}>{caption}</caption>}
      <thead>
        <tr>
          {head?.cells.map((c) => (
            <th
              key={c.key}
              scope="col"
              style={{
                textAlign: 'left',
                padding: '6px 8px',
                borderBottom: '2px solid #dcdfe4',
                fontSize: 12,
                color: '#44546f',
                width: c.width === undefined ? undefined : `${String(c.width)}%`,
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
                style={{
                  padding: '8px',
                  borderBottom: '1px solid #dcdfe4',
                  verticalAlign: 'top',
                  overflowWrap: 'anywhere',
                }}
              >
                {c.content}
              </td>
            ))}
          </tr>
        ))}
        {rows?.length === 0 && emptyView !== undefined ? (
          <tr>
            <td colSpan={head?.cells.length ?? 1}>{emptyView}</td>
          </tr>
        ) : null}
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

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea';

/** Like UI Kit's Modal: moves focus in, keeps Tab inside, closes on Escape, returns focus. */
export function Modal({ children, onClose }: Kids & { onClose?: () => void }): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    return () => before?.focus();
  }, []);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose?.();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = Array.from(ref.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
    const first = items[0];
    const last = items[items.length - 1];
    if (first === undefined || last === undefined) return;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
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
        ref={ref}
        role="dialog"
        aria-modal="true"
        onKeyDown={onKeyDown}
        onClick={(e) => e.stopPropagation()}
        style={{
          background: '#fff',
          borderRadius: 4,
          padding: 24,
          width: 520,
          maxWidth: '92vw',
          maxHeight: '90vh',
          overflow: 'auto',
          boxSizing: 'border-box',
        }}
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
  <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 }}>
    {children}
  </div>
);

// ---------------------------------------------------------------------------------------------
// Product context
// ---------------------------------------------------------------------------------------------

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
