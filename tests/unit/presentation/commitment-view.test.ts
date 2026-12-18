import { describe, expect, it } from 'vitest';

import {
  activateCommitment,
  createCommitment,
  waiveCommitment,
} from '../../../src/application/ledger-service';
import { getCommitmentView } from '../../../src/application/presentation/commitment-view';
import { recomputeCommitment } from '../../../src/application/recompute';
import type { CommitmentViewModel } from '../../../src/application/presentation/commitment-view';
import { SETTING_KEYS } from '../../../src/application/support';
import { issue } from '../../helpers/builders';
import { makeWorld } from '../../helpers/fakes';
import {
  createDemoWorld,
  DEMO,
  demoAtStep,
  REF_ID,
  simulateJiraUnavailable,
} from '../../helpers/demo-world';
import type { DemoWorld } from '../../helpers/demo-world';
import { EDITOR, VIEWER } from '../../helpers/scenario';

const ED: { accountId: string } = { accountId: DEMO.editor };

async function detail(d: DemoWorld, ref: string, who = ED): Promise<CommitmentViewModel> {
  const r = await getCommitmentView(d.world.deps, who, REF_ID(ref));
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}

describe('C-101 after the version move (demo step 4)', () => {
  it('says the delta in words, with the same numbers as the picture', async () => {
    const v = await detail(await demoAtStep(3), 'C-101');
    expect(v.sentence).toBe(
      'The forecast, Feb 12, 2027, is 12 days after the promised Jan 31, 2027.',
    );
    expect(v.status.risk?.label).toBe('At risk');
    expect(v.status.evaluated).toBe('Dec\u00a016, 2026');
    expect(v.metrics).toMatchObject({
      slack: { figure: '−12 days', words: '12 days late', tone: 'warning' },
      slackLabel: 'Slack',
      arr: { kind: 'value', text: '$240,000' },
      arrNote: 'Exposed: the promise is at risk',
      consequence: 'Termination right if more than 30 days late',
      leadTime: { figure: '46 days', note: 'First At risk Dec 16, 2026, before the contract date' },
    });
    // The contract threshold (30 days after Jan 31) is drawn on the detail delta.
    expect(v.delta?.markers.map((m) => m.kind)).toEqual([
      'stake',
      'forecast',
      'previous',
      'today',
      'threshold',
    ]);
    expect(v.deltaLabels?.wide.dropped).toEqual([]);
  });

  it('explains why: the method, the source and what was not used', async () => {
    const v = await detail(await demoAtStep(3), 'C-101');
    expect(v.why).toMatchObject({
      source: 'PLAT-12 → version 4.2 release date Feb 12, 2027.',
      evaluated: 'Dec 16, 2026',
    });
    expect(v.why?.method).toMatch(/^Explicit dates/);
    expect(v.why?.notUsed).toMatch(/^Throughput forecast/);
    expect(v.nextStep.action).toEqual({
      label: 'Open PLAT-12 context',
      kind: 'open-issue',
      issueKey: 'PLAT-12',
    });
  });

  it('the timeline shows the Jira change and the recalculation, labelled by provenance', async () => {
    const v = await detail(await demoAtStep(3), 'C-101');
    const titles = v.timeline.map((t) => t.title);
    expect(titles[0]).toBe('Created');
    expect(titles).toContain('Linked to PLAT-12 (primary)');
    const jira = v.timeline.find((t) => t.title === 'Jira: version 4.2 release date changed');
    expect(jira).toMatchObject({
      actorType: 'jira-event',
      actor: 'Jira version event',
      actorIsAccount: false,
      provenance: 'Observed in Jira',
      before: 'Jan 15, 2027',
      after: 'Feb 12, 2027',
    });
    const recalculated = v.timeline.find((t) => t.title === 'Forecast recalculated');
    expect(recalculated).toMatchObject({ actor: 'Kept engine', provenance: 'Kept engine' });
    // The Jira change comes before the recalculation it caused.
    expect(titles.indexOf('Jira: version 4.2 release date changed')).toBeLessThan(
      titles.indexOf('Forecast recalculated'),
    );
  });

  it('evidence shows Jira in its own words, and related promises on the same work', async () => {
    const v = await detail(await demoAtStep(3), 'C-101');
    expect(v.evidence).toEqual([
      {
        issueKey: 'PLAT-12',
        role: 'Primary',
        jiraStatus: expect.any(String) as string,
        dueDate: 'Not set',
        fixVersion: 'Version 4.2 · Feb 12, 2027',
        fixVersionNote: 'Unreleased · release date',
      },
    ]);
    expect(v.evidenceNote).toBeNull();
    expect(v.related).toEqual([
      expect.objectContaining({
        reference: 'C-104',
        customerName: 'Globex Logistics',
        line: 'C-104 · promised Mar 15, 2027 · +31 days',
      }),
    ]);
  });
});

