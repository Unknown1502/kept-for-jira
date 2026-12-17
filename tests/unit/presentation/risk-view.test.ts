import { describe, expect, it } from 'vitest';

import { getRiskQueue } from '../../../src/application/presentation/risk-view';
import type { RiskQueueView } from '../../../src/application/presentation/risk-view';
import { SETTING_KEYS } from '../../../src/application/support';
import { makeWorld } from '../../helpers/fakes';
import { EDITOR } from '../../helpers/scenario';
import {
  createDemoWorld,
  DEMO,
  demoAtStep,
  simulateJiraUnavailable,
} from '../../helpers/demo-world';
import type { DemoWorld } from '../../helpers/demo-world';

const ED: { accountId: string } = { accountId: DEMO.editor };
const VIEWER = { accountId: DEMO.viewer };

async function queue(d: DemoWorld, who = ED): Promise<RiskQueueView> {
  const r = await getRiskQueue(d.world.deps, who);
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}

const refsOf = (v: RiskQueueView) =>
  Object.fromEntries(v.groups.map((g) => [g.status, g.items.map((i) => i.reference)]));

describe('risk queue (demo step 1)', () => {
  it('groups worst first, each item with why and one next action', async () => {
    const v = await queue(await createDemoWorld());
    expect(refsOf(v)).toEqual({
      BREACHED: ['C-105'],
      AT_RISK: [],
      UNKNOWN: [],
      UNPLANNED: ['C-103'],
      WATCH: ['C-102'],
    });
    expect(v.groups.find((g) => g.status === 'AT_RISK')?.empty).toBe(
      'No forecast is after its contract date.',
    );
    const item = (ref: string) => v.groups.flatMap((g) => g.items).find((i) => i.reference === ref);
    expect(item('C-105')).toMatchObject({
      why: 'The contract date passed and the linked work is not delivered.',
      dates: 'Dec 10, 2026 → No forecast',
      slack: { figure: '6 days past due' },
      action: { label: 'Renegotiate', kind: 'renegotiate', issueKey: null },
    });
    expect(item('C-103')?.action).toEqual({
      label: 'Link Jira work',
      kind: 'link-work',
      issueKey: null,
    });
    expect(item('C-102')).toMatchObject({
      dates: 'Feb 15, 2027 → Feb 10, 2027',
      action: { label: 'Preview a slip', kind: 'preview-slip', issueKey: 'PLAT-20' },
    });
    // Fulfilled, healthy and draft promises are not in the queue.
    expect(JSON.stringify(refsOf(v))).not.toMatch(/C-101|C-104/);
  });

  it('lists each recorded ARR on one scale for editors, never a sum', async () => {
    const v = await queue(await createDemoWorld());
    expect(v.arr).toEqual([
      {
        reference: 'C-103',
        customerName: 'Initech',
        text: '$95,000',
        scalePct: 100,
        note: 'C-103 · Unplanned',
        token: 'color.border.bold',
      },
      {
        reference: 'C-105',
        customerName: 'Umbrella Retail',
        text: '$60,000',
        scalePct: 63,
        note: 'C-105 · Breached · exposed',
        token: 'color.icon.danger',
      },
    ]);
    expect(v.arrNote).toBe(
      'Each recorded value on one scale. Kept does not add them into an exposure total. C-102 has no ARR recorded and is not listed.',
    );
    // $95,000 + $60,000 is never shown.
    expect(JSON.stringify(v)).not.toContain('155,000');
  });

  it('a viewer gets no ARR list, no note and restricted cells', async () => {
    const v = await queue(await createDemoWorld(), VIEWER);
    expect(v.canEdit).toBe(false);
    // Omitted, not null: null ARR means "not recorded" elsewhere, and non-editors get no ARR key.
    expect(v).not.toHaveProperty('arr');
    expect(v.arrNote).toBeNull();
    for (const g of v.groups) for (const i of g.items) expect(i.arr.kind).toBe('restricted');
    const wire = JSON.stringify(v);
    for (const banned of ['95,000', '60,000', '9500000', '6000000'])
      expect(wire).not.toContain(banned);
  });

  it('upcoming contract dates in the next 90 days, nearest first', async () => {
    const v = await queue(await createDemoWorld());
    expect(v.upcoming.map((u) => [u.reference, u.date, u.relative])).toEqual([
      ['C-101', 'Jan 31, 2027', 'in 46 days'],
      ['C-102', 'Feb 15, 2027', 'in 61 days'],
      ['C-103', 'Mar 1, 2027', 'in 75 days'],
      ['C-104', 'Mar 15, 2027', 'in 89 days'],
    ]);
  });
});

