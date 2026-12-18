import { describe, expect, it } from 'vitest';

import { editorGroupNotice } from '../../../src/frontend/settings-view';

describe('editor group notice', () => {
  it('a missing group gives step-by-step setup and never names a group as chosen', () => {
    const n = editorGroupNotice('NOT_SET', null);
    expect(n.appearance).toBe('warning');
    expect(n.lines.join(' ')).toContain('kept-commitment-editors');
    expect(n.lines.join(' ')).toContain('Kept never creates or chooses a group');
  });

  it('separates "not a member" from "Jira did not answer"', () => {
    const notMember = editorGroupNotice('NOT_MEMBER', 'kept-commitment-editors');
    const unverified = editorGroupNotice('UNVERIFIED', 'kept-commitment-editors');
    expect(notMember.title).toBe('You are not in kept-commitment-editors');
    expect(unverified.title).toBe('Kept could not check the group just now');
    expect(unverified.lines.join(' ')).toContain('not the same as no group');
  });

  it('confirms membership only when Jira said so', () => {
    const n = editorGroupNotice('MEMBER', ' kept-commitment-editors ');
    expect(n.appearance).toBe('success');
    expect(n.lines[0]).toContain('member of kept-commitment-editors');
  });
});
