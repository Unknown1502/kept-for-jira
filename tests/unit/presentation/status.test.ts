import { describe, expect, it } from 'vitest';

import type { LifecycleState } from '../../../src/domain/commitments/commitment.entity';
import type { EvaluationStatus } from '../../../src/domain/forecast/forecast.types';
import {
  BUCKET_LABEL,
  BUCKET_ORDER,
  bucketOf,
  lifecycleDisplay,
  riskDisplay,
} from '../../../src/application/presentation/status';

const STATUSES: readonly EvaluationStatus[] = [
  'BREACHED',
  'AT_RISK',
  'UNKNOWN',
  'UNPLANNED',
  'WATCH',
  'ON_TRACK',
  'DELIVERED',
];
const LIFECYCLES: readonly LifecycleState[] = [
  'DRAFT',
  'ACTIVE',
  'DELIVERED_PENDING_ACCEPTANCE',
  'FULFILLED',
  'WAIVED',
];

describe('risk display: glyph + word + colour for every status', () => {
  it('every status has its own word and glyph, so colour is never the only signal', () => {
    const shown = STATUSES.map(riskDisplay);
    expect(new Set(shown.map((d) => d.label)).size).toBe(STATUSES.length);
    // Two statuses may share a glyph only if their words differ; check glyph+label pairs are unique.
    expect(new Set(shown.map((d) => `${d.glyph}|${d.label}`)).size).toBe(STATUSES.length);
    for (const d of shown) {
      expect(d.label.length).toBeGreaterThan(0);
      expect(d.iconToken).toMatch(/^color\./);
      expect(d.textToken).toMatch(/^color\.text/);
    }
  });

  it('uses the design wording', () => {
    expect(STATUSES.map((s) => riskDisplay(s).label)).toEqual([
      'Breached',
      'At risk',
      'Unknown',
      'Unplanned',
      'Watch',
      'On track',
      'Delivered',
    ]);
  });

  it('orders by urgency: breached first, delivered last', () => {
    const order = [...STATUSES].sort((a, b) => riskDisplay(a).urgency - riskDisplay(b).urgency);
    expect(order).toEqual(STATUSES);
  });

  it('an unrecognised value falls back to Unknown, never to a healthy state', () => {
    for (const odd of ['', 'on_track', 'HEALTHY', 'constructor', '__proto__']) {
      const d = riskDisplay(odd);
      expect(d.status).toBe('UNKNOWN');
      expect(d.label).toBe('Unknown');
    }
  });
});

describe('lifecycle display', () => {
  it('has a label and glyph for every state', () => {
    for (const s of LIFECYCLES) {
      const d = lifecycleDisplay(s);
      expect(d.state).toBe(s);
      expect(d.label.length).toBeGreaterThan(0);
    }
    expect(lifecycleDisplay('DELIVERED_PENDING_ACCEPTANCE').label).toBe(
      'Delivered, pending acceptance',
    );
  });

  it('orders open promises first, then delivered, draft, fulfilled, waived', () => {
    const order = [...LIFECYCLES].sort(
      (a, b) => lifecycleDisplay(a).urgency - lifecycleDisplay(b).urgency,
    );
    expect(order).toEqual([
      'ACTIVE',
      'DELIVERED_PENDING_ACCEPTANCE',
      'DRAFT',
      'FULFILLED',
      'WAIVED',
    ]);
  });
});

describe('ledger buckets', () => {
  it('forecast risk applies only while Active', () => {
    for (const risk of STATUSES) {
      expect(bucketOf('DRAFT', risk)).toBe('DRAFT');
      expect(bucketOf('WAIVED', risk)).toBe('WAIVED');
      expect(bucketOf('FULFILLED', risk)).toBe('FULFILLED');
      expect(bucketOf('DELIVERED_PENDING_ACCEPTANCE', risk)).toBe('DELIVERED');
    }
    expect(bucketOf('ACTIVE', 'AT_RISK')).toBe('AT_RISK');
    expect(bucketOf('ACTIVE', 'UNKNOWN')).toBe('UNKNOWN');
    // Done work that is still Active (acceptance not yet requested) shows as Delivered.
    expect(bucketOf('ACTIVE', 'DELIVERED')).toBe('DELIVERED');
  });

  it('every bucket bucketOf can return is ordered and labelled', () => {
    const reachable = new Set(LIFECYCLES.flatMap((l) => STATUSES.map((s) => bucketOf(l, s))));
    for (const b of reachable) {
      expect(BUCKET_ORDER).toContain(b);
      expect(BUCKET_LABEL[b].length).toBeGreaterThan(0);
    }
    expect(BUCKET_ORDER.slice(0, 2)).toEqual(['BREACHED', 'AT_RISK']);
    expect(new Set(BUCKET_ORDER).size).toBe(BUCKET_ORDER.length);
  });
});
