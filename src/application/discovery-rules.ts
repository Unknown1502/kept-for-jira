import { validationError } from '../domain/shared/domain-error';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';

/**
 * What makes a Jira issue a *possible* customer commitment, as an administrator configured it.
 *
 * Signals (any one selects an issue): a label, a mapped contract-date custom field that is set, a
 * mapped customer custom field that is set, or an extra JQL query. Filters (projects, issue types)
 * only narrow the signals: an issue is never a candidate merely because of its project, status,
 * due date, release or priority. Pure: no I/O, so every rule is unit tested.
 */
export interface DiscoveryRules {
  readonly enabled: boolean;
  readonly label: string | null;
  readonly projectKeys: readonly string[];
  readonly issueTypes: readonly string[];
  /** A custom field that holds the promised (contract) date. Never the Jira due date. */
  readonly contractDateField: string | null;
  /** A custom field that names the customer or account. */
  readonly customerField: string | null;
  /** Extra JQL, ORed with the other signals. Runs as the person who opens the inbox. */
  readonly jql: string | null;
}

export const DISCOVERY_RULES_KEY = 'discovery_rules';
export const SUGGESTED_DISCOVERY_LABEL = 'customer-commitment';

const MAX_LIST = 20;
const MAX_JQL = 500;
const LABEL_RE = /^[^\s"\\]{1,255}$/u;
const PROJECT_RE = /^[A-Z][A-Z0-9_]{1,49}$/;
// eslint-disable-next-line no-control-regex
const ISSUE_TYPE_RE = /^[^"\\\u0000-\u001f]{1,60}$/u;
const CUSTOM_FIELD_RE = /^customfield_(\d{1,9})$/;

const fail = (field: string, message: string): Result<never> =>
  err(validationError(field, message));

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) if (value.charCodeAt(i) < 32) return true;
  return false;
}

/**
 * True when every parenthesis outside a quoted string is closed in order. The extra JQL is wrapped
 * in parentheses and ANDed with the project and issue-type filters; an unbalanced query such as
 * `a) OR (b` would step outside that wrapper and the filters would stop narrowing it.
 */
function balancedParentheses(jql: string): boolean {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < jql.length; i += 1) {
    const c = jql[i];
    if (quote !== null) {
      if (c === '\\') i += 1;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth += 1;
    else if (c === ')') {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0 && quote === null;
}

function optionalText(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function list(value: unknown, field: string, re: RegExp, what: string): Result<readonly string[]> {
  if (value === undefined || value === null) return ok([]);
  if (!Array.isArray(value)) return fail(field, `${field} must be a list.`);
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !re.test(entry.trim())) {
      return fail(field, `Each entry in ${field} must be ${what}.`);
    }
    if (!out.includes(entry.trim())) out.push(entry.trim());
  }
  if (out.length > MAX_LIST) return fail(field, `${field} can hold at most ${String(MAX_LIST)}.`);
  return ok(out);
}

function customField(value: unknown, field: string): Result<string | null> {
  const text = optionalText(value);
  if (text === null) return ok(null);
  if (text === undefined || !CUSTOM_FIELD_RE.test(text)) {
    return fail(
      field,
      `${field} must be a Jira custom field id such as customfield_10042 (the Jira due date is not a contract date).`,
    );
  }
  return ok(text);
}

export function hasSignal(rules: DiscoveryRules): boolean {
  return (
    rules.label !== null ||
    rules.contractDateField !== null ||
    rules.customerField !== null ||
    rules.jql !== null
  );
}

/** Validates what an administrator submitted. Takes `unknown`, never throws. */
export function parseDiscoveryRules(raw: unknown): Result<DiscoveryRules> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return fail('discovery', 'Discovery rules must be an object.');
  }
  const r = raw as Record<string, unknown>;

  const enabled = r['enabled'] ?? false;
  if (typeof enabled !== 'boolean') return fail('enabled', 'enabled must be true or false.');

  const label = optionalText(r['label']);
  if (label === undefined || (label !== null && !LABEL_RE.test(label))) {
    return fail('label', 'A Jira label has no spaces or quotes, for example customer-commitment.');
  }
  const projectKeys = list(r['projectKeys'], 'projectKeys', PROJECT_RE, 'a project key like PLAT');
  if (!projectKeys.ok) return projectKeys;
  const issueTypes = list(r['issueTypes'], 'issueTypes', ISSUE_TYPE_RE, 'an issue type name');
  if (!issueTypes.ok) return issueTypes;
  const contractDateField = customField(r['contractDateField'], 'contractDateField');
  if (!contractDateField.ok) return contractDateField;
  const customerField = customField(r['customerField'], 'customerField');
  if (!customerField.ok) return customerField;

  const jql = optionalText(r['jql']);
  if (jql === undefined) return fail('jql', 'jql must be text.');
  if (jql !== null) {
    if (jql.length > MAX_JQL)
      return fail('jql', `JQL can be at most ${String(MAX_JQL)} characters.`);
    if (hasControlCharacter(jql)) return fail('jql', 'JQL cannot contain control characters.');
    if (!balancedParentheses(jql)) {
      return fail('jql', 'Close every parenthesis and quote in the JQL.');
    }
    if (/\border\s+by\b/i.test(jql)) {
      return fail('jql', 'Leave out ORDER BY; Kept lists the most recently updated issues first.');
    }
  }

  const rules: DiscoveryRules = {
    enabled,
    label,
    projectKeys: projectKeys.value,
    issueTypes: issueTypes.value,
    contractDateField: contractDateField.value,
    customerField: customerField.value,
    jql,
  };
  if (rules.enabled && !hasSignal(rules)) {
    return fail(
      'discovery',
      'Choose at least one signal: a label, a contract date field, a customer field or a JQL query. Projects and issue types only narrow the search.',
    );
  }
  return ok(rules);
}

