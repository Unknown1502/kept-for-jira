import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { CommitmentViewModel } from '../../../src/application/presentation/commitment-view';
import {
  ACCEPTANCE_GLYPH,
  actorLine,
  allowedActions,
  auditMeta,
  cardKey,
  changeLine,
  contractRows,
  jiraStatusText,
  metricCells,
  stageIsComplete,
  subtitle,
  timelineGlyph,
  trackerItems,
  whyRows,
} from '../../../src/frontend/detail-view-model';

type Metrics = CommitmentViewModel['metrics'];

function view(
  over: Omit<Partial<CommitmentViewModel>, 'metrics'> & { metrics?: Partial<Metrics> } = {},
): CommitmentViewModel {
  const { metrics, ...rest } = over;
  return {
    id: 'c1',
    reference: 'C-101',
    title: 'Scheduled PDF reports',
    customerName: 'Acme Health',
    ownerAccountId: 'acct-1',
    rowVersion: 1,
    canEdit: true,
    lifecycleState: 'ACTIVE',
    isSynthetic: true,
    status: {
      risk: null,
      riskNote: null,
      lifecycle: { state: 'ACTIVE', label: 'Active', glyph: 'clock', urgency: 0 },
      acceptance: 'Not requested',
      evaluated: null,
    },
    sentence: '',
    delta: null,
    deltaLabels: null,
    metrics: {
      slack: { figure: '\u221212 days', words: '12 days late', tone: 'warning' },
      slackLabel: 'Slack',
      arr: { kind: 'value', minor: 24000000, text: '$240,000' },
      arrNote: 'Exposed: the promise is at risk',
      consequence: 'Termination right if more than 30 days late',
      leadTime: { figure: '46 days', note: 'First At risk Dec 16, 2026, before the contract date' },
      ...metrics,
    },
    why: null,
    nextStep: { text: '', action: { label: '', kind: 'none', issueKey: null } },
    evidence: [],
    evidenceNote: null,
    timeline: [],
    lifecycleTracker: { stages: [], waived: false },
    acceptanceText: '',
    contract: { contractDate: 'Jan 31, 2027', graceDays: 0, consequence: 'Not set' },
    related: [],
    ...rest,
  };
}

describe('which actions the page offers', () => {
  it('offers Renegotiate and Waive on an open promise, only to an editor', () => {
    expect(allowedActions('ACTIVE', true, true)).toEqual({
      activate: false,
      edit: true,
      renegotiate: true,
      waive: true,
      reevaluate: true,
    });
    expect(Object.values(allowedActions('ACTIVE', false, true)).every((x) => !x)).toBe(true);
  });

  it('a Draft can be activated, edited or waived but not renegotiated or re-evaluated', () => {
    expect(allowedActions('DRAFT', true, true)).toMatchObject({
      activate: true,
      renegotiate: false,
      waive: true,
      reevaluate: false,
    });
  });

  it('a closed promise offers nothing, and Edit needs the editable shape', () => {
    expect(Object.values(allowedActions('FULFILLED', true, true)).every((x) => !x)).toBe(true);
    expect(Object.values(allowedActions('WAIVED', true, true)).every((x) => !x)).toBe(true);
    expect(allowedActions('ACTIVE', true, false).edit).toBe(false);
  });
});

describe('the four key facts', () => {
  it('builds slack, ARR, consequence and warning lead time for an editor, in that order', () => {
    const cells = metricCells(view());
    expect(cells.map((c) => c.key)).toEqual(['slack', 'arr', 'consequence', 'lead']);
    expect(cells[0]).toMatchObject({
      figure: '\u221212 days',
      note: '12 days late',
      tone: 'warning',
    });
    expect(cells[1]).toMatchObject({ figure: '$240,000', note: 'Exposed: the promise is at risk' });
    expect(cells[3]).toMatchObject({ figure: '46 days' });
  });

  it('builds no ARR cell at all for a viewer', () => {
    const cells = metricCells(view({ canEdit: false }));
    expect(cells.map((c) => c.key)).toEqual(['slack', 'consequence', 'lead']);
    expect(JSON.stringify(cells)).not.toMatch(/\$|ARR|240/);
  });

  it('shows a missing ARR as the server words it, never as zero', () => {
    const notInSource = metricCells(
      view({
        metrics: {
          arr: { kind: 'not-in-source', text: 'Not in source' },
          arrNote: 'The scenario gives no ARR for this commitment',
        },
      }),
    );
    expect(notInSource[1]).toMatchObject({ figure: 'Not in source', tone: 'subtle' });
    const notSet = metricCells(
      view({ metrics: { arr: { kind: 'not-set', text: 'Not set' }, arrNote: null } }),
    );
    expect(notSet[1]?.figure).toBe('Not set');
    expect(JSON.stringify([notInSource, notSet])).not.toMatch(/\$0/);
  });

  it('says so when there is no warning history, instead of inventing a lead time', () => {
    const lead = metricCells(view({ metrics: { leadTime: null } })).at(-1);
    expect(lead).toMatchObject({ figure: 'None yet', tone: 'subtle' });
    expect(lead?.note).toMatch(/No At risk warning/);
  });

  it('keeps a delivered promise labelled as delivery, and a missing slack as not available', () => {
    expect(metricCells(view({ metrics: { slackLabel: 'Delivery' } }))[0]?.label).toBe('Delivery');
    const none = metricCells(
      view({
        metrics: { slack: null },
        status: { ...view().status, riskNote: 'Not forecast while Draft' },
      }),
    )[0];
    expect(none).toMatchObject({ figure: 'Not available', note: 'Not forecast while Draft' });
  });

  it('greys a consequence that is missing', () => {
    expect(metricCells(view({ metrics: { consequence: 'Not in source' } }))[2]).toMatchObject({
      tone: 'subtle',
    });
  });
});

