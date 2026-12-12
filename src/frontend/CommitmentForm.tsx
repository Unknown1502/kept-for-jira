import {
  Button,
  ButtonGroup,
  DatePicker,
  ErrorMessage,
  HelperMessage,
  Inline,
  Label,
  RequiredAsterisk,
  Stack,
  TextArea,
  Textfield,
  UserPicker,
} from '@forge/react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import type { EditorCommitmentView } from '../application/views';
import { callApi } from './api';
import { ErrorBanner, eventText, PageHeader } from './parts';
import type { TextEvent } from './parts';
import { buildCommitmentPayload, diffPatch, EMPTY_FORM, minorUnitsToInput } from './view-model';
import type { CommitmentFormState, FieldErrors } from './view-model';

interface Props {
  /** Present when editing; absent when creating. */
  readonly existing: EditorCommitmentView | null;
  readonly currency: string;
  readonly onDone: (id: string) => void;
  readonly onCancel: () => void;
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

function Field(props: {
  readonly label: string;
  readonly id: string;
  readonly required?: boolean;
  readonly error?: string | undefined;
  readonly help?: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <Stack space="space.050">
      <Label labelFor={props.id}>
        {props.label}
        {props.required === true ? <RequiredAsterisk /> : null}
      </Label>
      {props.children}
      {props.error !== undefined ? <ErrorMessage>{props.error}</ErrorMessage> : null}
      {props.error === undefined && props.help !== undefined ? (
        <HelperMessage>{props.help}</HelperMessage>
      ) : null}
    </Stack>
  );
}

export function CommitmentForm({ existing, currency, onDone, onCancel }: Props): ReactNode {
  const initial = existing === null ? EMPTY_FORM : toForm(existing, currency);
  const [form, setForm] = useState<CommitmentFormState>(initial);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [failure, setFailure] = useState<{ code: string; message: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const set = (key: keyof CommitmentFormState) => (value: string) => {
    setForm((f) => ({ ...f, [key]: value }));
  };
  const text = (key: keyof CommitmentFormState) => ({
    id: key,
    defaultValue: form[key],
    onChange: (e: TextEvent) => {
      set(key)(eventText(e));
    },
  });

  const submit = async (): Promise<void> => {
    setFailure(null);
    const built = buildCommitmentPayload(form, currency);
    if (!built.ok) {
      setErrors(built.errors);
      return;
    }
    setErrors({});
    setSaving(true);
    const result =
      existing === null
        ? await callApi<EditorCommitmentView>('createCommitment', { commitment: built.body })
        : await callApi<EditorCommitmentView>('updateCommitment', {
            id: existing.id,
            expectedRowVersion: existing.rowVersion,
            patch: diffPatch(existing as unknown as Record<string, unknown>, built.body),
            reason: reason.trim() === '' ? undefined : reason.trim(),
          });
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

  const dueDateChanged = existing !== null && form.dueDate !== existing.dueDate;

  return (
    <Stack space="space.200">
      <PageHeader title={existing === null ? 'New commitment' : 'Edit commitment'} />
      {failure !== null ? <ErrorBanner error={failure} /> : null}

      <Field label="Customer" id="customerName" required error={errors['customerName']}>
        <Textfield {...text('customerName')} />
      </Field>
      <Field
        label="Commitment"
        id="title"
        required
        error={errors['title']}
        help="What exactly was promised?"
      >
        <Textfield {...text('title')} />
      </Field>
      <Field
        label="Due date"
        id="dueDate"
        required
        error={errors['dueDate']}
        help="The contractual date, no time zone."
      >
        <DatePicker id="dueDate" defaultValue={form.dueDate} onChange={set('dueDate')} />
      </Field>
      {dueDateChanged ? (
        <Field
          label="Reason for moving the date"
          id="reason"
          required
          error={errors['reason']}
          help="Required. The original date stays in the history."
        >
          <Textfield
            id="reason"
            defaultValue={reason}
            onChange={(e: TextEvent) => {
              setReason(eventText(e));
            }}
          />
        </Field>
      ) : null}
      <Field label="Grace days" id="graceDays" error={errors['graceDays']}>
        <Textfield {...text('graceDays')} />
      </Field>
      <Field
        label={`ARR (${currency})`}
        id="arr"
        required
        error={errors['arr']}
        help="Annual recurring revenue at stake. Visible to Commitment Editors only."
      >
        <Textfield {...text('arr')} />
      </Field>
      <Field
        label="Owner"
        id="ownerAccountId"
        required
        error={errors['ownerAccountId']}
        help="Receives the notifications."
      >
        <UserPicker
          label="Owner"
          name="ownerAccountId"
          {...(existing === null ? {} : { defaultValue: existing.ownerAccountId })}
          onChange={(user: { id: string } | null) => {
            set('ownerAccountId')(user?.id ?? '');
          }}
        />
      </Field>
      <Field label="Consequence if missed" id="consequence" error={errors['consequence']}>
        <Textfield {...text('consequence')} />
      </Field>
      <Field label="Contract reference" id="sourceRef" error={errors['sourceRef']}>
        <Textfield {...text('sourceRef')} />
      </Field>
      <Field label="Notes" id="description" error={errors['description']}>
        <TextArea {...text('description')} />
      </Field>

      <Inline space="space.100">
        <ButtonGroup>
          <Button appearance="primary" isDisabled={saving} onClick={() => void submit()}>
            {saving ? 'Saving...' : existing === null ? 'Create commitment' : 'Save changes'}
          </Button>
          <Button onClick={onCancel}>Cancel</Button>
        </ButtonGroup>
      </Inline>
    </Stack>
  );
}
