import { deterministicUuid } from '../domain/shared/ids';

/**
 * Where customer acceptance requests are raised. All three values are administrator settings
 * (never client input at request time): the JSM service desk, the request type, and the portal
 * customer each Kept customer's requests are raised for.
 */
export const JSM_SERVICE_DESK_KEY = 'jsm_service_desk_id';
export const JSM_REQUEST_TYPE_KEY = 'jsm_request_type_id';
/** JSM ids are positive integers; anything else is refused before it reaches a URL. */
export const JSM_ID_RE = /^[1-9]\d{0,9}$/;
/** An Atlassian account id (portal customers have one too). */
export const CONTACT_ACCOUNT_RE = /^[A-Za-z0-9:_-]{1,128}$/;
export const CONTACT_KEY_RE = /^contact:[0-9a-f-]{36}$/;

/**
 * Setting key of a customer's acceptance contact. `settings.setting_key` is VARCHAR(64) and a
 * customer key can be 320 characters, so the key is derived by hashing; it carries no customer name.
 */
export function contactSettingKey(customerKey: string): string {
  return `contact:${deterministicUuid(`kept-acceptance-contact:v1:${customerKey}`)}`;
}

export type NotConfigured = 'SERVICE_DESK' | 'REQUEST_TYPE' | 'CUSTOMER_CONTACT';

/** The acceptance request cannot be raised until an administrator finishes the JSM setup. */
export class AcceptanceNotConfiguredError extends Error {
  constructor(readonly missing: NotConfigured) {
    super(`Acceptance setup is incomplete: ${missing}.`);
    this.name = 'AcceptanceNotConfiguredError';
  }
}