describe('lifecycle tracker and acceptance', () => {
  it('maps the server stages to tracker steps; Waived is not a step', () => {
    const items = trackerItems({
      waived: false,
      stages: [
        { label: 'Draft', state: 'done' },
        { label: 'Active', state: 'current' },
        { label: 'Delivered, pending acceptance', state: 'todo' },
        { label: 'Fulfilled', state: 'todo' },
      ],
    });
    expect(items.map((i) => i.status)).toEqual(['visited', 'current', 'unvisited', 'unvisited']);
    expect(items.map((i) => i.percentageComplete)).toEqual([100, 50, 0, 0]);
    expect(new Set(items.map((i) => i.id)).size).toBe(4);
  });

  it('a fulfilled promise shows the whole lifecycle complete, not half way through its last step', () => {
    const fulfilled = {
      waived: false,
      stages: [
        { label: 'Draft', state: 'done' as const },
        { label: 'Active', state: 'done' as const },
        { label: 'Delivered, pending acceptance', state: 'done' as const },
        { label: 'Fulfilled', state: 'current' as const },
      ],
    };
    expect(trackerItems(fulfilled).map((i) => i.percentageComplete)).toEqual([100, 100, 100, 100]);
    expect(fulfilled.stages.map((_, i) => stageIsComplete(fulfilled, i))).toEqual([
      true,
      true,
      true,
      true,
    ]);
    // Only the last step is terminal: a current middle step is still in progress.
    const delivered = {
      waived: false,
      stages: [
        { label: 'Draft', state: 'done' as const },
        { label: 'Active', state: 'done' as const },
        { label: 'Delivered, pending acceptance', state: 'current' as const },
        { label: 'Fulfilled', state: 'todo' as const },
      ],
    };
    expect(trackerItems(delivered).map((i) => i.percentageComplete)).toEqual([100, 100, 50, 0]);
    expect(stageIsComplete(delivered, 9)).toBe(false);
  });

  it('gives every acceptance state its own glyph, none reused from the lifecycle', () => {
    const glyphs = Object.values(ACCEPTANCE_GLYPH);
    expect(new Set(glyphs).size).toBe(4);
    expect(glyphs).not.toContain('clock');
  });
});

describe('timeline entries', () => {
  it('picks a distinct glyph per kind of event', () => {
    const g = (title: string, actorType: 'engine' | 'seed' | 'customer' = 'engine') =>
      timelineGlyph({ title, actorType });
    expect(g('Created by the demo seeder', 'seed')).toBe('add-circle');
    expect(g('Activated')).toBe('clock');
    expect(g('Linked to PLAT-12 (primary)')).toBe('link');
    expect(g('Evaluated: On track, +16 days')).toBe('check-circle');
    expect(g('Jira: version 4.2 release date changed')).toBe('calendar');
    expect(g('Forecast recalculated')).toBe('refresh');
    expect(g('Risk changed')).toBe('warning');
    expect(g('Owner notified')).toBe('person');
    expect(g('Customer confirmed delivery', 'customer')).toBe('person');
    expect(g('Something new')).toBe('info');
  });

  it('shows before and after only when there is a change, with a dash for a missing side', () => {
    expect(changeLine({ before: null, after: null })).toBeNull();
    expect(changeLine({ before: 'Jan 15, 2027', after: 'Feb 12, 2027' })).toEqual({
      before: 'Jan 15, 2027',
      after: 'Feb 12, 2027',
    });
    expect(changeLine({ before: null, after: 'Active' })).toEqual({
      before: '\u2014',
      after: 'Active',
    });
  });

  it('writes the actor and date on one line, leaving a person to the Jira user component', () => {
    expect(actorLine({ actor: 'Kept engine', when: 'Dec 16, 2026', actorIsAccount: false })).toBe(
      'Kept engine \u00b7 Dec 16, 2026',
    );
    expect(actorLine({ actor: 'acct-9', when: 'Dec 16, 2026', actorIsAccount: true })).toBe(
      'Dec 16, 2026',
    );
  });
});

