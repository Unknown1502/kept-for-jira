import { describe, expect, it } from 'vitest';

import { PersistenceError } from '../../../src/application/errors';
import {
  allocateReference,
  REFERENCE_COUNTER_KEY,
  reserveThrough,
} from '../../../src/application/references';
import { makeWorld } from '../../helpers/fakes';

describe('allocateReference (C-### sequence on a compare-and-set counter)', () => {
  it('starts at C-101 and counts up without gaps', async () => {
    const world = makeWorld();
    const refs = [];
    for (let i = 0; i < 3; i += 1) refs.push(await allocateReference(world.deps, 'acct-editor-1'));
    expect(refs).toEqual(['C-101', 'C-102', 'C-103']);
    expect(world.settings.get(REFERENCE_COUNTER_KEY)).toBe('104');
  });

  it('retries when another writer wins the compare-and-set, and never hands out a number twice', async () => {
    const world = makeWorld();
    // Keep the original, bound to its store, before it is replaced below.
    const cas = world.deps.settings.compareAndSet.bind(world.deps.settings);
    let interfered = false;
    // A competing create takes C-101 between our read and our write, exactly once.
    world.deps.settings.compareAndSet = async (key, expected, next, actor, at) => {
      if (!interfered) {
        interfered = true;
        await cas(key, expected, next, 'acct-other', at);
        return false;
      }
      return cas(key, expected, next, actor, at);
    };
    expect(await allocateReference(world.deps, 'acct-editor-1')).toBe('C-102');
    expect(world.settings.get(REFERENCE_COUNTER_KEY)).toBe('103');
  });

  it('concurrent allocations all receive distinct references', async () => {
    const world = makeWorld();
    const refs = await Promise.all(
      Array.from({ length: 6 }, () => allocateReference(world.deps, 'acct-editor-1')),
    );
    expect(new Set(refs).size).toBe(6);
    expect([...refs].sort()).toEqual(['C-101', 'C-102', 'C-103', 'C-104', 'C-105', 'C-106']);
  });

  it('under contention beyond the retry budget some callers fail loudly, none share a number', async () => {
    const world = makeWorld();
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () => allocateReference(world.deps, 'acct-editor-1')),
    );
    const won = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    const lost = results.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : []));
    expect(new Set(won).size).toBe(won.length);
    expect(won.length + lost.length).toBe(12);
    for (const e of lost) {
      expect(e).toBeInstanceOf(PersistenceError);
      expect((e as PersistenceError).code).toBe('UNAVAILABLE');
    }
    // The counter is exactly one past the last number handed out.
    expect(Number(world.settings.get(REFERENCE_COUNTER_KEY))).toBe(101 + won.length);
  });

  it('gives up after a bounded number of attempts', async () => {
    const world = makeWorld();
    let calls = 0;
    world.deps.settings.compareAndSet = () => {
      calls += 1;
      return Promise.resolve(false);
    };
    await expect(allocateReference(world.deps, 'acct-editor-1')).rejects.toMatchObject({
      code: 'UNAVAILABLE',
    });
    expect(calls).toBe(8);
  });

  it('refuses to continue from a corrupt counter instead of reusing numbers', async () => {
    for (const bad of ['abc', '50', '100', '1.5', '', '1e400', '-101']) {
      const world = makeWorld();
      world.settings.set(REFERENCE_COUNTER_KEY, bad);
      await expect(allocateReference(world.deps, 'acct-editor-1')).rejects.toMatchObject({
        code: 'CORRUPT_ROW',
      });
      expect(world.settings.get(REFERENCE_COUNTER_KEY)).toBe(bad);
    }
  });
});

describe('reserveThrough (after fixed seed references)', () => {
  it('moves the counter past the reference, so the next allocation follows it', async () => {
    const world = makeWorld();
    await reserveThrough(world.deps, 'C-105', 'system:seed');
    expect(await allocateReference(world.deps, 'acct-editor-1')).toBe('C-106');
  });

  it('never moves the counter back', async () => {
    const world = makeWorld();
    world.settings.set(REFERENCE_COUNTER_KEY, '200');
    await reserveThrough(world.deps, 'C-105', 'system:seed');
    expect(world.settings.get(REFERENCE_COUNTER_KEY)).toBe('200');
  });

  it('ignores something that is not a reference', async () => {
    const world = makeWorld();
    await reserveThrough(world.deps, 'PLAT-12', 'system:seed');
    expect(world.settings.has(REFERENCE_COUNTER_KEY)).toBe(false);
  });

  it('retries a lost compare-and-set and gives up after the budget', async () => {
    const world = makeWorld();
    let calls = 0;
    world.deps.settings.compareAndSet = () => {
      calls += 1;
      return Promise.resolve(false);
    };
    await expect(reserveThrough(world.deps, 'C-105', 'system:seed')).rejects.toMatchObject({
      code: 'UNAVAILABLE',
    });
    expect(calls).toBe(8);
  });
});