describe('after the version move (demo step 3)', () => {
  it('C-101 moves to At risk and the forecast changes are listed', async () => {
    const v = await queue(await demoAtStep(3));
    expect(refsOf(v)['AT_RISK']).toEqual(['C-101']);
    const c101 = v.groups.flatMap((g) => g.items).find((i) => i.reference === 'C-101');
    expect(c101?.action).toEqual({
      label: 'Open PLAT-12 context',
      kind: 'open-issue',
      issueKey: 'PLAT-12',
    });
    expect(v.forecastChanges).toEqual([
      {
        reference: 'C-101',
        customerName: 'Acme Health',
        before: 'Jan 15, 2027',
        after: 'Feb 12, 2027',
        now: 'Now At risk, −12 days',
      },
      {
        reference: 'C-104',
        customerName: 'Globex Logistics',
        before: 'Jan 15, 2027',
        after: 'Feb 12, 2027',
        now: 'Now On track, +31 days',
      },
    ]);
    expect(v.arr?.[0]).toMatchObject({ reference: 'C-101', note: 'C-101 · At risk · exposed' });
  });
});

describe('configuration and outages', () => {
  it('group wording follows the configured margin and unplanned window', async () => {
    const d = await createDemoWorld();
    d.world.settings.set(SETTING_KEYS.riskMarginDays, '10');
    d.world.settings.set(SETTING_KEYS.unplannedWindowDays, '120');
    const v = await queue(d);
    expect(v.groups.find((g) => g.status === 'WATCH')?.explanation).toBe(
      'Slack under the 10-day risk margin',
    );
    const c103 = v.groups.flatMap((g) => g.items).find((i) => i.reference === 'C-103');
    expect(c103?.why).toBe('No Jira work is linked and the contract date is within 120 days.');
  });

  it('Jira unavailable: linked promises queue as Unknown with the reason', async () => {
    const d = await createDemoWorld();
    await simulateJiraUnavailable(d, true);
    const v = await queue(d);
    expect(refsOf(v)['UNKNOWN']).toEqual(expect.arrayContaining(['C-101', 'C-102', 'C-104']));
    for (const i of v.groups.find((g) => g.status === 'UNKNOWN')?.items ?? []) {
      expect(i.why).toMatch(/^Kept could not read the linked work/);
      expect(i.dates).toMatch(/→ No forecast$/);
      expect(i.action.kind).toBe('link-work');
    }
  });
});

describe('the four state dimensions per item (shared chips)', () => {
  const items = (v: RiskQueueView) => v.groups.flatMap((g) => g.items);

  it('carries lifecycle, acceptance and Jira with Jira’s own status words', async () => {
    const v = await queue(await createDemoWorld());
    const c105 = items(v).find((i) => i.reference === 'C-105');
    expect(c105).toMatchObject({
      lifecycle: { label: 'Active' },
      acceptance: 'Not requested',
      jira: [{ key: 'PLAT-31', status: 'In Progress' }],
    });
    // Unplanned work has nothing linked: an empty list, never an invented key.
    expect(items(v).find((i) => i.reference === 'C-103')?.jira).toEqual([]);
  });

  it('keeps the keys and no status when Jira cannot be read', async () => {
    const d = await createDemoWorld();
    d.world.deps.facts.read = () => Promise.reject(new Error('Jira down'));
    const v = await queue(d);
    expect(
      items(v)
        .find((i) => i.reference === 'C-105')
        ?.jira.map((j) => j.status),
    ).toEqual([null]);
  });

  it('a viewer gets the same dimensions and no ARR value', async () => {
    const v = await queue(await createDemoWorld(), VIEWER);
    expect(items(v).every((i) => i.arr.kind !== 'value')).toBe(true);
    expect(JSON.stringify(v)).not.toMatch(/\$\d/);
  });
});

describe('a fresh install with no commitments', () => {
  it('reports zero tracked commitments, so the page can say so instead of "all clear"', async () => {
    const fresh = makeWorld();
    const r = await getRiskQueue(fresh.deps, EDITOR);
    expect(r.ok && r.value.tracked).toBe(0);
    expect(r.ok && r.value.groups.flatMap((g) => g.items)).toEqual([]);
  });

  it('counts every commitment, not only the ones in the queue', async () => {
    const v = await queue(await createDemoWorld());
    expect(v.tracked).toBeGreaterThanOrEqual(v.groups.flatMap((g) => g.items).length);
  });
});
