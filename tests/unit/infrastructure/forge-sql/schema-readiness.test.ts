import { describe, expect, it } from 'vitest';

import { MIGRATIONS } from '../../../../src/infrastructure/forge-sql/migrations';
import {
  createSchemaReadiness,
  DISPATCH_MIGRATIONS,
} from '../../../../src/infrastructure/forge-sql/schema-readiness';
import { createMarkerSource } from '../../../../src/infrastructure/random-marker';
import { isRequestMarker } from '../../../../src/domain/commitments/acceptance-marker';

const names = (list: readonly string[]) => list.map((name) => ({ name }));

describe('schema readiness (ADR 0023: fail closed, v018 is mandatory)', () => {
  it('requires exactly v014 to v018, and they are real, shipped migration names', () => {
    expect(DISPATCH_MIGRATIONS).toHaveLength(5);
    const shipped = MIGRATIONS.map((m) => m.name);
    for (const name of DISPATCH_MIGRATIONS) expect(shipped).toContain(name);
    expect(DISPATCH_MIGRATIONS.map((n) => n.slice(0, 4))).toEqual([
      'v014',
      'v015',
      'v016',
      'v017',
      'v018',
    ]);
  });

  it('is ready only when every required migration is listed as applied', async () => {
    const all = createSchemaReadiness({
      list: () => Promise.resolve(names(MIGRATIONS.map((m) => m.name))),
    });
    expect(await all.dispatchReady()).toBe(true);
  });

  it('is NOT ready when only the unique index (v018) is missing', async () => {
    const withoutIndex = DISPATCH_MIGRATIONS.slice(0, 4);
    const readiness = createSchemaReadiness({ list: () => Promise.resolve(names(withoutIndex)) });
    expect(await readiness.dispatchReady()).toBe(false);
  });

  it('is NOT ready when any column migration is missing', async () => {
    for (const missing of DISPATCH_MIGRATIONS) {
      const present = DISPATCH_MIGRATIONS.filter((n) => n !== missing);
      const readiness = createSchemaReadiness({ list: () => Promise.resolve(names(present)) });
      expect(await readiness.dispatchReady()).toBe(false);
    }
  });

  it('is NOT ready on an empty ledger or an unreadable one (table missing, timeout)', async () => {
    expect(await createSchemaReadiness({ list: () => Promise.resolve([]) }).dispatchReady()).toBe(
      false,
    );
    const broken = createSchemaReadiness({
      list: () => Promise.reject(new Error('no such table')),
    });
    expect(await broken.dispatchReady()).toBe(false);
  });

  it('remembers only a positive answer, so a migration that lands later is noticed', async () => {
    let applied: readonly string[] = [];
    let calls = 0;
    const readiness = createSchemaReadiness({
      list: () => {
        calls += 1;
        return Promise.resolve(names(applied));
      },
    });
    expect(await readiness.dispatchReady()).toBe(false);
    expect(await readiness.dispatchReady()).toBe(false);
    expect(calls).toBe(2);
    applied = DISPATCH_MIGRATIONS;
    expect(await readiness.dispatchReady()).toBe(true);
    expect(await readiness.dispatchReady()).toBe(true);
    expect(calls).toBe(3);
  });
});

describe('request marker source', () => {
  it('draws 12 uppercase hexadecimal characters that the domain accepts', () => {
    const next = createMarkerSource();
    for (let i = 0; i < 200; i += 1) {
      const marker = next();
      expect(marker).toMatch(/^[0-9A-F]{12}$/);
      expect(isRequestMarker(marker)).toBe(true);
    }
  });

  it('zero-pads every byte and upper-cases the result', () => {
    const next = createMarkerSource((bytes) => {
      bytes.set([0x00, 0x0a, 0xff, 0x01, 0xab, 0x10]);
      return bytes;
    });
    expect(next()).toBe('000AFF01AB10');
  });

  it('uses the secure generator by default: 200 draws never repeat', () => {
    const next = createMarkerSource();
    const seen = new Set(Array.from({ length: 200 }, () => next()));
    expect(seen.size).toBe(200);
  });
});
