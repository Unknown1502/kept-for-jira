import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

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

  it('serves the ledger as a native UI Kit global page backed by the resolver function', () => {
    const page = manifest.modules['jira:globalPage']?.[0];
    expect(page?.render).toBe('native');
    const fnKeys = new Set(manifest.modules.function.map((f) => f.key));
    expect(fnKeys.has(page?.resolver?.function ?? '')).toBe(true);
    const resource = manifest.resources?.find((r) => r.key === page?.resource);
    expect(resource, 'page resource is declared').toBeDefined();
    expect(existsSync(resolve(root, resource?.path ?? 'missing'))).toBe(true);
  });

  it('requests only the read scopes the authorizer needs (least privilege, no write scopes)', () => {
    expect(manifest.permissions?.scopes).toEqual(['read:jira-user', 'read:jira-work']);
    expect(
      manifest.permissions?.scopes?.some((scope) => /^(write|delete|manage):/.test(scope)),
    ).toBe(false);
  });

  it('the daily trigger runs the sweep (which also repairs the audit outbox)', () => {
    expect(
      readFileSync(resolve(root, 'src/functions/scheduled/daily-reconciliation.ts'), 'utf8'),
    ).toContain('dailySweep');
  });
});
