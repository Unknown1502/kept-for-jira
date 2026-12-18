import { describe, expect, it } from 'vitest';

import { createJiraReleaseDirectory } from '../../../../src/infrastructure/jira/jira-releases';
import { FakeGateway, ok, status } from '../../../helpers/fake-jira-gateway';

const logger = { info: () => undefined, warn: () => undefined, error: () => undefined };
const dir = (g: FakeGateway) =>
  createJiraReleaseDirectory({
    gateway: g,
    invokerAccountId: 'acct-1',
    sleep: () => Promise.resolve(),
    logger,
  });

describe('Jira release directory', () => {
  it('lists versions as the calling user with their real release state and date', async () => {
    const g = new FakeGateway();
    g.projectVersions.set(
      'PLAT',
      ok([
        { id: '10', name: '4.2', released: false, archived: false, releaseDate: '2027-01-15' },
        { id: '11', name: '4.1', released: true, archived: false, releaseDate: '2026-11-01' },
        { id: '12', name: 'Next', released: false, archived: false },
      ]),
    );
    const r = await dir(g).list('acct-1', 'PLAT');
    expect(r).toEqual({
      ok: true,
      truncated: false,
      versions: [
        { id: '10', name: '4.2', released: false, archived: false, releaseDate: '2027-01-15' },
        { id: '11', name: '4.1', released: true, archived: false, releaseDate: '2026-11-01' },
        { id: '12', name: 'Next', released: false, archived: false, releaseDate: null },
      ],
    });
    expect(g.calls).toEqual([{ op: 'listProjectVersions', actor: 'user', arg: 'PLAT' }]);
  });

  it('refuses a project key that is not a Jira key before it can reach a URL', async () => {
    const g = new FakeGateway();
    for (const bad of ['plat', '../x', 'PLAT/versions', 'A', '']) {
      expect(await dir(g).list('acct-1', bad)).toEqual({ ok: false, reason: 'NOT_FOUND' });
    }
    expect(g.calls).toHaveLength(0);
  });

  it('answers only for the invoking user', async () => {
    const g = new FakeGateway();
    expect(await dir(g).list('someone-else', 'PLAT')).toEqual({
      ok: false,
      reason: 'FETCH_FAILED',
    });
    expect(g.calls).toHaveLength(0);
  });

  it('keeps permission, missing project, throttling and failure apart', async () => {
    const g = new FakeGateway();
    g.projectVersions.set('AAA', status(403));
    g.projectVersions.set('BBB', status(404));
    g.projectVersions.set('CCC', status(500));
    expect(await dir(g).list('acct-1', 'AAA')).toEqual({ ok: false, reason: 'PERMISSION_DENIED' });
    expect(await dir(g).list('acct-1', 'BBB')).toEqual({ ok: false, reason: 'NOT_FOUND' });
    expect(await dir(g).list('acct-1', 'CCC')).toEqual({ ok: false, reason: 'FETCH_FAILED' });
  });

  it('a malformed answer or a date it cannot read is a failed read, never "no date"', async () => {
    const g = new FakeGateway();
    g.projectVersions.set('AAA', ok({ not: 'an array' }));
    g.projectVersions.set('BBB', ok([{ id: '1', name: 'x', releaseDate: '15/01/2027' }]));
    g.projectVersions.set('CCC', ok([{ id: 'abc', name: 'x' }]));
    for (const key of ['AAA', 'BBB', 'CCC']) {
      expect(await dir(g).list('acct-1', key)).toEqual({ ok: false, reason: 'FETCH_FAILED' });
    }
  });

  it('truncates a very large project and says so', async () => {
    const g = new FakeGateway();
    g.projectVersions.set(
      'BIG',
      ok(Array.from({ length: 250 }, (_, i) => ({ id: String(i + 1), name: `v${String(i)}` }))),
    );
    const r = await dir(g).list('acct-1', 'BIG');
    expect(r.ok && r.versions.length).toBe(200);
    expect(r.ok && r.truncated).toBe(true);
  });
});
