/**
 * THE DISPATCH TICKET (ADR 0023). Proof that the holder passed the fence: the conditional
 * `UPDATE ... SET state = 'REQUEST_DISPATCHED' WHERE claim_token = ? AND claim_expires_at > now`
 * changed exactly one row. The gateway's `dispatch` takes a ticket, so no code path can send the JSM
 * create without having won that update.
 *
 * It is a class with a `#private` member on purpose: TypeScript treats it nominally, so an object
 * literal can never satisfy it. Only a repository that actually ran the fence may `new` one; a test
 * (`tests/unit/application/acceptance-dispatch-ticket.test.ts`) fails if any other source file does.
 */
export class DispatchTicket {
  readonly #fenced = true;

  constructor(
    readonly acceptanceId: string,
    /** The claim token this ticket was issued for. Never logged, audited or returned to a client. */
    readonly claimToken: string,
    readonly marker: string,
    /** Number of fences passed for this row, this one included (the audit and diagnostics number). */
    readonly attempt: number,
  ) {}

  get fenced(): true {
    return this.#fenced;
  }
}
