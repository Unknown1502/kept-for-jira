import { requestJira } from '@forge/bridge';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import type { ApprovalResult } from '../application/discovery';
import type { EditorCommitmentView } from '../application/views';
import { callApi } from './api';
import { OwnerName } from './DetailParts';
import { Banner, Btn, ErrorBanner, Field, FormSection, PageHeader, valueOf } from './ui';
import { useDebounced } from './use-debounced';
import {
  buildCommitmentPayload,
  clearFieldError,
  DESCRIPTION_FIELD,
  diffPatch,
  EMPTY_FORM,
  minorUnitsToInput,
  reasonPrompt,
} from './view-model';
import type { CommitmentFormState, FieldErrors } from './view-model';

interface Props {
  /** Present when editing; absent when creating. */
  readonly existing: EditorCommitmentView | null;
  readonly currency: string;
  readonly onDone: (id: string) => void;
  readonly onCancel: () => void;
  /**
   * Approving a Jira issue Kept suggested (ADR 0019). One server call creates the commitment, links
   * the issue as primary work and, if asked, activates it; a retry cannot create a second one.
   */
  readonly discovery?: {
    readonly issueKey: string;
    readonly initial: CommitmentFormState;
    /** The Jira due date as words, for context only: it is never the contract date. */
    readonly jiraDueDateText: string | null;
  };
}

function toForm(c: EditorCommitmentView, currency: string): CommitmentFormState {
  return {
    customerName: c.customerName,
    title: c.title,
    description: c.description ?? '',
    dueDate: c.dueDate,
    graceDays: String(c.graceDays),
    // Blank means "not recorded"; it is never filled in as zero.
    arr: c.arr === null ? '' : minorUnitsToInput(c.arr, currency),
    consequence: c.consequence ?? '',
    ownerAccountId: c.ownerAccountId,
    sourceRef: c.sourceRef ?? '',
  };
}

interface PickedUser {
  readonly accountId: string;
  readonly displayName: string;
}

/** Reads Jira's user-picker answer defensively: anything unexpected is "no users". */
function usersFrom(body: unknown): PickedUser[] {
  const list = (body as { users?: unknown } | null)?.users;
  if (!Array.isArray(list)) return [];
  const out: PickedUser[] = [];
  for (const u of list as unknown[]) {
    const r = u as { accountId?: unknown; displayName?: unknown };
    if (typeof r.accountId === 'string' && typeof r.displayName === 'string') {
      out.push({ accountId: r.accountId, displayName: r.displayName });
    }
  }
  return out.slice(0, 8);
}

/**
 * Picks the owner (who is notified). Search runs as the signed-in user through Jira's own user
 * picker, so it only offers people that user may see. If search is unavailable the field becomes a
 * plain account-id box; the server accepts only a well-formed Atlassian account id either way.
 */
