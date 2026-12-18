/**
 * Slice 2 security tests, run through the same entry point the UI resolver uses
 * (`handleApiRequest`) with the *real* Jira-group authorizer over a fake Jira identity API.
 * They prove server-side enforcement; live Jira group/permission behaviour is BLOCKED (no site).
 */
import { describe, expect, it } from 'vitest';

import { handleApiRequest } from '../../src/application/api';
import type { ApiResponse } from '../../src/application/api';
import type { Deps } from '../../src/application/ports';
import { createJiraAuthorizer } from '../../src/infrastructure/jira/jira-authorizer';
import type { JiraIdentityApi } from '../../src/infrastructure/jira/jira-authorizer';
import { makeWorld } from '../helpers/fakes';
import type { FakeWorld } from '../helpers/fakes';

const ARR = 24_000_000;
const EDITOR_ID = 'acct-editor-1';
const VIEWER_ID = 'acct-viewer-1';
const ADMIN_ID = 'acct-admin-1';

interface Directory {
  groups: Record<string, string[]>;
  admins: string[];
  failGroups: boolean;
  malformed: boolean;
}

function setup(directory: Partial<Directory> = {}): {
  world: FakeWorld;
  deps: (as: string) => Deps;
  dir: Directory;
} {
  const world = makeWorld();
  const dir: Directory = {
    groups: { [EDITOR_ID]: ['kept-editors'], [VIEWER_ID]: ['jira-software-users'] },
    admins: [ADMIN_ID],
    failGroups: false,
    malformed: false,
    ...directory,
  };
  world.settings.set('editor_group', 'kept-editors');
  const deps = (as: string): Deps => {
    const jira: JiraIdentityApi = {
      userGroups: (accountId) => {
        if (dir.failGroups) return Promise.reject(new Error('jira 503'));
        if (dir.malformed) return Promise.resolve({ not: 'an array' });
        return Promise.resolve(
          (dir.groups[accountId] ?? []).map((name) => ({ name, groupId: `id-${name}` })),
        );
      },
      adminPermission: () =>
        Promise.resolve({
          permissions: { ADMINISTER: { havePermission: dir.admins.includes(as) } },
        }),
    };
    return {
      ...world.deps,
      authorizer: createJiraAuthorizer({
        invokerAccountId: as,
        settings: world.deps.settings,
        jira,
        logger: world.deps.logger,
      }),
    };
  };
  return { world, deps, dir };
}

const NEW_COMMITMENT = {
  customerName: 'Acme Health (demo)',
  title: 'Scheduled PDF reports',
  dueDate: '2027-01-31',
  arr: ARR,
  ownerAccountId: 'acct-owner-1',
  sourceRef: 'MSA 4.2',
  description: 'Confidential contract wording',
};

async function call(
  deps: Deps,
  as: unknown,
  name: string,
  payload: unknown = {},
): Promise<ApiResponse> {
  return handleApiRequest(deps, { accountId: as, module: 'GLOBAL_PAGE' }, name, payload);
}

async function seed(s: ReturnType<typeof setup>): Promise<{ id: string; version: number }> {
  const created = await call(s.deps(EDITOR_ID), EDITOR_ID, 'createCommitment', {
    commitment: NEW_COMMITMENT,
  });
  if (!created.ok) throw new Error(`fixture: ${created.error.message}`);
  const data = created.data as { id: string; rowVersion: number };
  const active = await call(s.deps(EDITOR_ID), EDITOR_ID, 'activateCommitment', {
    id: data.id,
    expectedRowVersion: data.rowVersion,
  });
  if (!active.ok) throw new Error(`fixture: ${active.error.message}`);
  return { id: data.id, version: (active.data as { rowVersion: number }).rowVersion };
}

const SENSITIVE = [String(ARR), 'Confidential contract wording', 'MSA 4.2', '"arr"'];

