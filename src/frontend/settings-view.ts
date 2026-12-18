import type { EditorGroupCheck } from '../application/settings-service';
import { SUGGESTED_EDITOR_GROUP } from '../application/settings-service';

/** What the Settings screen says about the editor group. Words only; the server did the check. */
export interface EditorGroupNotice {
  readonly appearance: 'success' | 'warning' | 'info';
  readonly title: string;
  readonly lines: readonly string[];
}

export function editorGroupNotice(
  check: EditorGroupCheck,
  group: string | null,
): EditorGroupNotice {
  const name = group?.trim() ?? '';
  switch (check) {
    case 'NOT_SET':
      return {
        appearance: 'warning',
        title: 'No editor group yet',
        lines: [
          'Until a Jira group is named here, nobody can create or edit commitments or see ARR.',
          `1. In Atlassian Administration, create a group (for example ${SUGGESTED_EDITOR_GROUP}) and add the people who record customer promises.`,
          '2. Type the group name below exactly as Jira shows it, then save.',
          'Kept never creates or chooses a group for you.',
        ],
      };
    case 'MEMBER':
      return {
        appearance: 'success',
        title: 'The editor group works for you',
        lines: [
          `Jira says you are a member of ${name}, so you can record commitments and see ARR.`,
        ],
      };
    case 'NOT_MEMBER':
      return {
        appearance: 'warning',
        title: `You are not in ${name}`,
        lines: [
          'Jira says your account is not a member of this group. If you should edit commitments, add yourself to it in Atlassian Administration.',
          'If nobody can edit, check the spelling: the name must match the Jira group exactly.',
          'Kept can only check your own membership, not whether the group exists or who else is in it.',
        ],
      };
    case 'UNVERIFIED':
      return {
        appearance: 'info',
        title: 'Kept could not check the group just now',
        lines: [
          `The group ${name} is saved, but Jira did not answer the membership check. Reload to try again.`,
          'This is not the same as no group: editors keep their access when Jira answers.',
        ],
      };
  }
}
