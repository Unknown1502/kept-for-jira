/**
 * The labelled demo clock (ADR 0011): only synthetic records are evaluated "as of" the demo date;
 * genuine records and every timestamp stay on real time. covers: R6
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { handleApiRequest } from '../../../src/application/api';
import {
  DEMO_CLOCK_KEY,
  demoSuffix,
  evaluationDay,
  parseDemoDate,
  readDemoClock,
} from '../../../src/application/demo-clock';
import { resetDemoData } from '../../../src/application/demo-environment';
import {
  activateCommitment,
  createCommitment,
  linkIssue,
} from '../../../src/application/ledger-service';
import { getCommitmentView } from '../../../src/application/presentation/commitment-view';
import { getLedgerView } from '../../../src/application/presentation/ledger-view';
import { recomputeCommitment } from '../../../src/application/recompute';
import { getSettings, updateSettings } from '../../../src/application/settings-service';
import { dateOnly } from '../../helpers/builders';
import { createDemoWorld, DEMO, REF_ID } from '../../helpers/demo-world';
import { makeWorld } from '../../helpers/fakes';
import type { FakeWorld } from '../../helpers/fakes';
import { ADMIN, EDITOR } from '../../helpers/scenario';

const ORACLE: Readonly<Record<string, string>> = {
  'C-101': 'ON_TRACK',
  'C-104': 'ON_TRACK',
  'C-102': 'WATCH',
  'C-103': 'UNPLANNED',
  'C-105': 'BREACHED',
};
const LATER = '2027-02-20';
const nb = (s: string): string => s.replace(/^(\w{3}) /, '$1 ');
const status = (w: FakeWorld, ref: string) => w.commitments.get(REF_ID(ref))?.riskStatus;

async function realLinkedCommitment(w: FakeWorld, editor: { accountId: string }): Promise<string> {
  const created = await createCommitment(w.deps, editor, {
    customerName: 'Acme Health',
    title: 'Scheduled PDF reports',
    dueDate: '2027-01-31',
    arr: 24_000_000,
    ownerAccountId: 'acct-owner-1',
    sourceRef: 'MSA 4.2',
  });
  if (!created.ok) throw new Error(created.error.message);
  const active = await activateCommitment(
    w.deps,
    editor,
    created.value.id,
    created.value.rowVersion,
  );
  if (!active.ok) throw new Error(active.error.message);
  const linked = await linkIssue(w.deps, editor, created.value.id, 'PLAT-12', 'PRIMARY');
  if (!linked.ok) throw new Error(linked.error.message);
  await recomputeCommitment(w.deps, {
    commitmentId: created.value.id,
    trigger: 'test',
    correlationId: 'real',
  });
  return created.value.id;
}

describe('validation of the demo date', () => {
  it('accepts a real calendar date, and blank or null as "off"', () => {
    expect(parseDemoDate('2026-12-16')).toEqual({ ok: true, value: '2026-12-16' });
    expect(parseDemoDate('')).toEqual({ ok: true, value: null });
    expect(parseDemoDate(null)).toEqual({ ok: true, value: null });
  });

  it.each([
    ['2026-02-30'],
    ['16/12/2026'],
    ['tomorrow'],
    [20261216],
    ['1999-12-31'],
    ['2101-01-01'],
    [{}],
  ])('rejects %j and stores nothing', async (value) => {
    expect(parseDemoDate(value).ok).toBe(false);
    const w = makeWorld();
    const r = await updateSettings(w.deps, ADMIN, { demoClockDate: value });
    expect(!r.ok && r.error.code).toBe('VALIDATION_FAILED');
    expect(!r.ok && r.error.field).toBe('demoClockDate');
    expect(w.settings.has(DEMO_CLOCK_KEY)).toBe(false);
    expect(w.audit).toHaveLength(0);
  });

  it('an administrator sets it, it is audited, and it persists until turned off', async () => {
    const w = makeWorld();
    const set = await updateSettings(w.deps, ADMIN, { demoClockDate: '2026-12-16' });
    expect(set.ok && set.value.demoClockDate).toBe('2026-12-16');
    expect(w.audit.map((a) => a.type)).toEqual(['SETTINGS_CHANGED']);
    expect(w.audit[0]?.afterJson).toContain('"demo_clock_date":"2026-12-16"');
    const reread = await getSettings(w.deps, ADMIN);
    expect(reread.ok && reread.value.demoClockDate).toBe('2026-12-16');
    const off = await updateSettings(w.deps, ADMIN, { demoClockDate: '' });
    expect(off.ok && off.value.demoClockDate).toBeNull();
    expect(await readDemoClock(w.deps)).toBeNull();
  });

  it('a corrupt stored value fails closed to real time', async () => {
    const w = makeWorld();
    w.settings.set(DEMO_CLOCK_KEY, 'not-a-date');
    expect(await readDemoClock(w.deps)).toBeNull();
    expect(w.logs.some((l) => l.event === 'demo_clock.unreadable')).toBe(true);
  });
});

describe('only synthetic records follow the demo clock', () => {
  it('genuine records are evaluated on the real day; synthetic ones on the demo date', () => {
    const w = makeWorld();
    const real = { isSynthetic: false };
    const demo = { isSynthetic: true };
    expect(evaluationDay(w.deps, real, dateOnly('2026-12-16'))).toBe('2026-12-12');
    expect(evaluationDay(w.deps, demo, dateOnly('2026-12-16'))).toBe('2026-12-16');
    expect(evaluationDay(w.deps, demo, null)).toBe('2026-12-12');
  });

  it('with the real clock two months later, the demo rows still match the oracle', async () => {
    const d = await createDemoWorld({ realDay: LATER });
    for (const [ref, expected] of Object.entries(ORACLE))
      expect(status(d.world, ref)).toBe(expected);
  });

  it('a genuine twin of C-101 (same due date, same epic) is judged on the real day', async () => {
    const d = await createDemoWorld({ realDay: LATER });
    const realId = await realLinkedCommitment(d.world, { accountId: DEMO.editor });
    // Real day Feb 20, 2027 is past the Jan 31 due date: breached. The demo twin is on track.
    expect(d.world.commitments.get(realId)?.riskStatus).toBe('BREACHED');
    expect(status(d.world, 'C-101')).toBe('ON_TRACK');
  });

  it('turning the demo clock off moves synthetic rows back to real time', async () => {
    const d = await createDemoWorld({ realDay: LATER });
    await updateSettings(d.world.deps, { accountId: DEMO.admin }, { demoClockDate: '' });
    await recomputeCommitment(d.world.deps, {
      commitmentId: REF_ID('C-101'),
      trigger: 'test',
      correlationId: 'off',
    });
    expect(status(d.world, 'C-101')).toBe('BREACHED');
  });

  it('setting a demo date on a ledger of genuine records changes no evaluation', async () => {
    const w = makeWorld();
    w.behaviour.resolvable.set('PLAT-12', { issueId: '10001', issueKey: 'PLAT-12' });
    const id = await realLinkedCommitment(w, EDITOR);
    const before = { evaluations: w.evaluations.length, status: w.commitments.get(id)?.riskStatus };
    await updateSettings(w.deps, ADMIN, { demoClockDate: '2030-01-01' });
    await recomputeCommitment(w.deps, {
      commitmentId: id,
      trigger: 'test',
      correlationId: 'again',
    });
    expect(w.evaluations.length).toBe(before.evaluations);
    expect(w.commitments.get(id)?.riskStatus).toBe(before.status);
  });
});

describe('timestamps stay real', () => {
  it('audit events, evaluations and links carry the real instant, never the demo date', async () => {
    const d = await createDemoWorld({ realDay: LATER });
    const real = d.world.clock.now();
    expect(real.startsWith(LATER)).toBe(true);
    expect(d.world.audit.length).toBeGreaterThan(0);
    for (const e of d.world.audit) expect(e.at).toBe(real);
    for (const e of d.world.evaluations) expect(e.computedAt).toBe(real);
    for (const l of d.world.links.values()) expect(l.createdAt).toBe(real);
    await resetDemoData(d.world.deps, { accountId: DEMO.admin }, { confirm: true });
    for (const e of d.world.audit.filter((a) => a.type === 'DEMO_RECORD_REMOVED')) {
      expect(e.at).toBe(real);
    }
  });

  it('the JavaScript clock is never replaced', async () => {
    const nativeNow = Date.now;
    const NativeDate = Date;
    await createDemoWorld({ realDay: LATER });
    expect(Date.now).toBe(nativeNow);
    expect(globalThis.Date).toBe(NativeDate);
  });

  it('no production source patches time or reads the clock outside the injected port', () => {
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(name)) files.push(p);
      }
    };
    walk(join(__dirname, '../../../src'));
    const patch =
      /Date\.now\s*=|globalThis\.Date\s*=|Date\.prototype\.\w+\s*=|useFakeTimers|setSystemTime/;
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(patch);
    const demo = readFileSync(join(__dirname, '../../../src/application/demo-clock.ts'), 'utf8');
    expect(demo).not.toMatch(/\bDate\b(?!Only)/);
    expect(demo).not.toMatch(/settings\.(set|compareAndSet)/);
  });
});

describe('labels', () => {
  it('the banner names the demo clock and its date, and disappears when it is off', async () => {
    const d = await createDemoWorld({ realDay: LATER });
    const who = await handleApiRequest(d.world.deps, { accountId: DEMO.viewer }, 'whoAmI', {});
    expect(who.ok && (who.data as { demoClock: unknown }).demoClock).toEqual({
      label: 'DEMO CLOCK — SYNTHETIC DATA ONLY',
      date: nb('Dec 16, 2026'),
    });
    await updateSettings(d.world.deps, { accountId: DEMO.admin }, { demoClockDate: '' });
    const after = await handleApiRequest(d.world.deps, { accountId: DEMO.viewer }, 'whoAmI', {});
    expect(after.ok && (after.data as { demoClock: unknown }).demoClock).toBeNull();
  });

  it('a production install without demo data shows no demo label anywhere', async () => {
    const w = makeWorld();
    w.behaviour.resolvable.set('PLAT-12', { issueId: '10001', issueKey: 'PLAT-12' });
    const id = await realLinkedCommitment(w, EDITOR);
    const who = await handleApiRequest(w.deps, EDITOR, 'whoAmI', {});
    expect(who.ok && (who.data as { demoClock: unknown }).demoClock).toBeNull();
    const ledger = await getLedgerView(w.deps, EDITOR, {});
    expect(ledger.ok && ledger.value.demoClock).toBeNull();
    const view = await getCommitmentView(w.deps, EDITOR, id);
    expect(JSON.stringify(view)).not.toMatch(/demo clock|DEMO CLOCK|simulated/i);
  });

  it('synthetic detail says "as of" the demo date; the genuine record never does', async () => {
    const d = await createDemoWorld({ realDay: LATER });
    const realId = await realLinkedCommitment(d.world, { accountId: DEMO.editor });
    const editor = { accountId: DEMO.editor };
    const demo = await getCommitmentView(d.world.deps, editor, REF_ID('C-101'));
    expect(demo.ok && demo.value.status.evaluated).toBe(
      `${nb('Feb 20, 2027')} · as of ${nb('Dec 16, 2026')} on the demo clock · after simulated events`,
    );
    const real = await getCommitmentView(d.world.deps, editor, realId);
    expect(real.ok && real.value.status.evaluated).toBe(
      `${nb('Feb 20, 2027')} · after simulated events`,
    );
    const ledger = await getLedgerView(d.world.deps, editor, {});
    expect(ledger.ok && ledger.value.demoClock).toEqual({
      label: 'DEMO CLOCK — SYNTHETIC DATA ONLY',
      date: nb('Dec 16, 2026'),
    });
  });

  it('the suffix never presents the demo date as when something happened', () => {
    const day = dateOnly('2027-02-20');
    const demo = dateOnly('2026-12-16');
    expect(demoSuffix(day, demo, false)).toBe('');
    expect(demoSuffix(day, null, true)).toBe('');
    expect(demoSuffix(demo, demo, true)).toBe(' · demo clock');
    expect(demoSuffix(day, demo, true)).toBe(` · as of ${nb('Dec 16, 2026')} on the demo clock`);
  });
});