describe('1. an unauthorised user cannot mutate', () => {
  const MUTATIONS: [string, (id: string, v: number) => unknown][] = [
    ['createCommitment', () => ({ commitment: NEW_COMMITMENT })],
    ['updateCommitment', (id, v) => ({ id, expectedRowVersion: v, patch: { consequence: 'x' } })],
    ['activateCommitment', (id, v) => ({ id, expectedRowVersion: v })],
    ['waiveCommitment', (id, v) => ({ id, expectedRowVersion: v, reason: 'because' })],
    [
      'renegotiateCommitment',
      (id, v) => ({ id, expectedRowVersion: v, newDueDate: '2027-06-01', reason: 'r' }),
    ],
    ['reevaluateCommitment', (id) => ({ id })],
    ['previewEvaluation', (id) => ({ id })],
    ['getSettings', () => ({})],
    ['updateSettings', () => ({ settings: { editorGroup: 'jira-software-users' } })],
  ];

  it.each(MUTATIONS)(
    '%s is FORBIDDEN for a non-editor and changes nothing',
    async (name, payload) => {
      const s = setup();
      const { id, version } = await seed(s);
      const auditBefore = s.world.audit.length;
      const stored = JSON.stringify([...s.world.commitments.values()]);

      const r = await call(s.deps(VIEWER_ID), VIEWER_ID, name, payload(id, version));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe('FORBIDDEN');
      expect(s.world.audit).toHaveLength(auditBefore);
      expect(JSON.stringify([...s.world.commitments.values()])).toBe(stored);
      expect(s.world.settings.get('editor_group')).toBe('kept-editors');
    },
  );

  it('an editor (who is not a Jira admin) cannot change settings either', async () => {
    const s = setup();
    const r = await call(s.deps(EDITOR_ID), EDITOR_ID, 'updateSettings', {
      settings: { editorGroup: 'everyone' },
    });
    expect(!r.ok && r.error.code).toBe('FORBIDDEN');
  });
});

describe('2. ARR never reaches an unauthorised user', () => {
  it('is absent from list, detail, history and nested objects (key and value)', async () => {
    const s = setup();
    const { id } = await seed(s);
    const responses = await Promise.all([
      call(s.deps(VIEWER_ID), VIEWER_ID, 'listCommitments', { limit: 100 }),
      call(s.deps(VIEWER_ID), VIEWER_ID, 'getCommitment', { id }),
      call(s.deps(VIEWER_ID), VIEWER_ID, 'getAuditHistory', { id }),
    ]);
    for (const r of responses) {
      expect(r.ok).toBe(true);
      const text = JSON.stringify(r);
      for (const secret of SENSITIVE) expect(text).not.toContain(secret);
      expect(text).not.toMatch(/exposure|beforeJson|afterJson/);
    }
  });

  it('is absent from the V2 view payloads (ledger, detail page, risk queue) for a viewer', async () => {
    const s = setup();
    const { id } = await seed(s);
    for (const [name, payload] of [
      ['getLedgerView', {}],
      ['getCommitmentView', { id }],
      ['getRiskQueue', {}],
    ] as const) {
      const r = await call(s.deps(VIEWER_ID), VIEWER_ID, name, payload);
      expect(r.ok, name).toBe(true);
      const text = JSON.stringify(r);
      // No recorded value and no money figure of any kind for a viewer. The only `arr` key the V2
      // views may carry is the "Restricted" marker, which holds no value and does not say whether
      // one is recorded.
      for (const secret of SENSITIVE.filter((x) => x !== '"arr"'))
        expect(text, name).not.toContain(secret);
      expect(text, name).not.toMatch(/\$\d|exposure|beforeJson|afterJson/);
      expect(text, name).not.toMatch(/"arr":(?!\{"kind":"restricted","text":"Restricted"\})/);
    }
  });

  it('the same V2 payloads do carry ARR for an editor, so the check above is not vacuous', async () => {
    const s = setup();
    const { id } = await seed(s);
    const detail = JSON.stringify(
      await call(s.deps(EDITOR_ID), EDITOR_ID, 'getCommitmentView', { id }),
    );
    expect(detail).toMatch(/\$240,000|24000000/);
  });

  it('is present for an editor (so the redaction above is not vacuous)', async () => {
    const s = setup();
    const { id } = await seed(s);
    const list = JSON.stringify(await call(s.deps(EDITOR_ID), EDITOR_ID, 'listCommitments', {}));
    const history = JSON.stringify(
      await call(s.deps(EDITOR_ID), EDITOR_ID, 'getAuditHistory', { id }),
    );
    expect(list).toContain(String(ARR));
    expect(history).toContain(String(ARR));
  });

  it('is absent from error responses and logs', async () => {
    const s = setup();
    const { id, version } = await seed(s);
    const bad = await call(s.deps(EDITOR_ID), EDITOR_ID, 'updateCommitment', {
      id,
      expectedRowVersion: version,
      patch: { dueDate: '2027-02-30', arr: ARR + 1 },
    });
    expect(bad.ok).toBe(false);
    expect(JSON.stringify(bad)).not.toContain(String(ARR));
    expect(JSON.stringify(s.world.logs)).not.toContain(String(ARR));
  });

  it('a user whose group lookup fails is treated as a non-editor for reads too', async () => {
    const s = setup();
    const { id } = await seed(s);
    s.dir.failGroups = true;
    const r = await call(s.deps(EDITOR_ID), EDITOR_ID, 'getCommitment', { id });
    expect(r.ok).toBe(true);
    for (const secret of SENSITIVE) expect(JSON.stringify(r)).not.toContain(secret);
  });
});

