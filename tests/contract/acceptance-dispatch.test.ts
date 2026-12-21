/**
 * ADR 0023 (J3): structural guarantees of the acceptance dispatch path that no behavioural test can
 * show by running it, because they are about code that must not exist.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

import { DISPATCHED_LEASE_MS, REQUESTING_LEASE_MS } from '../../src/application/acceptance-claim';

const root = resolve(__dirname, '../..');

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sources(full));
    else if (/\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

const SRC = sources(resolve(root, 'src'));
const rel = (f: string) => relative(root, f).replaceAll('\\', '/');
const text = (f: string) => readFileSync(f, 'utf8');
/** The code of a file without its comments, so prose cannot satisfy or break a scan. */
const code = (f: string) =>
  text(f)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('the dispatch ticket', () => {
  it('is constructed only by the SQL repository that ran the fence', () => {
    const makers = SRC.filter((f) => /new\s+DispatchTicket\s*\(/.test(code(f))).map(rel);
    expect(makers).toEqual(['src/infrastructure/forge-sql/ledger-repositories.ts']);
  });

  it('cannot be satisfied by an object literal (nominal, via a private field)', () => {
    expect(code(resolve(root, 'src/application/dispatch-ticket.ts'))).toMatch(/#fenced/);
  });
});

describe('the create call', () => {
  it('is reached from exactly one place, and only after the fence', () => {
    const callers = SRC.filter((f) => /acceptanceGateway\s*\.\s*dispatch\s*\(/.test(code(f))).map(
      rel,
    );
    expect(callers).toEqual(['src/application/acceptance-request.ts']);
    const body = code(resolve(root, 'src/application/acceptance-request.ts'));
    const fence = body.search(/acceptances\s*\.\s*fence\s*\(/);
    const send = body.search(/acceptanceGateway\s*\.\s*dispatch\s*\(/);
    expect(fence).toBeGreaterThan(-1);
    expect(send).toBeGreaterThan(fence);
    expect(body.match(/acceptanceGateway\s*\.\s*dispatch\s*\(/g)).toHaveLength(1);
  });

  it('is never retried by the application: no loop or retry helper wraps it', () => {
    const body = code(resolve(root, 'src/application/acceptance-request.ts'));
    expect(body).not.toMatch(/withRetry|retry\(/i);
    // The function that makes the call holds nothing but the call.
    const start = body.indexOf('async function sendOnce');
    expect(start).toBeGreaterThan(-1);
    const rest = body.slice(start + 1);
    const next = rest.search(/\n(async function|function|export)\s/);
    const sender = rest.slice(0, next === -1 ? undefined : next);
    expect(sender).toMatch(/acceptanceGateway\s*\.\s*dispatch\s*\(/);
    expect(sender).not.toMatch(/\b(for|while|do)\b\s*[({]/);
    expect(sender.match(/\bawait\b/g)).toHaveLength(1);
  });

  it('the old pre-create JSM search (blind to requests the app raised) is gone', () => {
    for (const f of SRC)
      expect(code(f), rel(f)).not.toMatch(/findRequests|createRequest\s*\(\s*\{[^}]*searchTerm/);
  });
});

describe('the lease outlives the longest function that can reach the create', () => {
  const manifest = parse(readFileSync(resolve(root, 'manifest.yml'), 'utf8')) as {
    modules: { function: { key: string; timeoutSeconds?: number }[] };
  };
  const DEFAULT_TIMEOUT_S = 25; // the Forge default for a function with no `timeoutSeconds`
  // Functions that can run ensureAcceptanceRequested: the UI resolver (Editor re-evaluate), the
  // recompute queue consumer, and the daily reconciliation.
  const REACH = ['kept-resolver', 'recompute-run', 'daily-reconciliation'];

  it('names functions that exist', () => {
    const keys = manifest.modules.function.map((f) => f.key);
    for (const k of REACH) expect(keys).toContain(k);
  });

  it('lease is longer than every such function’s timeout, so an owner cannot outlive its fence', () => {
    for (const key of REACH) {
      const fn = manifest.modules.function.find((f) => f.key === key);
      const seconds = fn?.timeoutSeconds ?? DEFAULT_TIMEOUT_S;
      expect(DISPATCHED_LEASE_MS, key).toBeGreaterThan(seconds * 1000);
    }
  });

  it('the pre-send lease is shorter than the post-send lease and long enough for a preflight', () => {
    expect(REQUESTING_LEASE_MS).toBeGreaterThanOrEqual(60_000);
    expect(REQUESTING_LEASE_MS).toBeLessThan(DISPATCHED_LEASE_MS);
  });
});
