import { describe, expect, it } from 'vitest';

import { DRIFT_HISTORY_LIMIT, getForecastDrift } from '../../../src/application/forecast-drift';
import type { StoredEvaluation } from '../../../src/application/ports';
import type { EvaluationStatus } from '../../../src/domain/forecast/forecast.types';
import { dateOnly, instant } from '../../helpers/builders';
import { activeLinkedCommitment, EDITOR, VIEWER } from '../../helpers/scenario';
import type { FakeWorld } from '../../helpers/fakes';

let n = 0;
function evaluation(
  commitmentId: string,
  day: string,
  forecast: string | null,
  status: EvaluationStatus = 'ON_TRACK',
  snapshot: unknown = {},
): StoredEvaluation {
  n += 1;
  return {
    id: `eval-${String(n)}`,
    commitmentId,
    computedAt: instant(`${day}T10:00:00Z`),
    forecastP50: null,
    forecastP85: null,
    forecastDate: forecast === null ? null : dateOnly(forecast),
    slackDays: null,
    status,
    method: 'TEST',
    inputsHash: `hash-${String(n)}`,
    errorCode: null,
    errorDetail: null,
    snapshotJson: JSON.stringify(snapshot),
  };
}

function seed(world: FakeWorld, rows: readonly StoredEvaluation[]): void {
  world.evaluations.length = 0;
  world.evaluations.push(...rows);
}

