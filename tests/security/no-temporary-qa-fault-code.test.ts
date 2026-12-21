/**
 * Tripwire (ADR 0023, D4). The development-only fault instrumentation used for the live crash tests
 * (one-shot fault hooks, the arming function and the index-lag probes) lives OUTSIDE this repository
 * and is applied to a throwaway copy of the working tree. If any of it reaches the shipped tree, the
 * Forge app would carry a function that can hang production claims, so this test fails.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** Identifiers and log events that exist only in the temporary fault build. */
const FORBIDDEN = [
  'armQaFault',
  'qaProbeCreate',
  'qaProbePoll',
  'qaRows',
  'qaMarkers',
  'qaSchema',
  'qaFaultStatus',
  'applyQaFault',
  'createFaultHook',
  'registerQaFunctions',
  'traceExecutor',
  '_qa_fault',
  '_qa_probe_batch',
  'qa_fault.',
  'qa_probe.',
  'FAULT_POINTS',
  'BEFORE_FENCE',
  'AFTER_FENCE_BEFORE_SEND',
  'AFTER_SEND_BEFORE_RECORD',
  'MARKER_COLLISION',
] as const;

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

const shipped = [...filesUnder(join(ROOT, 'src')), join(ROOT, 'manifest.yml')];

describe('no temporary QA fault code in the shipped tree', () => {
  it('finds source files to scan (the scan itself is not vacuous)', () => {
    expect(shipped.length).toBeGreaterThan(50);
  });

  it('carries none of the temporary fault, probe or arming identifiers', () => {
    const hits: string[] = [];
    for (const file of shipped) {
      const text = readFileSync(file, 'utf8');
      for (const token of FORBIDDEN) {
        if (text.includes(token)) hits.push(`${relative(ROOT, file)}: ${token}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it('has no file named like the temporary instrumentation', () => {
    const named = shipped
      .map((file) => relative(ROOT, file))
      .filter((file) => /(^|[\\/])qa-(fault|resolvers)\./.test(file));
    expect(named).toEqual([]);
  });
});
