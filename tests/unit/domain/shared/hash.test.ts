import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { canonicalJson, inputsHash, sha256Hex } from '../../../../src/domain/shared/hash';

describe('sha256Hex (pure implementation, no node:crypto in the domain)', () => {
  // Known-answer vectors from FIPS 180-4 / NIST CAVP.
  it.each([
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    [
      'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    ],
  ])('hashes %j correctly', (input, expected) => {
    expect(sha256Hex(input)).toBe(expected);
  });

  it('hashes a million repetitions of "a" correctly (multi-block + padding path)', () => {
    expect(sha256Hex('a'.repeat(1_000_000))).toBe(
      'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0',
    );
  });

  it('matches node:crypto for ASCII, multi-byte UTF-8 and astral-plane input (differential test)', () => {
    const samples = [
      'é',
      'Kept — every promise',
      '日本語のテキスト',
      '😀 emoji \u{1F680} outside the BMP',
      'a'.repeat(55), // 55 bytes: padding fits in one block
      'a'.repeat(56), // 56 bytes: padding spills into a second block
      'a'.repeat(63),
      'a'.repeat(64),
      'a'.repeat(65),
    ];
    for (const s of samples) {
      expect(sha256Hex(s), `input length ${String(s.length)}`).toBe(
        createHash('sha256').update(s, 'utf8').digest('hex'),
      );
    }
  });
});

describe('canonicalJson', () => {
  it('sorts object keys recursively so equal data hashes equally regardless of insertion order', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
    expect(canonicalJson({ a: { c: 3, d: 2 }, b: 1 })).toBe('{"a":{"c":3,"d":2},"b":1}');
  });

  it('preserves array order (order is meaningful)', () => {
    expect(canonicalJson([3, 1, 2])).toBe('[3,1,2]');
  });

  it('serialises null and primitives', () => {
    expect(canonicalJson(null)).toBe('null');
    expect(canonicalJson('x')).toBe('"x"');
    expect(canonicalJson(true)).toBe('true');
  });

  it('rejects values that would make a hash ambiguous', () => {
    expect(() => canonicalJson({ a: undefined })).toThrow(/undefined/);
    expect(() => canonicalJson({ a: Number.NaN })).toThrow(/finite/);
    expect(() => canonicalJson({ a: Number.POSITIVE_INFINITY })).toThrow(/finite/);
  });
});

describe('inputsHash', () => {
  it('is stable for equal inputs and changes when any input changes', () => {
    const a = inputsHash({ due: '2026-06-01', links: [1, 2] });
    const b = inputsHash({ links: [1, 2], due: '2026-06-01' });
    const c = inputsHash({ due: '2026-06-02', links: [1, 2] });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });
});
