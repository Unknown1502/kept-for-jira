import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { parseCsv } from '../../../src/application/csv-import';
import { downloadText } from '../../../src/frontend/download';
import { IMPORT_TEMPLATE_FILENAME, importTemplateCsv } from '../../../src/frontend/import-view';

/**
 * The browser pieces `downloadText` touches (Blob, object URLs, an anchor in the body), recorded so
 * the test can check what file the person would get. There is no DOM test environment in this
 * repo; these stand-ins implement only what the helper uses.
 */
interface FakeAnchor {
  href: string;
  download: string;
  rel: string;
  clicked: number;
  inBody: boolean;
  click: () => void;
  remove: () => void;
}

let blobs: { parts: string[]; type: string }[];
let anchors: FakeAnchor[];
let revoked: string[];

beforeEach(() => {
  vi.useFakeTimers();
  blobs = [];
  anchors = [];
  revoked = [];
  // Called with `new`: a plain function constructor records what the file would contain.
  vi.stubGlobal(
    'Blob',
    vi.fn(function fakeBlob(parts: string[], options: { type: string }) {
      blobs.push({ parts, type: options.type });
    }),
  );
  vi.stubGlobal('URL', {
    createObjectURL: () => `blob:kept/${String(blobs.length)}`,
    revokeObjectURL: (url: string) => {
      revoked.push(url);
    },
  });
  vi.stubGlobal('document', {
    createElement: (tag: string) => {
      expect(tag).toBe('a');
      const a: FakeAnchor = {
        href: '',
        download: '',
        rel: '',
        clicked: 0,
        inBody: false,
        click: () => {
          a.clicked += 1;
        },
        remove: () => {
          a.inBody = false;
        },
      };
      anchors.push(a);
      return a;
    },
    body: {
      appendChild: (a: FakeAnchor) => {
        a.inBody = true;
      },
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('downloadText (CSV export and the import template)', () => {
  it('hands the browser one UTF-8 CSV with a byte-order mark, under the given name', () => {
    expect(downloadText('kept-ledger-2026-12-18.csv', 'a,b\r\n1,2\r\n')).toBe(true);
    expect(blobs).toEqual([{ parts: ['\uFEFFa,b\r\n1,2\r\n'], type: 'text/csv;charset=utf-8' }]);
    expect(anchors).toHaveLength(1);
    expect(anchors[0]).toMatchObject({
      href: 'blob:kept/1',
      download: 'kept-ledger-2026-12-18.csv',
      rel: 'noopener',
      clicked: 1,
      inBody: false,
    });
  });

  it('frees the file URL shortly after, not before the browser reads it', () => {
    downloadText('x.csv', 'a\r\n');
    expect(revoked).toEqual([]);
    vi.advanceTimersByTime(1000);
    expect(revoked).toEqual(['blob:kept/1']);
  });

  it('reports false, never a thrown error, when the frame refuses', () => {
    vi.stubGlobal('URL', {
      createObjectURL: () => {
        throw new Error('blocked by sandbox');
      },
      revokeObjectURL: () => undefined,
    });
    expect(downloadText('x.csv', 'a\r\n')).toBe(false);
    expect(anchors).toHaveLength(0);
  });

  it('the downloaded template, mark included, reads back as the same header row', () => {
    downloadText(IMPORT_TEMPLATE_FILENAME, importTemplateCsv());
    const file = blobs[0]?.parts.join('') ?? '';
    expect(file.startsWith('\uFEFF')).toBe(true);
    expect(parseCsv(file.slice(1))).toEqual(parseCsv(importTemplateCsv()));
    expect(anchors[0]?.download).toBe('kept-commitments-template.csv');
  });
});
