# ADR 0012 — V2 UI: subpage routing, breakpoints and UI Kit limits

> Note (2026-12-16): the frontend target moved from UI Kit to Custom UI; see ADR 0014. UI Kit limits below describe the superseded target.

Status: accepted (2026-12-14). Offline and local-preview evidence only; nothing here is verified on a live Jira site.

## Context

P0-4 completes the V2 interface on the existing read models: ledger, detail, risk queue, issue panel, import,
and the edge states. The target is Forge UI Kit (`@forge/react` 12.6.1), which is narrower than the design's
web components. Several design requirements cannot be met literally. Each deviation is recorded here.

## Decisions

1. **Subpages are URL-driven.**
   - **Manifest.** The `jira:globalPage` module declares `pages` (Commitments, Risk). Jira only changes the page URL.
   - **App side.** `src/frontend/routes.ts` parses the path (`parseRoute`), and `use-route.ts` reads it through
     `view.createHistory()`. Without a usable history the route is local state, so navigation still works.
   - **Contract.** A test asserts that the manifest pages equal `SUBPAGES` and that each route resolves to a screen.
   - **Unverified.** The path semantics of `router.navigate({ target: 'module', moduleKey, path })` have not been checked
     on a live site. The issue panel's "open" action therefore reports `OPEN_FAILED` and points to the Apps menu on failure.
2. **Breakpoints follow the Atlassian Design System, not 700 px.**
   - **Layouts.** Narrow (< 48rem / 768 px) shows cards with a mini delta. Medium (48–64rem) shows a compact table.
     Wide (≥ 64rem) shows the full table.
   - **Why.** UI Kit's `xcss` media queries only accept the ADS breakpoints, so the 700 px split in the design is not expressible.
   - **Measured.** In the local preview there is no horizontal scroll at 320, 390, 768 or 1280 px.
3. **Issue panel header status stays static.** A dynamic `jira:issueContext` status needs `dynamicProperties`.
   That is deferred. The header uses the same lozenge the server computes (`RiskDisplay.legacyLozenge`).
4. **CSV import is a paste box.** UI Kit has no file picker. The import flow is paste → review (column mapping, row results) → import.
   The 1 MB cap and the field list are shared with the server and checked by a test.
5. **Sorting uses explicit controls.** UI Kit's `DynamicTable` has no `onSort`, so sorting is a Select plus a direction button.
   Headers do not announce `aria-sort`.
6. **Form errors are tied to fields by `isInvalid`, an `ErrorMessage` and a `HelperMessage`.**
   UI Kit's `Textfield` and `TextArea` accept no `aria-describedby`, so the error is adjacent but not programmatically described.
7. **ARR and exposure.**
   - **Not computed in the UI.** Authorization is not duplicated: the server omits ARR for non-editors, and the UI shows the value only
     where the response contains it.
   - **A viewer sees no ARR text at all**, including the word "Restricted". A missing value reads "Not in source" or "Not set", never `$0`.
   - **No totals.** There are no aggregate exposure figures anywhere.
8. **Last-known data is kept and labelled.** A failed refresh keeps the previous data with a notice and its load time.
   Out-of-order responses are dropped.

## Consequences

- Accessibility is verified by keyboard and focus checks in the local preview and by logic tests only.
  Contrast against the real ADS tokens, screen-reader output and WCAG conformance are **not** measured or claimed.
- Component tests are pure-logic tests (view models). Rendering is covered by browser checks in the preview, not by automated render tests.
- If the live `router.navigate` path semantics differ, only `openCommitmentTarget` and `routes.ts` change.

## Correction (2026-12-16)

Decision 4 above says UI Kit has no file picker. That was wrong: `@forge/react` 12.6.1 exports `FilePicker`
(`onChange(files)` with `{ name, size, type, data }`). The import screen now offers it beside the paste box
(see ADR 0013). The paste box stays as the fallback.