describe('ARR on the detail page', () => {
  it('a viewer sees "Restricted" and no amount, description or source reference', async () => {
    const d = await demoAtStep(3);
    const v = await detail(d, 'C-101', { accountId: DEMO.viewer });
    expect(v.canEdit).toBe(false);
    expect(v.metrics.arr).toEqual({ kind: 'restricted', text: 'Restricted' });
    expect(v.metrics.arrNote).toBe('Restricted to Commitment editors');
    const wire = JSON.stringify(v);
    for (const banned of [
      '24000000',
      '240,000',
      '18000000',
      'DEMO C-101',
      'sourceRef',
      'description',
    ])
      expect(wire).not.toContain(banned);
  });

  it('C-102 has no ARR in the source: "Not in source", never $0', async () => {
    const v = await detail(await createDemoWorld(), 'C-102');
    expect(v.metrics.arr).toEqual({ kind: 'not-in-source', text: 'Not in source' });
    expect(v.metrics.arrNote).toBe('The scenario gives no ARR for this commitment');
    expect(v.metrics.consequence).toBe('Not in source');
    expect(JSON.stringify(v)).not.toContain('$0');
  });

  it('an ARR edit never shows its amounts in the timeline', async () => {
    const world = makeWorld();
    const created = await createCommitment(world.deps, EDITOR, {
      customerName: 'Initech',
      title: 'Invoicing',
      dueDate: '2027-03-01',
      arr: 9_500_000,
      ownerAccountId: 'acct-owner-1',
    });
    if (!created.ok) throw new Error(created.error.message);
    const { updateCommitment } = await import('../../../src/application/ledger-service');
    await updateCommitment(world.deps, EDITOR, created.value.id, created.value.rowVersion, {
      arr: 12_300_000,
    });
    const r = await getCommitmentView(world.deps, VIEWER, created.value.id);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value.timeline.map((t) => t.title)).toContain('Edited');
    const wire = JSON.stringify(r.value);
    expect(wire).not.toContain('12300000');
    expect(wire).not.toContain('9500000');
    expect(wire).not.toContain('123,000');
  });
});

describe('C-102 through delivery and acceptance', () => {
  it('step 7: delivered, waiting for the customer, not forecast any more', async () => {
    const v = await detail(await demoAtStep(7), 'C-102');
    expect(v.lifecycleState).toBe('DELIVERED_PENDING_ACCEPTANCE');
    expect(v.status).toMatchObject({
      risk: null,
      riskNote: 'Not forecast while Delivered, pending acceptance',
      acceptance: 'Awaiting response',
    });
    expect(v.sentence).toBe(
      'Delivered Dec 16, 2026, 61 days before the contract date, and waiting for the customer to confirm.',
    );
    expect(v.metrics.slackLabel).toBe('Delivery');
    expect(v.nextStep.text).toBe(
      'Waiting for Globex Logistics to confirm the delivery in their JSM portal.',
    );
    expect(v.timeline.map((t) => t.title)).toEqual(
      expect.arrayContaining([
        'Delivery detected',
        'Acceptance requested in Jira Service Management',
      ]),
    );
    expect(v.lifecycleTracker.stages.map((s) => s.state)).toEqual([
      'done',
      'done',
      'current',
      'todo',
    ]);
  });

  it('step 9: fulfilled; the customer is shown by role, never by account id', async () => {
    const v = await detail(await demoAtStep(9), 'C-102');
    expect(v.lifecycleState).toBe('FULFILLED');
    expect(v.status.acceptance).toBe('Accepted');
    expect(v.sentence).toBe(
      'Delivered Dec 16, 2026 and confirmed by the customer on Dec 16, 2026. The promise was kept, 61 days before the contract date.',
    );
    expect(v.acceptanceText).toBe(
      'Confirmed by the Globex Logistics contact on Dec 16, 2026 in the JSM portal.',
    );
    const confirmed = v.timeline.find((t) => t.title === 'Customer confirmed delivery');
    expect(confirmed).toMatchObject({
      actor: 'Customer contact',
      actorIsAccount: false,
      provenance: 'Customer',
    });
    expect(JSON.stringify(v.timeline)).not.toContain(DEMO.customer);
    expect(v.lifecycleTracker.stages.map((s) => s.state)).toEqual([
      'done',
      'done',
      'done',
      'current',
    ]);
    expect(v.nextStep.action.kind).toBe('none');
  });
});

