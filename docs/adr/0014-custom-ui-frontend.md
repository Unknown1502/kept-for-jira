# ADR 0014 — Frontend moves from Forge UI Kit to Forge Custom UI

Status: accepted (2026-12-16). Supersedes the UI Kit target in ADR 0012 and the "stay on UI Kit" line in ADR 0013.
Evidence is offline tests and a local browser preview only; nothing here is verified on a live Jira site.

## Context

ADR 0013 kept the native UI Kit so the local preview and Forge would look the same. The product owner then
supplied a mockup (warm off-white page, left icon rail, a Gantt-like timeline with diamond and circle markers,
month gridlines, a coloured slack pill, a full-width chip strip under each row, a docked inspector with a range
slider) and asked for the UI to match it. UI Kit cannot draw that: it has no free layout, no SVG or arbitrary
colours, no gridlines, and it renders its own typography. The owner explicitly reversed the earlier "no Custom UI"
choice, so the frontend was rebuilt on Custom UI (React DOM and CSS served as static files).

## Decisions

1. **One Custom UI resource.** `manifest.yml` has a single resource `kept-ui` (`path: static/kept-ui`) used by both
   `jira:globalPage` and `jira:issueContext`. `render: native` is removed. `src/frontend/main.tsx` picks the
   surface from `view.getContext().extension.type`; an unreadable context falls back to the full app. The issue
   panel still reads its issue only from the platform context.
2. **Build.** `npm run build:ui` (Vite, `vite.ui.config.ts`) writes `static/kept-ui` with relative asset URLs
   (`base: './'`). `static/` is git-ignored and ESLint-ignored. The deploy step must run the build first; this
   repository does not deploy. `vite` and `react-dom` are new devDependencies (both were already in the lockfile
   as peers; the lockfile was re-synced offline, with no version changes). `@forge/react` is no longer imported
   anywhere and can be removed in a later cleanup.
3. **Unchanged.** The resolver, `src/application/**` read models, the engine (`evaluateCommitment`), permissions
   and ARR redaction. The frontend still only words and draws what the server returns; no status, date or amount
   is derived in the UI. Viewer payloads still carry no ARR and the UI renders none.
4. **No egress.** No CDN, remote fonts, analytics or remote code. The font stack is `Inter` if installed, else the
   system UI font. The manifest contract test still forbids external URLs and a `permissions.external` block.
5. **Styling under CSP.** Positions on the timeline are set with React's `style` prop (applied through the CSSOM,
   which a strict `style-src` allows); there are no inline `<style>` blocks or `style=""` attributes in the HTML.
   Whether Forge's Custom UI CSP accepts this on a live site is **unverified**.
6. **Owner picker.** UI Kit's `UserPicker` is gone. The form searches with `requestJira('/rest/api/3/user/picker')`
   as the signed-in user (scope `read:jira-user` is already declared) and falls back to a plain account-id box if
   the search fails. The server still validates `ownerAccountId`. Owner names are shown by looking the account up
   the same way, with a neutral label if that fails. Unverified on a live site.
7. **Dialogs.** Native `<dialog>` (focus trap, Escape, focus return). Stacked dialogs work, so the old UI Kit
   "one modal at a time" limit no longer applies and Renegotiate and Waive open from the inspector sheet too.
8. **Layout.** The in-app icon rail (Commitments, Risk, Import for editors, Settings for admins) duplicates Jira's
   sidebar entries because the mockup has it; it only links to real routes. Under 760 px it becomes tabs. The
   matrix uses a container query to stack each row under 700 px; the inspector docks at 1100 px and above and is a
   sheet below that. Tables reflow to cards under 640 px.
9. **Preview.** The local preview now runs the same `src/frontend` code with only `@forge/bridge` shimmed
   (`invoke`, `view.getContext`, `view.createHistory`, `router`, `requestJira`). The preview banner stays and says
   it is not Forge, Jira or JSM; its controls are collapsed.

## Consequences

- The look matches the mockup in a browser; how it renders inside Jira's iframe (CSP, asset paths, frame
  resizing, fonts, theme) is not verified until a deploy to a development site is approved.
- The `@forge/bridge` iframe resizer is bundled (a separate small chunk); no other runtime dependency was added.
- The old UI Kit shim (`preview/shims/forge-react.tsx`) was deleted.