function OwnerPicker({
  value,
  error,
  onPick,
}: {
  value: string;
  error: string | undefined;
  onPick: (accountId: string) => void;
}): ReactNode {
  const [text, setText] = useState('');
  const [label, setLabel] = useState<string | null>(null);
  const [results, setResults] = useState<PickedUser[]>([]);
  const [failed, setFailed] = useState(false);
  const q = useDebounced(text, 300).trim();

  useEffect(() => {
    if (failed || q.length < 2) {
      setResults([]);
      return;
    }
    let live = true;
    void requestJira(`/rest/api/3/user/picker?query=${encodeURIComponent(q)}&maxResults=8`)
      .then(async (r) => {
        if (!r.ok) throw new Error('search failed');
        const users = usersFrom(await r.json());
        if (live) setResults(users);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [q, failed]);

  return (
    <Field
      id="ownerAccountId"
      label="Owner"
      required
      error={error}
      help={
        failed
          ? 'User search is not available here. Enter the owner’s Atlassian account id.'
          : 'Receives the notifications. Search by name or email.'
      }
    >
      {value !== '' ? (
        <div className="row" data-testid="owner-selected">
          <span className="chip">
            <span>Owner:</span>
            <b>{label ?? <OwnerName accountId={value} />}</b>
          </span>
          <Btn
            kind="subtle"
            onClick={() => {
              setLabel(null);
              onPick('');
            }}
          >
            Change
          </Btn>
        </div>
      ) : failed ? (
        <input
          id="ownerAccountId"
          className="input"
          value={text}
          aria-invalid={error !== undefined}
          onChange={(e) => {
            setText(valueOf(e));
            onPick(valueOf(e).trim());
          }}
        />
      ) : (
        <div className="stack-sm">
          <input
            id="ownerAccountId"
            className="input"
            type="search"
            autoComplete="off"
            value={text}
            placeholder="Search people"
            aria-invalid={error !== undefined}
            onChange={(e) => {
              setText(valueOf(e));
            }}
          />
          {results.length > 0 ? (
            <ul className="trail" aria-label="People">
              {results.map((u) => (
                <li key={u.accountId}>
                  <Btn
                    kind="link"
                    onClick={() => {
                      setLabel(u.displayName);
                      setText('');
                      setResults([]);
                      onPick(u.accountId);
                    }}
                  >
                    {u.displayName}
                  </Btn>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
    </Field>
  );
}

export function CommitmentForm({
  existing,
  currency,
  onDone,
  onCancel,
  discovery,
}: Props): ReactNode {
  const initial =
    existing !== null ? toForm(existing, currency) : (discovery?.initial ?? EMPTY_FORM);
  const [form, setForm] = useState<CommitmentFormState>(initial);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [failure, setFailure] = useState<{ code: string; message: string } | null>(null);
  const [saving, setSaving] = useState(false);
  /** Set when the Draft was saved but activating it failed, so a retry cannot create a copy. */
  const [savedId, setSavedId] = useState<string | null>(null);
  /** An approval that saved the commitment but could not finish a step (link or activate). */
  const [notice, setNotice] = useState<string | null>(null);

  const set = (key: keyof CommitmentFormState) => (value: string) => {
    setForm((f) => ({ ...f, [key]: value }));
    // A corrected field stops showing its message at once; submit re-validates everything.
    setErrors((e) => clearFieldError(e, key));
  };
  const text = (key: keyof CommitmentFormState) => ({
    id: key,
    className: 'input',
    value: form[key],
    'aria-invalid': errors[key] !== undefined,
    onChange: (e: { target: { value: string } }) => {
      set(key)(valueOf(e));
    },
  });

  const submit = async (activate = false): Promise<void> => {
    setFailure(null);
    const built = buildCommitmentPayload(form, currency);
    if (!built.ok) {
      setErrors(built.errors);
      return;
    }
    // Presence only, as for the other required fields: the server enforces the rule again.
    if (existing !== null) {
      const need = reasonPrompt(
        existing.lifecycleState,
        diffPatch(existing as unknown as Record<string, unknown>, built.body),
      );
      if (need.required && reason.trim() === '') {
        setErrors({ reason: 'Say why this is changing. It is kept in the history.' });
        return;
      }
    }
    setErrors({});
    setSaving(true);
    if (discovery !== undefined && existing === null) {
      const approved = await callApi<ApprovalResult>('approveDiscoveryCandidate', {
        issueKey: discovery.issueKey,
        commitment: built.body,
        activate,
      });
      setSaving(false);
      if (approved.ok) {
        if (approved.data.notice === null) onDone(approved.data.commitmentId);
        else {
          setSavedId(approved.data.commitmentId);
          setNotice(approved.data.notice);
        }
      } else if (approved.error.field !== null && approved.error.code === 'VALIDATION_FAILED') {
        setErrors({ [approved.error.field]: approved.error.message });
      } else {
        setFailure(approved.error);
      }
      return;
    }
    const result =
      existing === null
        ? await callApi<EditorCommitmentView>('createCommitment', { commitment: built.body })
        : await callApi<EditorCommitmentView>('updateCommitment', {
            id: existing.id,
            expectedRowVersion: existing.rowVersion,
            patch: diffPatch(existing as unknown as Record<string, unknown>, built.body),
            reason: reason.trim() === '' ? undefined : reason.trim(),
          });
    if (result.ok && activate && existing === null) {
      // The Draft exists now; activation is a second step on the saved commitment.
      const activated = await callApi<unknown>('activateCommitment', {
        id: result.data.id,
        expectedRowVersion: result.data.rowVersion,
      });
      setSaving(false);
      if (activated.ok) {
        onDone(result.data.id);
      } else {
        setSavedId(result.data.id);
        setFailure(activated.error);
      }
      return;
    }
    setSaving(false);
    if (result.ok) {
      onDone(result.data.id);
      return;
    }
    // A field-level message from the server is shown beside that field; the rest as a banner.
    if (result.error.field !== null && result.error.code === 'VALIDATION_FAILED') {
      setErrors({ [result.error.field]: result.error.message });
    } else {
      setFailure(result.error);
    }
  };

  // The reason input follows the domain rule: any commercial change on an open promise needs one.
  const pending = existing === null ? null : buildCommitmentPayload(form, currency);
  const prompt =
    existing !== null && pending?.ok === true
      ? reasonPrompt(
          existing.lifecycleState,
          diffPatch(existing as unknown as Record<string, unknown>, pending.body),
        )
      : null;
  const errorCount = Object.keys(errors).length;

  return (
    <form
      className="stack-lg form-narrow"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
      }}
    >
      <PageHeader
        title={
          existing !== null
            ? 'Edit commitment'
            : discovery !== undefined
              ? `Approve ${discovery.issueKey} as a commitment`
              : 'New commitment'
        }
        subtitle={
          discovery !== undefined && existing === null
            ? `Kept filled in only what ${discovery.issueKey} holds in the mapped Jira fields. Check every field: approving records one commitment and links ${discovery.issueKey} as its primary work.`
            : 'What was promised, by when, and who answers for it. Kept forecasts the rest from Jira.'
        }
      />
      {savedId !== null && notice !== null ? (
        <Banner appearance="warning" title="Approved, with something left to do">
          {notice}
        </Banner>
      ) : savedId !== null ? (
        <Banner appearance="warning" title="Saved as a Draft, not activated">
          The commitment was saved. Activating it failed; open the Draft to try again.
        </Banner>
      ) : null}
      {failure !== null ? <ErrorBanner error={failure} /> : null}

      <FormSection title="The promise" note="What the customer was told and the contractual date.">
        <div className="form-grid">
          <Field id="customerName" label="Customer" required error={errors['customerName']}>
            <input {...text('customerName')} />
          </Field>
          <Field
            id="title"
            label="Commitment"
            required
            error={errors['title']}
            help="What exactly was promised?"
          >
            <input {...text('title')} />
          </Field>
          <Field
            id="dueDate"
            label="Due date"
            required
            error={errors['dueDate']}
            help={
              discovery?.jiraDueDateText != null && existing === null
                ? `The contractual date. The Jira due date (${discovery.jiraDueDateText}) is not used.`
                : 'The contractual date, no time zone.'
            }
          >
            <input {...text('dueDate')} type="date" />
          </Field>
          <Field id="graceDays" label="Grace days" error={errors['graceDays']}>
            <input {...text('graceDays')} inputMode="numeric" />
          </Field>
          {prompt?.required === true ? (
            <Field
              id="reason"
              label={prompt.label}
              required
              error={errors['reason']}
              help={prompt.help}
            >
              <input
                id="reason"
                className="input"
                value={reason}
                onChange={(e) => {
                  setReason(valueOf(e));
                  setErrors((er) => clearFieldError(er, 'reason'));
                }}
              />
            </Field>
          ) : null}
        </div>
      </FormSection>

      <FormSection
        title="Ownership and context"
        note="Who is notified, what is at stake and where the promise is written."
      >
        <div className="form-grid">
          <Field
            id="arr"
            label={`ARR (${currency})`}
            error={errors['arr']}
            help="Annual recurring revenue at stake. Visible to Commitment Editors only."
          >
            <input {...text('arr')} inputMode="decimal" />
          </Field>
          <OwnerPicker
            value={form.ownerAccountId}
            error={errors['ownerAccountId']}
            onPick={set('ownerAccountId')}
          />
          <Field id="consequence" label="Consequence if missed" error={errors['consequence']}>
            <input {...text('consequence')} />
          </Field>
          <Field id="sourceRef" label="Contract reference" error={errors['sourceRef']}>
            <input {...text('sourceRef')} />
          </Field>
        </div>
        <Field
          id="description"
          label={DESCRIPTION_FIELD.label}
          help={DESCRIPTION_FIELD.help}
          error={errors['description']}
        >
          <textarea
            id="description"
            className="textarea"
            value={form.description}
            aria-invalid={errors['description'] !== undefined}
            onChange={(e) => {
              set('description')(valueOf(e));
            }}
          />
        </Field>
      </FormSection>

      {errorCount > 0 ? (
        <Banner
          appearance="error"
          title={`Fix ${String(errorCount)} ${errorCount === 1 ? 'field' : 'fields'} to save`}
        >
          Nothing has been saved yet.
        </Banner>
      ) : null}

      <div className="row">
        {savedId !== null ? (
          <Btn
            kind="primary"
            onClick={() => {
              onDone(savedId);
            }}
          >
            {notice !== null ? 'Open the commitment' : 'Open the Draft'}
          </Btn>
        ) : existing === null ? (
          <>
            <Btn kind="primary" disabled={saving} onClick={() => void submit(true)}>
              {saving
                ? 'Saving...'
                : discovery !== undefined
                  ? 'Approve and activate'
                  : 'Save and activate'}
            </Btn>
            <Btn disabled={saving} onClick={() => void submit()}>
              {discovery !== undefined ? 'Approve as Draft' : 'Save as Draft'}
            </Btn>
            <Btn onClick={onCancel}>Cancel</Btn>
          </>
        ) : (
          <>
            <Btn kind="primary" disabled={saving} onClick={() => void submit()}>
              {saving ? 'Saving...' : 'Save changes'}
            </Btn>
            <Btn onClick={onCancel}>Cancel</Btn>
          </>
        )}
      </div>
    </form>
  );
}
