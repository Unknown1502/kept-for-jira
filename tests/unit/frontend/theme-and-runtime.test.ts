import { describe, expect, it, vi } from 'vitest';

import { createFailure } from '../../../src/frontend/diagnostics';
import type { FailureFields } from '../../../src/frontend/diagnostics';
import { installRuntimeCapture } from '../../../src/frontend/runtime-errors';
import type { ListenerTarget } from '../../../src/frontend/runtime-errors';
import { enableHostTheme } from '../../../src/frontend/theme';

function reporter(): {
  reports: FailureFields[];
  report: (f: FailureFields) => ReturnType<typeof createFailure>;
} {
  const reports: FailureFields[] = [];
  return {
    reports,
    report: (f) => {
      reports.push(f);
      return createFailure(f, new Date('2026-12-17T10:00:00Z'), 'KEPT-0000000D');
    },
  };
}

describe('enableHostTheme', () => {
  it('reports "enabled" when the host enables theming', async () => {
    const r = reporter();
    expect(await enableHostTheme(() => Promise.resolve(), 100, r.report)).toBe('enabled');
    expect(r.reports).toEqual([]);
  });

  it('falls back quietly outside Forge, where there is no bridge', async () => {
    const r = reporter();
    const outcome = await enableHostTheme(
      () =>
        Promise.reject(new Error('Unable to establish a connection with the Custom UI bridge.')),
      100,
      r.report,
    );
    expect(outcome).toBe('unavailable');
    expect(r.reports).toEqual([]);
  });

  it('falls back and records any other failure, including a synchronous throw', async () => {
    const r = reporter();
    const outcome = await enableHostTheme(
      () => {
        throw new Error('host refused');
      },
      100,
      r.report,
    );
    expect(outcome).toBe('unavailable');
    expect(r.reports[0]).toMatchObject({ step: 'theme' });
  });

  it('gives up on a host that never answers instead of blocking start-up', async () => {
    vi.useFakeTimers();
    try {
      const r = reporter();
      const pending = enableHostTheme(() => new Promise<void>(() => undefined), 2500, r.report);
      await vi.advanceTimersByTimeAsync(2501);
      expect(await pending).toBe('timeout');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not leave an unhandled rejection when a late answer fails after the timeout', async () => {
    vi.useFakeTimers();
    try {
      const r = reporter();
      let fail: (e: Error) => void = () => undefined;
      const pending = enableHostTheme(
        () => new Promise<void>((_, reject) => (fail = reject)),
        10,
        r.report,
      );
      await vi.advanceTimersByTimeAsync(11);
      expect(await pending).toBe('timeout');
      fail(new Error('late'));
      await vi.advanceTimersByTimeAsync(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

function fakeTarget(): ListenerTarget & {
  fire: (type: string, event: unknown) => void;
  count: () => number;
} {
  const handlers = new Map<string, Set<(e: unknown) => void>>();
  return {
    addEventListener: (type, fn) => {
      const set = handlers.get(type) ?? new Set();
      set.add(fn);
      handlers.set(type, set);
    },
    removeEventListener: (type, fn) => {
      handlers.get(type)?.delete(fn);
    },
    fire: (type, event) => {
      handlers.get(type)?.forEach((fn) => {
        fn(event);
      });
    },
    count: () => [...handlers.values()].reduce((n, s) => n + s.size, 0),
  };
}

describe('installRuntimeCapture', () => {
  it('reports uncaught errors as runtime failures, not as failed requests', () => {
    const t = fakeTarget();
    const r = reporter();
    installRuntimeCapture(t, r.report);
    t.fire('error', { error: new TypeError('x is not a function'), message: 'ignored' });
    expect(r.reports[0]).toMatchObject({
      step: 'runtime',
      category: 'runtime',
      code: 'TypeError',
      retryable: false,
    });
  });

  it('falls back to the event message when there is no error object', () => {
    const t = fakeTarget();
    const r = reporter();
    installRuntimeCapture(t, r.report);
    t.fire('error', { message: 'Script error.' });
    expect(r.reports[0]?.message).toBe('Script error.');
  });

  it('reports unhandled rejections, including a failed dynamic import as an asset', () => {
    const t = fakeTarget();
    const r = reporter();
    installRuntimeCapture(t, r.report);
    t.fire('unhandledrejection', { reason: new Error('boom') });
    t.fire('unhandledrejection', {
      reason: new TypeError('Failed to fetch dynamically imported module: https://cdn/a.js?x=1'),
    });
    t.fire('unhandledrejection', null);
    expect(r.reports[0]).toMatchObject({ category: 'runtime', message: 'boom' });
    expect(r.reports[1]).toMatchObject({ category: 'asset', code: 'MODULE_LOAD' });
    expect(r.reports).toHaveLength(3);
  });

  it('reports a script or stylesheet that failed to load with its file name only', () => {
    const t = fakeTarget();
    const r = reporter();
    installRuntimeCapture(t, r.report);
    t.fire('error', {
      target: {
        tagName: 'SCRIPT',
        src: 'https://cdn.example/app/assets/index-AB12.js?token=secret',
      },
    });
    t.fire('error', { target: { tagName: 'LINK', href: 'https://cdn.example/a/style.css#x' } });
    t.fire('error', { target: { tagName: 'IMG' } });
    expect(r.reports.map((x) => x.message)).toEqual([
      'Could not load script index-AB12.js.',
      'Could not load link style.css.',
      'Could not load img a resource.',
    ]);
    expect(JSON.stringify(r.reports)).not.toContain('secret');
    expect(r.reports.every((x) => x.category === 'asset')).toBe(true);
  });

  it('only listens: it does not stop the browser from also showing the error', () => {
    const t = fakeTarget();
    const r = reporter();
    installRuntimeCapture(t, r.report);
    const event = { error: new Error('x'), preventDefault: vi.fn() };
    t.fire('error', event);
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it('removes its listeners when uninstalled', () => {
    const t = fakeTarget();
    const off = installRuntimeCapture(t, reporter().report);
    expect(t.count()).toBe(2);
    off();
    expect(t.count()).toBe(0);
  });
});