describe('getForecastDrift', () => {
  it('with no stored evaluations it says so and invents nothing', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    seed(world, []);
    const r = await getForecastDrift(world.deps, VIEWER, commitment.id);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.state).toBe('NO_HISTORY');
    expect(r.value.sentence).toBe('Insufficient forecast history.');
    expect(r.value.series).toEqual([]);
    expect(r.value.baseline).toBeNull();
    expect(r.value.changes).toEqual([]);
  });

  it('one stored forecast is a baseline only, not a trend', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    seed(world, [evaluation(commitment.id, '2026-12-01', '2027-01-15')]);
    const r = await getForecastDrift(world.deps, VIEWER, commitment.id);
    expect(r.ok && r.value.state).toBe('BASELINE_ONLY');
    if (!r.ok) return;
    expect(r.value.revisions).toBe(0);
    expect(r.value.sentence).toContain('Only one forecast');
    expect(r.value.series).toHaveLength(1);
  });

  it('repeated evaluations of the same date are runs, not revisions', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    seed(world, [
      evaluation(commitment.id, '2026-12-01', '2027-01-15'),
      evaluation(commitment.id, '2026-12-02', '2027-01-15'),
      evaluation(commitment.id, '2026-12-03', '2027-01-15'),
    ]);
    const r = await getForecastDrift(world.deps, VIEWER, commitment.id);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.evaluationRuns).toBe(3);
    expect(r.value.revisions).toBe(0);
    expect(r.value.netDays).toBe(0);
    expect(r.value.sentence).toContain('not revised');
    expect(r.value.sentence).toContain('matches that baseline');
  });

  it('reports real forecast movement, direction and net days against the earliest stored forecast', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    seed(world, [
      evaluation(commitment.id, '2026-12-01', '2027-01-15'),
      evaluation(commitment.id, '2026-12-05', '2027-01-20', 'WATCH'),
      evaluation(commitment.id, '2026-12-09', '2027-01-18', 'WATCH'),
    ]);
    const r = await getForecastDrift(world.deps, VIEWER, commitment.id);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.revisions).toBe(2);
    expect(r.value.forwardDays).toBe(5);
    expect(r.value.backwardDays).toBe(2);
    expect(r.value.netDays).toBe(3);
    expect(r.value.sentence).toBe(
      'Forecast revised 2 times since the first stored forecast. The current forecast is 3 days later than that baseline.',
    );
    expect(r.value.riskChanges.map((c) => `${c.from}>${c.to}`)).toEqual(['ON_TRACK>WATCH']);
    expect(r.value.series.map((p) => p.forecastDate)).toEqual([
      '2027-01-15',
      '2027-01-20',
      '2027-01-18',
    ]);
  });

  it('a risk-only change with the same forecast date is not a forecast revision', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    seed(world, [
      evaluation(commitment.id, '2026-12-01', '2027-01-15', 'ON_TRACK'),
      evaluation(commitment.id, '2026-12-02', '2027-01-15', 'WATCH'),
    ]);
    const r = await getForecastDrift(world.deps, VIEWER, commitment.id);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.revisions).toBe(0);
    expect(r.value.riskChanges).toHaveLength(1);
  });

  it('a forecast that only follows today because dates passed is a slide, not a revision', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    seed(world, [
      evaluation(commitment.id, '2026-12-01', '2027-01-15'),
      evaluation(commitment.id, '2026-12-05', '2026-12-05', 'AT_RISK', {
        explicitDatesInPast: true,
      }),
      evaluation(commitment.id, '2026-12-06', '2026-12-06', 'AT_RISK', {
        explicitDatesInPast: true,
      }),
    ]);
    const r = await getForecastDrift(world.deps, VIEWER, commitment.id);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.revisions).toBe(0);
    expect(r.value.slides).toBeGreaterThan(0);
    expect(r.value.sentence).toContain('follows today');
  });

  it('a malformed snapshot never throws and is treated as not clamped', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const bad = {
      ...evaluation(commitment.id, '2026-12-02', '2027-01-20'),
      snapshotJson: '{not json',
    };
    seed(world, [evaluation(commitment.id, '2026-12-01', '2027-01-15'), bad]);
    const r = await getForecastDrift(world.deps, VIEWER, commitment.id);
    expect(r.ok && r.value.revisions).toBe(1);
  });

  it('says so when the history is capped, so the baseline is not oversold', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const rows: StoredEvaluation[] = [];
    for (let i = 0; i < DRIFT_HISTORY_LIMIT; i += 1) {
      const day = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
      rows.push(evaluation(commitment.id, day, i % 2 === 0 ? '2027-01-15' : '2027-01-16'));
    }
    seed(world, rows);
    const r = await getForecastDrift(world.deps, VIEWER, commitment.id);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.truncated).toBe(true);
    expect(r.value.sentence).toContain(`latest ${String(DRIFT_HISTORY_LIMIT)} evaluations`);
    expect(r.value.series.length).toBeLessThanOrEqual(60);
  });

  it('only reads: it appends no evaluation and changes no commitment', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    seed(world, [evaluation(commitment.id, '2026-12-01', '2027-01-15')]);
    const before = JSON.stringify([
      world.evaluations,
      [...world.commitments.values()],
      world.audit,
    ]);
    await getForecastDrift(world.deps, VIEWER, commitment.id);
    expect(JSON.stringify([world.evaluations, [...world.commitments.values()], world.audit])).toBe(
      before,
    );
  });

  it("ignores other commitments' evaluations", async () => {
    const { world, commitment } = await activeLinkedCommitment();
    seed(world, [
      evaluation(commitment.id, '2026-12-01', '2027-01-15'),
      evaluation('someone-else', '2026-12-02', '2027-03-01'),
    ]);
    const r = await getForecastDrift(world.deps, VIEWER, commitment.id);
    expect(r.ok && r.value.evaluationRuns).toBe(1);
  });

  it('a viewer sees the same as an editor, and the result carries no ARR', async () => {
    const { world, commitment } = await activeLinkedCommitment({ arr: 24_000_000 });
    seed(world, [
      evaluation(commitment.id, '2026-12-01', '2027-01-15'),
      evaluation(commitment.id, '2026-12-05', '2027-01-20'),
    ]);
    const asViewer = await getForecastDrift(world.deps, VIEWER, commitment.id);
    const asEditor = await getForecastDrift(world.deps, EDITOR, commitment.id);
    expect(asViewer).toEqual(asEditor);
    const text = JSON.stringify(asViewer);
    expect(text).not.toContain('24000000');
    expect(text.toLowerCase()).not.toContain('"arr');
  });

  it('an unknown commitment is NOT_FOUND', async () => {
    const { world } = await activeLinkedCommitment();
    const r = await getForecastDrift(world.deps, VIEWER, 'missing');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('NOT_FOUND');
  });
});