/** The stored value, re-validated. Anything damaged reads as "not configured", never as a guess. */
export function readDiscoveryRules(stored: string | null): DiscoveryRules | null {
  if (stored === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(stored);
  } catch {
    return null;
  }
  const parsed = parseDiscoveryRules(raw);
  return parsed.ok ? parsed.value : null;
}

const quoted = (value: string): string => `"${value.replace(/["\\]/g, '\\$&')}"`;
const cf = (field: string): string => `cf[${field.replace('customfield_', '')}]`;

/** The JQL the inbox runs, or null when the rules are off or select nothing. */
export function buildDiscoveryJql(rules: DiscoveryRules): string | null {
  if (!rules.enabled || !hasSignal(rules)) return null;
  const signals: string[] = [];
  if (rules.label !== null) signals.push(`labels = ${quoted(rules.label)}`);
  if (rules.contractDateField !== null) signals.push(`${cf(rules.contractDateField)} is not EMPTY`);
  if (rules.customerField !== null) signals.push(`${cf(rules.customerField)} is not EMPTY`);
  if (rules.jql !== null) signals.push(`(${rules.jql})`);
  let jql = `(${signals.join(' OR ')})`;
  if (rules.projectKeys.length > 0) {
    jql += ` AND project in (${rules.projectKeys.map(quoted).join(', ')})`;
  }
  if (rules.issueTypes.length > 0) {
    jql += ` AND issuetype in (${rules.issueTypes.map(quoted).join(', ')})`;
  }
  return `${jql} ORDER BY updated DESC`;
}

/** The rules in plain words, for the inbox header. */
export function describeRules(rules: DiscoveryRules): string[] {
  const lines: string[] = [];
  if (rules.label !== null) lines.push(`Label ${rules.label}`);
  if (rules.contractDateField !== null) {
    lines.push(`Contract date field ${rules.contractDateField} is set`);
  }
  if (rules.customerField !== null) lines.push(`Customer field ${rules.customerField} is set`);
  if (rules.jql !== null) lines.push(`JQL: ${rules.jql}`);
  if (rules.projectKeys.length > 0) lines.push(`Only in projects ${rules.projectKeys.join(', ')}`);
  if (rules.issueTypes.length > 0) lines.push(`Only issue types ${rules.issueTypes.join(', ')}`);
  return lines;
}