describe('other states', () => {
  it('not found', async () => {
    const d = await createDemoWorld();
    const r = await getCommitmentView(d.world.deps, ED, '00000000-0000-4000-8000-00000000dead');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('NOT_FOUND');
  });

  it('a draft has no delta and asks to be activated; a waived promise has none either', async () => {
    const world = makeWorld();
    const created = await createCommitment(world.deps, EDITOR, {
      customerName: 'Initech',
      title: 'Invoicing',
      dueDate: '2027-03-01',
      ownerAccountId: 'acct-owner-1',
    });
    if (!created.ok) throw new Error(created.error.message);
    const draft = await getCommitmentView(world.deps, EDITOR, created.value.id);
    if (!draft.ok) throw new Error(draft.error.message);
    expect(draft.value).toMatchObject({
      sentence: 'This promise is a Draft and is not evaluated until it is activated.',
      delta: null,
      deltaLabels: null,
      nextStep: { action: { kind: 'activate', label: 'Activate' } },
      status: { risk: null, riskNote: 'Not forecast while Draft' },
      metrics: { arr: { kind: 'not-set', text: 'Not set' }, consequence: 'Not set' },
    });

    const active = await activateCommitment(
      world.deps,
      EDITOR,
      created.value.id,
      created.value.rowVersion,
    );
    if (!active.ok) throw new Error(active.error.message);
    const waived = await waiveCommitment(
      world.deps,
      EDITOR,
      created.value.id,
      active.value.rowVersion,
      'Customer descoped the feature',
    );
    if (!waived.ok) throw new Error(waived.error.message);
    const w = await getCommitmentView(world.deps, EDITOR, created.value.id);
    if (!w.ok) throw new Error(w.error.message);
    expect(w.value.delta).toBeNull();
    expect(w.value.lifecycleTracker).toEqual({
      waived: true,
      stages: [
        { label: 'Draft', state: 'todo' },
        { label: 'Active', state: 'todo' },
        { label: 'Delivered, pending acceptance', state: 'todo' },
        { label: 'Fulfilled', state: 'todo' },
      ],
    });
    expect(w.value.timeline.find((t) => t.title === 'Waived')?.explanation).toBe(
      'Customer descoped the feature',
    );
  });

  it('Jira unavailable: Unknown, never healthy, and the evidence says it cannot read the work', async () => {
    const d = await createDemoWorld();
    await simulateJiraUnavailable(d, true);
    const v = await detail(d, 'C-101');
    expect(v.status.risk?.label).toBe('Unknown');
    expect(v.metrics.slack?.figure).toBe('No slack');
    expect(v.metrics.slack?.words).toMatch(/^Forecast unavailable/);
    expect(v.delta?.markers.map((m) => m.kind)).not.toContain('forecast');
    expect(v.evidence[0]).toMatchObject({
      jiraStatus: 'Kept cannot read this work item',
      dueDate: 'Unavailable',
      fixVersion: 'Unavailable',
    });
    expect(v.evidenceNote).toBe(
      'Jira did not respond. These rows show what Kept last knew about the links.',
    );
    expect(v.nextStep.text).toContain("Kept can't read the linked work (PLAT-12)");
  });

  it('work Kept can read but that carries no date: Unknown, and the advice is to add a date, not about access (seen live)', async () => {
    const d = await createDemoWorld();
    d.jira.issues['PLAT-12'] = issue({ issueId: '10001', issueKey: 'PLAT-12', fixVersions: [] });
    await recomputeCommitment(d.world.deps, {
      commitmentId: REF_ID('C-101'),
      trigger: 'manual_reevaluate',
      correlationId: 'no-dates',
    });
    const v = await detail(d, 'C-101');
    expect(v.status.risk?.label).toBe('Unknown');
    expect(v.nextStep.text).not.toContain("can't read");
    expect(v.nextStep.text).toContain('PLAT-12');
    expect(v.nextStep.text).toMatch(/due date/);
    expect(v.nextStep.text).toMatch(/fix version/);
    expect(v.nextStep.action.kind).toBe('open-issue');
  });

  it('the watch advice follows the configured margin', async () => {
    const d = await createDemoWorld();
    d.world.settings.set(SETTING_KEYS.riskMarginDays, '10');
    const v = await detail(d, 'C-102');
    expect(v.nextStep.text).toBe(
      'Slack is under the 10-day margin. Watch PLAT-20 for date changes.',
    );
  });

  it('unplanned and breached next steps', async () => {
    const d = await createDemoWorld();
    expect((await detail(d, 'C-103')).nextStep.action).toEqual({
      label: 'Link Jira work',
      kind: 'link-work',
      issueKey: null,
    });
    const c105 = await detail(d, 'C-105');
    expect(c105.nextStep.action.kind).toBe('renegotiate');
    expect(c105.sentence).toBe(
      'The promised Dec 10, 2026 passed 6 days ago and the work is not delivered.',
    );
    expect(c105.evidence[0]?.fixVersion).toBe('No fix version');
  });
});
