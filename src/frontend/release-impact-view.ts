import type { ReleaseImpactRow, ReleaseImpactSummary } from '../application/release-impact';
import { parseDateOnly } from '../domain/shared/dates';

/** Wording and local validation of the release-impact screen. The numbers come from the server. */

export interface PreviewProblem {
  readonly ready: boolean;
  readonly hint: string | null;
  readonly field: 'project' | 'version' | 'date' | null;
}

/** Release impact is editor-only; a Viewer who opens it is told so, and what to do about it. */
export const RELEASE_IMPACT_DENIED_HINT =
  'Release impact is for Commitment Editors, because it previews changes to every promise on a release. Ask a Commitment Editor to run it, or ask your Jira administrator to add you to the editor group.';

export function previewProblems(
  projectKey: string,
  versionId: string,
  proposedDate: string,
  versions: readonly { id: string; name: string; releaseDate: string | null }[],
): PreviewProblem {
  const stop = (hint: string, field: PreviewProblem['field']): PreviewProblem => ({
    ready: false,
    hint,
    field,
  });
  if (projectKey === '') return stop('Choose a Jira project.', 'project');
  const version = versions.find((v) => v.id === versionId);
  if (version === undefined) return stop('Choose a release.', 'version');
  if (version.releaseDate === null) {
    return stop(
      `Release ${version.name} has no release date in Jira, so there is no date to move. Set one in Jira first.`,
      'version',
    );
  }
  if (proposedDate === '') return stop('Choose the proposed release date.', 'date');
  if (!parseDateOnly(proposedDate).ok) return stop('Use a real calendar date.', 'date');
  if (proposedDate === version.releaseDate) {
    return stop('That is the current release date. Choose a different date.', 'date');
  }
  return { ready: true, hint: null, field: null };
}

export function rowFlags(r: ReleaseImpactRow): string[] {
  if (!r.evaluable)
    return [`Not evaluated: ${r.notEvaluableReason ?? 'not enough Jira evidence.'}`];
  const flags: string[] = [];
  if (r.crossesIntoAtRisk) flags.push('Crosses into At risk');
  if (r.crossesIntoWatch) flags.push('Crosses into Watch');
  if (r.reachesBreachDate) flags.push('Forecast passes the contract date and its grace days');
  if (r.reachesConsequence !== null) flags.push(`Reaches: ${r.reachesConsequence}`);
  if (r.improves) flags.push('Improves');
  return flags;
}

const days = (n: number): string => `${String(n)} ${n === 1 ? 'day' : 'days'}`;

/** One side of the Promise Delta in words: positive slack is early, negative is late. */
function slackWords(slack: number | null): string {
  if (slack === null) return 'no forecast';
  if (slack === 0) return 'on the date';
  return slack > 0 ? `${days(slack)} early` : `${days(-slack)} late`;
}

export function deltaChangeText(r: ReleaseImpactRow): string {
  if (!r.evaluable || r.before.slackDays === null || r.after.slackDays === null) {
    return 'Not available';
  }
  const change = r.slackChangeDays;
  const tail =
    change === null || change === 0
      ? 'no change'
      : change < 0
        ? `${days(-change)} less room`
        : `${days(change)} more room`;
  return `${slackWords(r.before.slackDays)} → ${slackWords(r.after.slackDays)} (${tail})`;
}

export interface StatTile {
  readonly label: string;
  readonly value: number;
}

export function statTiles(s: ReleaseImpactSummary): StatTile[] {
  const tiles: StatTile[] = [
    { label: 'Affected commitments', value: s.affected },
    { label: 'Change risk category', value: s.riskChanged },
    { label: 'Stay on track', value: s.stayOnTrack },
    { label: 'Become Watch', value: s.becomeWatch },
    { label: 'Become At risk', value: s.becomeAtRisk },
    { label: 'Forecast past contract date', value: s.potentiallyBreached },
  ];
  if (s.notEvaluated > 0) tiles.push({ label: 'Could not be evaluated', value: s.notEvaluated });
  return tiles;
}