describe('3. the client cannot bypass authorization through parameters', () => {
  const FORGED = {
    accountId: EDITOR_ID,
    caller: { accountId: EDITOR_ID },
    isEditor: true,
    role: 'editor',
    actor: EDITOR_ID,
    editors: [VIEWER_ID],
    context: { accountId: EDITOR_ID },
  };

  it('ignores identity and role fields in the payload', async () => {
    const s = setup();
    const { id, version } = await seed(s);
    const attempts = await Promise.all([
      call(s.deps(VIEWER_ID), VIEWER_ID, 'updateCommitment', {
        ...FORGED,
        id,
        expectedRowVersion: version,
        patch: { consequence: 'x' },
      }),
      call(s.deps(VIEWER_ID), VIEWER_ID, 'createCommitment', {
        ...FORGED,
        commitment: NEW_COMMITMENT,
      }),
      call(s.deps(VIEWER_ID), VIEWER_ID, 'updateSettings', {
        ...FORGED,
        settings: { editorGroup: 'x' },
      }),
    ]);
    for (const r of attempts) expect(!r.ok && r.error.code).toBe('FORBIDDEN');
    const list = await call(s.deps(VIEWER_ID), VIEWER_ID, 'listCommitments', {
      ...FORGED,
      includeArr: true,
    });
    for (const secret of SENSITIVE) expect(JSON.stringify(list)).not.toContain(secret);
  });

  it('the authorizer answers only for the invoking user', async () => {
    const s = setup();
    const authz = s.deps(VIEWER_ID).authorizer;
    expect(await authz.isEditor(EDITOR_ID)).toBe(false); // would be true if asked as that user
    expect(await authz.isEditor(VIEWER_ID)).toBe(false);
    expect(await s.deps(EDITOR_ID).authorizer.isEditor(EDITOR_ID)).toBe(true);
  });

  it.each(['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'nope', ''])(
    'rejects the function name %j',
    async (name) => {
      const s = setup();
      const r = await call(s.deps(EDITOR_ID), EDITOR_ID, name);
      expect(!r.ok && r.error.code).toBe('UNKNOWN_FUNCTION');
    },
  );

  it.each([null, undefined, 42, 'text', [], [1]])(
    'tolerates a non-object payload %j',
    async (payload) => {
      const s = setup();
      const r = await call(s.deps(VIEWER_ID), VIEWER_ID, 'listCommitments', payload);
      expect(r.ok).toBe(true);
    },
  );

  it('validates identifiers and versions before any use case runs', async () => {
    const s = setup();
    for (const payload of [{}, { id: 5 }, { id: '' }, { id: 'x'.repeat(65) }]) {
      const r = await call(s.deps(EDITOR_ID), EDITOR_ID, 'getCommitment', payload);
      expect(!r.ok && r.error.code).toBe('VALIDATION_FAILED');
    }
    const { id } = await seed(s);
    for (const v of [undefined, 0, -1, 1.5, '2', null]) {
      const r = await call(s.deps(EDITOR_ID), EDITOR_ID, 'activateCommitment', {
        id,
        expectedRowVersion: v,
      });
      expect(!r.ok && r.error.field).toBe('expectedRowVersion');
    }
  });
});

describe('4. authorization fails closed', () => {
  it.each([undefined, null, '', 42, {}, 'x'.repeat(129)])(
    'no platform identity (%j) means no access, even to reads',
    async (identity) => {
      const s = setup();
      const r = await call(s.deps(EDITOR_ID), identity, 'listCommitments', {});
      expect(!r.ok && r.error.code).toBe('FORBIDDEN');
    },
  );

  it('a missing caller object is refused', async () => {
    const s = setup();
    const r = await handleApiRequest(s.deps(EDITOR_ID), undefined, 'listCommitments', {});
    expect(!r.ok && r.error.code).toBe('FORBIDDEN');
  });

  it('Jira outage, malformed Jira answer or unset group all mean "not an editor"', async () => {
    const s = setup();
    for (const mutate of [
      () => {
        s.dir.failGroups = true;
      },
      () => {
        s.dir.failGroups = false;
        s.dir.malformed = true;
      },
      () => {
        s.dir.malformed = false;
        s.world.settings.delete('editor_group');
      },
    ]) {
      mutate();
      const who = await call(s.deps(EDITOR_ID), EDITOR_ID, 'whoAmI');
      expect(who.ok && (who.data as { isEditor: boolean }).isEditor).toBe(false);
      const w = await call(s.deps(EDITOR_ID), EDITOR_ID, 'createCommitment', {
        commitment: NEW_COMMITMENT,
      });
      expect(!w.ok && w.error.code).toBe('FORBIDDEN');
    }
    expect(s.world.commitments.size).toBe(0);
  });

  it('group names match case-insensitively and by group id; look-alikes do not match', async () => {
    const s = setup({
      groups: { a: ['KEPT-Editors'], b: ['kept-editors-extra'], c: ['id-kept-editors'] },
    });
    const editor = async (id: string) => {
      const w = await call(s.deps(id), id, 'whoAmI');
      return w.ok && (w.data as { isEditor: boolean }).isEditor;
    };
    expect(await editor('a')).toBe(true);
    expect(await editor('b')).toBe(false);
    s.world.settings.set('editor_group', 'id-kept-editors');
    expect(await editor('c')).toBe(true);
  });

  it('a Jira admin can bootstrap the editor group, after which that group gains edit rights', async () => {
    const s = setup();
    s.world.settings.delete('editor_group');
    expect(
      (await call(s.deps(EDITOR_ID), EDITOR_ID, 'createCommitment', { commitment: NEW_COMMITMENT }))
        .ok,
    ).toBe(false);
    const set = await call(s.deps(ADMIN_ID), ADMIN_ID, 'updateSettings', {
      settings: { editorGroup: 'kept-editors' },
    });
    expect(set.ok).toBe(true);
    expect(
      (await call(s.deps(EDITOR_ID), EDITOR_ID, 'createCommitment', { commitment: NEW_COMMITMENT }))
        .ok,
    ).toBe(true);
    expect(s.world.audit.some((a) => a.type === 'SETTINGS_CHANGED')).toBe(true);
  });

  it('the admin check is false when Jira says so or cannot answer', async () => {
    const s = setup({ admins: [] });
    const who = await call(s.deps(ADMIN_ID), ADMIN_ID, 'whoAmI');
    expect(who.ok && (who.data as { isAdmin: boolean }).isAdmin).toBe(false);
    const broken = s.deps(ADMIN_ID);
    broken.authorizer.isJiraAdmin = () => Promise.reject(new Error('down'));
    const again = await call(broken, ADMIN_ID, 'whoAmI');
    expect(again.ok && (again.data as { isAdmin: boolean }).isAdmin).toBe(false);
  });
});

describe('5. failed operations leave no misleading audit trail', () => {
  it('forbidden, invalid and conflicting writes add no audit event and no pending event', async () => {
    const s = setup();
    const { id, version } = await seed(s);
    const before = s.world.audit.length;

    await call(s.deps(VIEWER_ID), VIEWER_ID, 'updateCommitment', {
      id,
      expectedRowVersion: version,
      patch: { consequence: 'x' },
    });
    await call(s.deps(EDITOR_ID), EDITOR_ID, 'updateCommitment', {
      id,
      expectedRowVersion: version,
      patch: { dueDate: 'garbage' },
    });
    await call(s.deps(EDITOR_ID), EDITOR_ID, 'updateCommitment', {
      id,
      expectedRowVersion: version + 7,
      patch: { consequence: 'y' },
    });
    await call(s.deps(EDITOR_ID), EDITOR_ID, 'waiveCommitment', {
      id,
      expectedRowVersion: version,
      reason: '',
    });

    expect(s.world.audit).toHaveLength(before);
    expect(s.world.pendingAudit.size).toBe(0);
  });

  it('a successful mutation records the real actor, taken from the platform identity', async () => {
    const s = setup();
    const { id, version } = await seed(s);
    await call(s.deps(EDITOR_ID), EDITOR_ID, 'updateCommitment', {
      id,
      expectedRowVersion: version,
      patch: { consequence: 'Updated' },
      actor: 'someone-else',
    });
    const last = s.world.audit.at(-1);
    expect(last?.type).toBe('COMMITMENT_UPDATED');
    expect(last?.actor).toBe(EDITOR_ID);
  });
});

describe('6. unexpected failures do not leak internals', () => {
  it('turns a repository exception into a generic error and logs only safe fields', async () => {
    const s = setup();
    const deps = s.deps(VIEWER_ID);
    deps.commitments.list = () =>
      Promise.reject(new Error(`boom ${String(ARR)} Confidential contract wording`));
    const r = await call(deps, VIEWER_ID, 'listCommitments', {});
    expect(r).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.', field: null },
    });
    expect(JSON.stringify(s.world.logs)).not.toContain(String(ARR));
    expect(JSON.stringify(s.world.logs)).not.toContain('Confidential');
  });
});
