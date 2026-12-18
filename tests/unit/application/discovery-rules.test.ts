import { describe, expect, it } from 'vitest';

import {
  buildDiscoveryJql,
  describeRules,
  parseDiscoveryRules,
  readDiscoveryRules,
} from '../../../src/application/discovery-rules';
import type { DiscoveryRules } from '../../../src/application/discovery-rules';

const rules = (over: Partial<DiscoveryRules> = {}): DiscoveryRules => ({
  enabled: true,
  label: 'customer-commitment',
  projectKeys: [],
  issueTypes: [],
  contractDateField: null,
  customerField: null,
  jql: null,
  ...over,
});

describe('parseDiscoveryRules (administrator input)', () => {
  it('accepts a label-only rule and normalises lists', () => {
    const r = parseDiscoveryRules({
      enabled: true,
      label: ' customer-commitment ',
      projectKeys: ['PLAT', 'PLAT', 'OPS'],
      issueTypes: [' Story ', 'Bug'],
    });
    expect(r.ok && r.value).toEqual({
      enabled: true,
      label: 'customer-commitment',
      projectKeys: ['PLAT', 'OPS'],
      issueTypes: ['Story', 'Bug'],
      contractDateField: null,
      customerField: null,
      jql: null,
    });
  });

  it('refuses an enabled rule with no explicit signal: a project alone is not a promise', () => {
    const r = parseDiscoveryRules({ enabled: true, label: '', projectKeys: ['PLAT'] });
    expect(!r.ok && r.error.code).toBe('VALIDATION_FAILED');
    expect(!r.ok && r.error.message).toContain('at least one signal');
  });

  it('allows a disabled rule with no signal (switched off, nothing runs)', () => {
    const r = parseDiscoveryRules({ enabled: false });
    expect(r.ok && r.value.enabled).toBe(false);
  });

  it.each([
    [{ label: 'has space' }, 'label'],
    [{ label: 'quote"d' }, 'label'],
    [{ projectKeys: ['lower'] }, 'projectKeys'],
    [{ projectKeys: 'PLAT' }, 'projectKeys'],
    [{ projectKeys: Array.from({ length: 21 }, (_, i) => `P${String(i)}X`) }, 'projectKeys'],
    [{ issueTypes: ['Bad"Type'] }, 'issueTypes'],
    [{ contractDateField: 'duedate' }, 'contractDateField'],
    [{ contractDateField: 'customfield_abc' }, 'contractDateField'],
    [{ customerField: 'customfield_1; DROP' }, 'customerField'],
    [{ jql: 'x'.repeat(501) }, 'jql'],
    [{ jql: 'labels = a ORDER BY created' }, 'jql'],
    [{ jql: 'project = A\u0000' }, 'jql'],
    [{ enabled: 'yes' }, 'enabled'],
  ])('rejects %j on field %s', (patch, field) => {
    const r = parseDiscoveryRules({ enabled: true, label: 'customer-commitment', ...patch });
    expect(!r.ok && r.error.field).toBe(field);
  });

  it('rejects anything that is not an object', () => {
    for (const raw of [null, 'x', 3, []]) {
      expect(parseDiscoveryRules(raw).ok).toBe(false);
    }
  });

  it('refuses JQL that would step outside its parentheses and escape the project filter', () => {
    for (const jql of [
      'component = A) OR (project = SECRET',
      'component = A)',
      '(component = A',
      'summary ~ "unterminated',
    ]) {
      const r = parseDiscoveryRules({ enabled: true, projectKeys: ['PLAT'], jql });
      expect([jql, !r.ok && r.error.field]).toEqual([jql, 'jql']);
    }
    for (const jql of [
      '(component = A OR component = B) AND status != Done',
      'summary ~ "a ) b" OR summary ~ \'(\'',
      'summary ~ "say \\"hi\\" )"',
    ]) {
      expect([jql, parseDiscoveryRules({ enabled: true, jql }).ok]).toEqual([jql, true]);
    }
  });

  it('the Jira due date is never accepted as a contract date field', () => {
    const r = parseDiscoveryRules({ enabled: true, label: 'a', contractDateField: 'duedate' });
    expect(!r.ok && r.error.message).toContain('custom field');
  });
});

describe('readDiscoveryRules (stored value)', () => {
  it('reads what parse wrote and treats damaged or missing values as not configured', () => {
    expect(readDiscoveryRules(JSON.stringify(rules()))).toEqual(rules());
    expect(readDiscoveryRules(null)).toBeNull();
    expect(readDiscoveryRules('{not json')).toBeNull();
    expect(readDiscoveryRules(JSON.stringify({ enabled: true, label: 'has space' }))).toBeNull();
  });
});

describe('buildDiscoveryJql', () => {
  it('ORs the signals and ANDs the filters, newest first', () => {
    expect(
      buildDiscoveryJql(
        rules({
          projectKeys: ['PLAT', 'OPS'],
          issueTypes: ['Story', 'Bug'],
          contractDateField: 'customfield_10042',
          customerField: 'customfield_10050',
          jql: 'component = Billing',
        }),
      ),
    ).toBe(
      '(labels = "customer-commitment" OR cf[10042] is not EMPTY OR cf[10050] is not EMPTY OR (component = Billing)) AND project in ("PLAT", "OPS") AND issuetype in ("Story", "Bug") ORDER BY updated DESC',
    );
  });

  it('a label alone', () => {
    expect(buildDiscoveryJql(rules())).toBe(
      '(labels = "customer-commitment") ORDER BY updated DESC',
    );
  });

  it('returns null when nothing would select an issue', () => {
    expect(buildDiscoveryJql(rules({ label: null }))).toBeNull();
    expect(buildDiscoveryJql(rules({ enabled: false }))).toBeNull();
  });
});

describe('describeRules', () => {
  it('says in words what is matched and what only narrows', () => {
    const lines = describeRules(
      rules({ projectKeys: ['PLAT'], contractDateField: 'customfield_10042' }),
    );
    expect(lines).toEqual([
      'Label customer-commitment',
      'Contract date field customfield_10042 is set',
      'Only in projects PLAT',
    ]);
  });
});