describe('forecast explanation, contract and header', () => {
  it('lists Method, Source, Evaluated and Not used in order, leaving out what is empty', () => {
    const rows = whyRows({
      method: 'Explicit dates',
      source: 'PLAT-12 \u2192 version 4.2',
      evaluated: 'Dec 16, 2026',
      notUsed: 'Throughput forecast (P50/P85)',
    });
    expect(rows.map((r) => r.label)).toEqual(['Method', 'Source', 'Evaluated', 'Not used']);
    const bare = whyRows({ method: 'm', source: 's', evaluated: '', notUsed: null });
    expect(bare.map((r) => r.label)).toEqual(['Method', 'Source']);
  });

  it('shows a grace period only when there is one, and greys a missing consequence', () => {
    expect(
      contractRows({ contractDate: 'Jan 31, 2027', graceDays: 0, consequence: 'Not set' }),
    ).toEqual([
      { label: 'Contract date', text: 'Jan 31, 2027', subdued: false },
      { label: 'Consequence', text: 'Not set', subdued: true },
    ]);
    const withGrace = contractRows({ contractDate: 'x', graceDays: 1, consequence: 'y' });
    expect(withGrace.at(-1)).toEqual({ label: 'Grace period', text: '1 day', subdued: false });
  });

  it('writes the customer and reference under the title', () => {
    expect(subtitle({ customerName: 'Acme Health', reference: 'C-101' })).toBe(
      'Acme Health \u00b7 C-101',
    );
  });

  it('keeps Jira status words as Jira writes them and flags a missing one', () => {
    expect(jiraStatusText('In Progress')).toEqual({ text: 'In Progress', missing: false });
    expect(jiraStatusText('Not in source').missing).toBe(true);
    expect(jiraStatusText('Unavailable').missing).toBe(true);
  });
});

const source = (file: string): string =>
  readFileSync(join(__dirname, '../../../src/frontend', file), 'utf8');

describe('cards that load their own data follow a reload (D3)', () => {
  it('the key changes with the revision, and with the commitment', () => {
    expect(cardKey('c1', 0)).not.toBe(cardKey('c1', 1));
    expect(cardKey('c1', 1)).toBe(cardKey('c1', 1));
    expect(cardKey('c1', 1)).not.toBe(cardKey('c2', 1));
  });

  it('the detail view bumps a revision on every reload and hands it to both cards', () => {
    const src = source('DetailView.tsx');
    expect(src).toMatch(/<EvidenceQualityCard id=\{id\} revision=\{revision\}/);
    expect(src).toMatch(/<ForecastDriftCard id=\{id\} revision=\{revision\}/);
    expect(src).toMatch(/setRevision\(/);
  });

  it('the cards key their request by it', () => {
    expect(source('EvidenceQualityCard.tsx')).toMatch(/cardKey\(/);
    expect(source('ForecastDriftCard.tsx')).toMatch(/cardKey\(/);
  });
});

describe('a person is shown by name, never by account id (D6)', () => {
  const entry = {
    actor: '712020:0a4b-raw-account-id',
    actorIsAccount: true,
    when: 'Dec 18, 2026',
    provenance: 'Person',
  };

  it('an account actor is handed to the name component, and the text keeps no id', () => {
    const m = auditMeta(entry);
    expect(m.accountId).toBe('712020:0a4b-raw-account-id');
    expect(m.text).toBe('Dec 18, 2026 · Person');
    expect(m.text).not.toContain('712020');
  });

  it('the engine and other fixed actors stay as words', () => {
    expect(auditMeta({ ...entry, actor: 'Kept engine', actorIsAccount: false })).toEqual({
      accountId: null,
      text: 'Dec 18, 2026 · Kept engine · Person',
    });
  });

  it('the Proof Inspector trail and the edit form owner chip never print the raw value', () => {
    const inspector = source('ProofInspector.tsx');
    expect(inspector).toMatch(/auditMeta\(/);
    expect(inspector).not.toMatch(/\$\{e\.actor\}/);
    const form = source('CommitmentForm.tsx');
    expect(form).not.toMatch(/label \?\? value/);
    expect(form).toMatch(/<OwnerName accountId=\{value\}/);
  });
});
