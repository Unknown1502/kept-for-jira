# ADR 0013 — Ledger as a Horizon Matrix with a docked Proof Inspector

> Note (2026-12-16): the frontend target moved from UI Kit to Custom UI; see ADR 0014. UI Kit limits below describe the superseded target.

Status: accepted (2026-12-16). Local-preview and offline-test evidence only; nothing here is verified on a live Jira site.

## Context

The ledger moves from a table to a "Horizon Matrix" (identity on the left, a shared calendar timeline on the
right, four separate state chips under each row) with a Proof Inspector for the selected commitment. The target
stays native Forge UI Kit; Custom UI and a preview-only skin were rejected so the preview and Forge look the same.

## Decisions

1. **ADS tokens only.** `xcss` takes design tokens, not hex values, and UI Kit has no SVG or custom font. The palette,
   type and spacing are the nearest ADS tokens. The timeline is `Box`/`Inline` percentage widths with a hollow circle
   (forecast), a diamond glyph (contract date) and a slack bar; there is no arrowhead.
2. **No in-app left rail.** Jira already shows Commitments and Risk in its own sidebar (the manifest `pages`).
3. **Four dimensions, never merged.** Forecast risk, Lifecycle, Customer acceptance and Jira (key plus Jira's own status
   words). Acceptance and Jira status are read once for the page of rows shown (`withLiveDimensions`); if Jira does not
   answer the chips keep the keys and show no status. The cost of that read on a live site is unmeasured.
4. **The inspector's what-if reuses `simulateSlip`.** `simulateCommitmentSlip` takes the commitment's own primary link as
   the host issue from stored data, never from the payload. Nothing is stored; ARR is absent for non-editors.
5. **Docked at 64rem and up; a Modal sheet below.** UI Kit has no drawer. The sheet leaves renegotiate and waive to the
   dossier, because UI Kit shows one modal at a time. Arrow-key row selection is not possible (no key handlers on
   arbitrary elements); rows are buttons, reachable by Tab and Enter.
6. **CSV upload uses `FilePicker`.** The encoding of `data` is not documented in the types, so `decodePickedFile`
   accepts base64, a `data:` URL or plain text, and refuses anything that is not valid UTF-8 text. Unverified live.

## Consequences

- The look approximates the design reference; hex colours, the Inter font, a slider and a left rail are not reproduced.
- Rendering is checked in the local preview and by logic tests only.

## Addendum (2026-12-16): the four dimensions on every screen

- One shared `DimensionChips` component and one `dimensionChips(source)` helper word the four state
  dimensions (forecast risk, lifecycle, customer acceptance, Jira) identically on the ledger, the
  risk queue, the detail page and the Jira issue panel. Nothing is merged into one badge.
- The server supplies the two non-engine dimensions through `presentation/dimensions.ts`
  (`acceptanceFor`, `jiraStatusByKey`, `statusesFromFacts`). The ledger and risk queue make one
  facts read per page; the issue panel reuses the facts it already read, so it adds no Jira call.
  When Jira cannot be read the keys stay and the status is left out; it is never guessed.
- The issue panel stays read-only. Its guard test previously banned the word "acceptance" in
  `issue-context.ts`; it now bans the acceptance writers (`acceptance-service`,
  `acceptance-request`, `.createIfAbsent`) while allowing the read of a promise's acceptance state.
- Create, Import and Settings share `PageHeader` (title + one-line purpose) and `FormSection`
  (a quiet bordered group of related fields). No new palette, no hex, ADS tokens only.
