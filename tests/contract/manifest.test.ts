import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

import { LEDGER_MODULE_KEY } from '../../src/frontend/issue-view-model';
import { parseRoute, SUBPAGES } from '../../src/frontend/routes';

interface FnModule {
  key: string;
  handler: string;
  timeoutSeconds?: number;
}
interface Manifest {
  app: { runtime: { name: string }; id?: string; licensing?: unknown };
  permissions?: { external?: unknown; scopes?: string[] };
  resources?: { key: string; path: string }[];
  modules: {
    'jira:globalPage'?: {
      key: string;
      resource: string;
      render?: string;
      resolver?: { function: string };
      pages?: { title: string; route: string }[];
    }[];
    function: FnModule[];
    consumer: { key: string; queue: string; function: string }[];
    trigger: { key: string; function: string; events: string[] }[];
    scheduledTrigger: { key: string; function: string; interval: string }[];
    sql: { key: string; engine: string }[];
  };
}

const root = resolve(__dirname, '../..');
const manifest = parse(readFileSync(resolve(root, 'manifest.yml'), 'utf8')) as Manifest;

/** Where `npm run build:ui` writes the Custom UI bundle (see vite.ui.config.ts). */
const BUILD_DIR = 'static/kept-ui';

describe('manifest.yml contract', () => {
  it('runs on a supported Forge Node runtime', () => {
    expect(['nodejs22.x', 'nodejs24.x', 'nodejs26.x']).toContain(manifest.app.runtime.name);
  });

  it('declares no egress or external permissions (Runs-on-Atlassian posture)', () => {
    expect(manifest.permissions?.external).toBeUndefined();
    expect(JSON.stringify(manifest)).not.toMatch(/remote|fetch|egress|https?:\/\//i);
  });

  it('provisions Forge SQL with the mysql engine', () => {
    expect(manifest.modules.sql).toEqual([{ key: 'main', engine: 'mysql' }]);
  });

  it('points every function handler at an existing source module exporting that function', () => {
    for (const fn of manifest.modules.function) {
      const [modulePath, exportName] = [
        fn.handler.slice(0, fn.handler.lastIndexOf('.')),
        fn.handler.slice(fn.handler.lastIndexOf('.') + 1),
      ];
      expect(modulePath, `${fn.key} module path must not contain dots`).not.toContain('.');
      const file = resolve(root, 'src', `${modulePath}.ts`);
      expect(existsSync(file), `${fn.handler} -> ${file}`).toBe(true);
      expect(readFileSync(file, 'utf8')).toMatch(
        new RegExp(String.raw`export (async function|function|const) ${exportName}\b`),
      );
    }
  });

  it('wires triggers, consumers and schedules only to declared functions', () => {
    const keys = new Set(manifest.modules.function.map((f) => f.key));
    for (const m of [
      ...manifest.modules.consumer,
      ...manifest.modules.trigger,
      ...manifest.modules.scheduledTrigger,
    ]) {
      expect(keys.has(m.function), `${m.key} -> ${m.function}`).toBe(true);
    }
  });

  it('runs migrations on install/upgrade through the queue, with the long timeout on the consumer', () => {
    const trigger = manifest.modules.trigger.find((t) => t.function === 'migration-enqueue');
    expect(trigger?.events).toEqual(['avi:forge:installed:app', 'avi:forge:upgraded:app']);
    const consumer = manifest.modules.consumer[0];
    expect(consumer?.queue).toBe('schema-migration-queue');
    const fn = manifest.modules.function.find((f) => f.key === consumer?.function);
    expect(fn?.timeoutSeconds).toBe(900);
  });

  it('uses the same queue name in the manifest and in the code that pushes to it', () => {
    for (const file of [
      'src/functions/triggers/lifecycle-trigger.ts',
      'src/functions/scheduled/daily-reconciliation.ts',
    ]) {
      expect(readFileSync(resolve(root, file), 'utf8')).toContain(
        `'${manifest.modules.consumer[0]?.queue ?? ''}'`,
      );
    }
  });

  it('stays within the 5 scheduled-trigger platform limit', () => {
    expect(manifest.modules.scheduledTrigger.length).toBeLessThanOrEqual(5);
  });

  it('reports personal data from its own daily schedule, with room to scan and erase (ADR 0024)', () => {
    const schedule = manifest.modules.scheduledTrigger.find(
      (t) => t.function === 'personal-data-report',
    );
    expect(schedule?.interval).toBe('day');
    const fn = manifest.modules.function.find((f) => f.key === 'personal-data-report');
    expect(fn?.handler).toBe('functions/scheduled/personal-data-report.personalDataReport');
    expect(fn?.timeoutSeconds).toBe(300);
  });

  it('serves the ledger as a Custom UI global page backed by the resolver function', () => {
    const page = manifest.modules['jira:globalPage']?.[0];
    // Custom UI: no `render: native`, and the resource is a built folder (not a source file).
    expect(page?.render).toBeUndefined();
    const fnKeys = new Set(manifest.modules.function.map((f) => f.key));
    expect(fnKeys.has(page?.resolver?.function ?? '')).toBe(true);
    const resource = manifest.resources?.find((r) => r.key === page?.resource);
    expect(resource, 'page resource is declared').toBeDefined();
    expect(resource?.path).toBe(BUILD_DIR);
  });

  it('registers the Commitments and Risk subpages the app routes (one globalPage, pages only)', () => {
    const globalPages = manifest.modules['jira:globalPage'] ?? [];
    expect(globalPages).toHaveLength(1);
    const page = globalPages[0];
    expect(page?.key).toBe(LEDGER_MODULE_KEY);
    expect(page?.pages).toEqual(SUBPAGES.map((p) => ({ title: p.title, route: p.route })));
    expect(page as Record<string, unknown>).not.toHaveProperty('sections');
    // every registered route resolves to a screen of the app, and distinct routes to distinct screens
    const screens = (page?.pages ?? []).map((p) => parseRoute(`/${p.route}`).name);
    expect(screens).toEqual(['ledger', 'risk']);
  });

  it('every function the frontend calls is defined by the resolver API', () => {
    const api = readFileSync(resolve(root, 'src/application/api.ts'), 'utf8');
    const dir = resolve(root, 'src/frontend');
    const called = new Set<string>();
    for (const f of readdirSync(dir).filter((n) => /\.tsx?$/.test(n))) {
      for (const m of readFileSync(resolve(dir, f), 'utf8').matchAll(
        /callApi<[^>]*(?:<[^>]*>)?[^>]*>\(\s*'([A-Za-z]+)'/g,
      )) {
        if (m[1] !== undefined) called.add(m[1]);
      }
    }
    expect(called.size).toBeGreaterThan(10);
    for (const name of called) expect(api, `${name} is called by the UI`).toContain(`${name}:`);
    for (const name of ['getLedgerView', 'getCommitmentView', 'getRiskQueue', 'getIssueContext'])
      expect(called.has(name) || name === 'getIssueContext', `${name} is used`).toBe(true);
  });

  it('requests exactly the scopes the adapters use (Jira work/user, JSM request read/write, personal-data reporting)', () => {
    expect(manifest.permissions?.scopes).toEqual([
      'read:jira-user',
      'read:jira-work',
      'write:jira-work',
      'read:servicedesk-request',
      'write:servicedesk-request',
      'report:personal-data',
    ]);
    expect(
      manifest.permissions?.scopes?.some((scope) => /^(delete|manage|admin):/.test(scope)),
    ).toBe(false);
    // The single write call site is the derived property; nothing else may PUT/POST/DELETE to Jira.
    const gateway = readFileSync(
      resolve(root, 'src/infrastructure/jira/forge-jira-gateway.ts'),
      'utf8',
    );
    const writes = [...gateway.matchAll(/method: '(PUT|POST|DELETE|PATCH)'/g)].map((m) => m[1]);
    // POST x2 = read-only search/jql and the owner-notification comment; PUT/DELETE = the property
    expect(writes.sort()).toEqual(['DELETE', 'POST', 'POST', 'PUT']);
    expect(gateway).toContain('/comment');
    expect(gateway).toContain('/rest/api/3/search/jql');
    // The single JSM write is raising the acceptance request, as the app identity, never as a user.
    const jsm = readFileSync(resolve(root, 'src/infrastructure/jsm/forge-jsm-gateway.ts'), 'utf8');
    expect([...jsm.matchAll(/method: '(PUT|POST|DELETE|PATCH)'/g)].map((m) => m[1])).toEqual([
      'POST',
    ]);
    expect(jsm).toContain('/rest/servicedeskapi/request');
    expect(jsm).toMatch(/asApp\(\)\.requestJira\(route`\/rest\/servicedeskapi\/request`/);
  });

  it('declares the portal acceptance module: customers only, same bundle, shared resolver', () => {
    const modules = manifest.modules as unknown as Record<
      string,
      {
        key: string;
        resource?: string;
        render?: string;
        resolver?: { function: string };
        title?: string;
        unlicensedAccess?: string[];
      }[]
    >;
    const portal = modules['jiraServiceManagement:portalRequestDetail'] ?? [];
    expect(portal).toHaveLength(1);
    expect(portal[0]?.key).toBe('kept-portal-acceptance');
    expect(portal[0]?.render).toBeUndefined();
    expect(portal[0]?.title).toBeTruthy();
    // never anonymous, never "unlicensed": only the portal customer role
    expect(portal[0]?.unlicensedAccess).toEqual(['customer']);
    expect(manifest.modules.function.map((f) => f.key)).toContain(portal[0]?.resolver?.function);
    expect(portal[0]?.resource).toBe(manifest.modules['jira:globalPage']?.[0]?.resource);
    // the portal request comes from the platform context, never from the payload
    const resolver = readFileSync(resolve(root, 'src/functions/resolver.ts'), 'utf8');
    expect(resolver).toContain("'jiraServiceManagement:portalRequestDetail'");
  });

  it('declares the kept-commitments entity property with the documented JQL aliases', () => {
    const props = (
      manifest.modules as unknown as {
        'jira:entityProperty'?: {
          propertyKey: string;
          entityType: string;
          values: { path: string; type: string; searchAlias: string }[];
        }[];
      }
    )['jira:entityProperty'];
    expect(props).toHaveLength(1);
    expect(props?.[0]?.propertyKey).toBe('kept-commitments');
    expect(props?.[0]?.entityType).toBe('issue');
    expect(props?.[0]?.values.map((v) => [v.searchAlias, v.type, v.path])).toEqual([
      ['keptActive', 'number', 'active'],
      ['keptDue', 'date', 'due'],
      ['keptStatus', 'string', 'status'],
    ]);
  });

  it('declares the issue-context panel: Custom UI, the same bundle, the shared resolver', () => {
    const modules = manifest.modules as unknown as Record<
      string,
      {
        key: string;
        resource?: string;
        render?: string;
        resolver?: { function: string };
        title?: string;
        label?: string;
      }[]
    >;
    const panels = modules['jira:issueContext'] ?? [];
    expect(panels).toHaveLength(1);
    const panel = panels[0];
    expect(panel?.key).toBe('kept-issue-panel');
    expect(panel?.render).toBeUndefined();
    expect(panel?.title).toBeTruthy();
    expect(panel?.label).toBeTruthy();
    expect(manifest.modules.function.map((f) => f.key)).toContain(panel?.resolver?.function);
    const resource = manifest.resources?.find((r) => r.key === panel?.resource);
    expect(resource?.path).toBe(BUILD_DIR);
    // One bundle serves both modules; it chooses the surface from the platform's context.
    expect(manifest.resources?.map((r) => r.key)).toEqual(['kept-ui']);
    expect(panel?.resource).toBe(manifest.modules['jira:globalPage']?.[0]?.resource);
  });

  it('builds the Custom UI into the folder the manifest serves, with relative asset URLs', () => {
    const vite = readFileSync(resolve(root, 'vite.ui.config.ts'), 'utf8');
    expect(vite).toContain("'static/kept-ui'");
    expect(vite).toContain("base: './'");
    expect(readFileSync(resolve(root, '.gitignore'), 'utf8')).toMatch(/^static\/$/m);
  });

  it('module keys are unique across the whole manifest and every resource is used', () => {
    const keys = Object.values(manifest.modules)
      .flat()
      .map((m) => (m as { key: string }).key);
    expect(new Set(keys).size).toBe(keys.length);
    const used = new Set(
      Object.values(manifest.modules)
        .flat()
        .map((m) => (m as { resource?: string }).resource)
        .filter((r): r is string => r !== undefined),
    );
    for (const r of manifest.resources ?? [])
      expect(used.has(r.key), `${r.key} is unused`).toBe(true);
  });

  it('the resolver defines every function the panel and the ledger call', () => {
    const api = readFileSync(resolve(root, 'src/application/api.ts'), 'utf8');
    for (const name of ['getIssueContext', 'simulateSlip', 'whoAmI']) {
      expect(api).toContain(`${name}:`);
    }
    const resolver = readFileSync(resolve(root, 'src/functions/resolver.ts'), 'utf8');
    expect(resolver).toContain('API_FUNCTIONS');
  });

  it('subscribes to exactly the Jira events Kept consumes, one trigger and one handler each', () => {
    const triggers = manifest.modules.trigger.filter((t) =>
      t.events.some((e) => e.startsWith('avi:jira:')),
    );
    const events = triggers.flatMap((t) => t.events).sort();
    expect(events).toEqual([
      'avi:jira:deleted:issue',
      'avi:jira:deleted:version',
      'avi:jira:merged:version',
      'avi:jira:released:version',
      'avi:jira:unreleased:version',
      'avi:jira:updated:issue',
      'avi:jira:updated:version',
    ]);
    for (const t of triggers) expect(t.events).toHaveLength(1);
    const handlers = new Map(manifest.modules.function.map((f) => [f.key, f.handler]));
    const source = readFileSync(resolve(root, 'src/functions/triggers/jira-events.ts'), 'utf8');
    for (const t of triggers) {
      const handler = handlers.get(t.function) ?? '';
      expect(handler, t.key).toMatch(/^functions\/triggers\/jira-events\.\w+$/);
      expect(source).toContain(`export const ${handler.split('.').pop() ?? ''} =`);
    }
    // not subscribed on purpose (documented): created issues, issue links, version moves/archives
    expect(events.join()).not.toMatch(/created|issuelink|moved|archived/);
  });

  it('the recompute consumer matches the queue the producer pushes to (@forge/events 3.x `function` form)', () => {
    const consumer = manifest.modules.consumer.find((c) => c.key === 'recompute-consumer');
    expect(consumer?.queue).toBe('recompute-queue');
    expect(readFileSync(resolve(root, 'src/infrastructure/forge-queue.ts'), 'utf8')).toContain(
      "RECOMPUTE_QUEUE = 'recompute-queue'",
    );
    const fn = manifest.modules.function.find(
      (f) => f.key === (consumer as { function?: string } | undefined)?.function,
    );
    expect(fn?.handler).toBe('functions/consumers/recompute-consumer.handler');
    expect(fn?.timeoutSeconds).toBeLessThanOrEqual(900);
    expect(consumer).not.toHaveProperty('resolver'); // the pre-v2 form is not used
    const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies['@forge/events']).toMatch(/^3\./);
  });

  it('has exactly two scheduled triggers: the daily sweep (every repair) and the personal-data report (ADR 0024)', () => {
    expect(manifest.modules.scheduledTrigger.map((t) => t.function)).toEqual([
      'daily-reconciliation',
      'personal-data-report',
    ]);
  });

  it('the daily trigger runs the sweep (which also repairs the audit outbox)', () => {
    expect(
      readFileSync(resolve(root, 'src/functions/scheduled/daily-reconciliation.ts'), 'utf8'),
    ).toContain('dailySweep');
  });
});
