import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { ReleaseImpactRow } from '../../../src/application/release-impact';
import {
  deltaChangeText,
  previewProblems,
  RELEASE_IMPACT_DENIED_HINT,
  rowFlags,
  statTiles,
} from '../../../src/frontend/release-impact-view';
import { dateOnly } from '../../helpers/builders';

const side = (status: ReleaseImpactRow['before']['status'], slack: number | null) => ({
  status,
  statusLabel: status,
  forecastDate: null,
  slackDays: slack,
});
const row = (over: Partial<ReleaseImpactRow> = {}): ReleaseImpactRow => ({
  id: 'c1',
  reference: 'C-101',
  customerName: 'Acme',
  title: 'Reports',
  contractDate: dateOnly('2027-01-31'),
  graceDays: 0,
  lifecycleState: 'ACTIVE',
  evaluable: true,
  notEvaluableReason: null,
  before: side('ON_TRACK', 16),
  after: side('AT_RISK', -10),
  slackChangeDays: -26,
  forecastMovedDays: 26,
  changesRisk: true,
  crossesIntoWatch: false,
  crossesIntoAtRisk: true,
  reachesBreachDate: true,
  reachesConsequence: null,
  improves: false,
  linkedIssues: [{ issueKey: 'PLAT-12', role: 'PRIMARY' }],
  ...over,
});

describe('previewProblems', () => {
  const versions = [
    { id: '501', name: '4.2', releaseDate: dateOnly('2027-01-15') },
    { id: '502', name: 'Undated', releaseDate: null },
  ];
  it('asks for the project, then the release, then the date, one at a time', () => {
    expect(previewProblems('', '', '', versions)).toEqual({
      ready: false,
      hint: 'Choose a Jira project.',
      field: 'project',
    });
    expect(previewProblems('PLAT', '', '', versions)).toMatchObject({
      ready: false,
      field: 'version',
    });
    expect(previewProblems('PLAT', '501', '', versions)).toMatchObject({
      ready: false,
      field: 'date',
    });
  });
  it('explains an undated release instead of letting the user guess', () => {
    const p = previewProblems('PLAT', '502', '2027-02-10', versions);
    expect(p.ready).toBe(false);
    expect(p.hint).toContain('no release date');
  });
  it('refuses the current date and a malformed date locally, before any call', () => {
    expect(previewProblems('PLAT', '501', '2027-01-15', versions)).toMatchObject({
      ready: false,
      field: 'date',
    });
    expect(previewProblems('PLAT', '501', '2027-02-30', versions)).toMatchObject({
      ready: false,
      field: 'date',
    });
  });
  it('is ready for a real change, later or earlier', () => {
    expect(previewProblems('PLAT', '501', '2027-02-10', versions)).toEqual({
      ready: true,
      hint: null,
      field: null,
    });
    expect(previewProblems('PLAT', '501', '2027-01-02', versions).ready).toBe(true);
  });
});

describe('rowFlags', () => {
  it('names every crossing in words, not colour', () => {
    expect(rowFlags(row())).toEqual([
      'Crosses into At risk',
      'Forecast passes the contract date and its grace days',
    ]);
    expect(
      rowFlags(row({ crossesIntoAtRisk: false, crossesIntoWatch: true, reachesBreachDate: false })),
    ).toEqual(['Crosses into Watch']);
  });
  it('includes the consequence from the contract when the forecast reaches it', () => {
    expect(rowFlags(row({ reachesConsequence: 'Termination right after Mar 2' }))).toContain(
      'Reaches: Termination right after Mar 2',
    );
  });
  it('says improvement when the earlier release helps', () => {
    expect(
      rowFlags(row({ improves: true, crossesIntoAtRisk: false, reachesBreachDate: false })),
    ).toEqual(['Improves']);
  });
  it('a row that could not be evaluated shows why instead of flags', () => {
    expect(rowFlags(row({ evaluable: false, notEvaluableReason: 'No Jira access.' }))).toEqual([
      'Not evaluated: No Jira access.',
    ]);
  });
  it('an unchanged row has no flags', () => {
    expect(
      rowFlags(
        row({
          changesRisk: false,
          crossesIntoAtRisk: false,
          reachesBreachDate: false,
          after: side('ON_TRACK', 12),
        }),
      ),
    ).toEqual([]);
  });
});

describe('deltaChangeText', () => {
  it('words the Promise Delta before and after, with a signed change', () => {
    expect(deltaChangeText(row())).toBe('16 days early → 10 days late (26 days less room)');
    expect(
      deltaChangeText(
        row({ before: side('AT_RISK', -10), after: side('ON_TRACK', 16), slackChangeDays: 26 }),
      ),
    ).toBe('10 days late → 16 days early (26 days more room)');
  });
  it('handles on the day, singular days and no change', () => {
    expect(
      deltaChangeText(
        row({ before: side('WATCH', 0), after: side('WATCH', 1), slackChangeDays: 1 }),
      ),
    ).toBe('on the date → 1 day early (1 day more room)');
    expect(deltaChangeText(row({ slackChangeDays: 0, after: side('ON_TRACK', 16) }))).toBe(
      '16 days early → 16 days early (no change)',
    );
  });
  it('is honest when there is no delta to compare', () => {
    expect(
      deltaChangeText(
        row({
          evaluable: false,
          before: side('UNKNOWN', null),
          after: side('UNKNOWN', null),
          slackChangeDays: null,
        }),
      ),
    ).toBe('Not available');
  });
});

describe('statTiles', () => {
  it('lists the numbers from the summary, and the not-evaluated count only when there is one', () => {
    const summary = {
      affected: 3,
      evaluated: 3,
      notEvaluated: 0,
      riskChanged: 2,
      stayOnTrack: 1,
      becomeWatch: 1,
      becomeAtRisk: 1,
      potentiallyBreached: 1,
      improved: 0,
      sentence: '',
    };
    const labels = statTiles(summary).map((t) => [t.label, t.value]);
    expect(labels).toEqual([
      ['Affected commitments', 3],
      ['Change risk category', 2],
      ['Stay on track', 1],
      ['Become Watch', 1],
      ['Become At risk', 1],
      ['Forecast past contract date', 1],
    ]);
    expect(statTiles({ ...summary, notEvaluated: 2 }).at(-1)).toEqual({
      label: 'Could not be evaluated',
      value: 2,
    });
  });
});

describe('a Viewer is told why Release impact is closed (D5)', () => {
  it('names who can use it and what to do', () => {
    expect(RELEASE_IMPACT_DENIED_HINT).toMatch(/Commitment Editors/);
    expect(RELEASE_IMPACT_DENIED_HINT).toMatch(/ask/i);
  });

  it('every error banner on the screen carries the hint, and the banner shows it when denied', () => {
    const src = (f: string) => readFileSync(join(__dirname, '../../../src/frontend', f), 'utf8');
    const screen = src('ReleaseImpactView.tsx');
    const banners = screen.match(/<ErrorBanner[\s\S]*?\/>/g) ?? [];
    expect(banners.length).toBeGreaterThanOrEqual(3);
    for (const b of banners) expect(b).toContain('deniedHint={RELEASE_IMPACT_DENIED_HINT}');
    expect(src('ui.tsx')).toMatch(/deniedHint/);
  });
});
