# Jira issue panel — UI behaviour

Component `src/frontend/IssuePanel.tsx` (UI Kit, `@forge/react`), entry `src/frontend/issue-panel.tsx`.
Pure wording helpers: `src/frontend/issue-view-model.ts` (unit tested). **Never rendered on a live site.**

| State                                                  | What the user sees                                                                                                                                                                                                                                   |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Context loading (`useProductContext()` is `undefined`) | Spinner "Loading issue" — never an empty list                                                                                                                                                                                                        |
| Not on an issue                                        | Info message "Open on a Jira issue"                                                                                                                                                                                                                  |
| Loading data / refreshing                              | Spinner "Loading customer commitments"                                                                                                                                                                                                               |
| Error                                                  | Error banner with Try again (permission errors show a permission message, no retry)                                                                                                                                                                  |
| No open promise depends on the issue                   | "No open customer commitment depends on PLAT-12." plus a closed-commitment count                                                                                                                                                                     |
| One or many promises                                   | One card per promise, least slack first: customer, reference (`K-…`), title, promised date, forecast date, slack in words (`12 days late`, `5 days to spare`, `Unknown (no forecast)`), status lozenge, explanation, next action, ARR (editors only) |
| Evidence partial/unavailable                           | Per-card note "not a confirmed healthy status"; host-issue banner when Jira data could not be read or children were truncated                                                                                                                        |

**What-if delivery slip.** Slider 0-90 days (default 14, shown as `+14 days`), `Simulate +N days` and
`Reset`. Only `delayDays` is sent; the server resolves the issue from the platform context. The result
sits under a warning banner **"SIMULATION — NOT SAVED"** with the explanation, the delivery date
(`2027-01-15 → 2027-02-12`), exposed ARR before/after (editors only) and, per promise, `before → after`
status, forecast and slack with the slack change in words. Invalid input comes back as a field error;
Reset clears the result. Changing the slider never calls the server.

Limits: the 0-90 day slider is a UI choice (the API allows 365); the server also accepts a target
`deliveryDate`, which the panel does not expose yet. Old Jira issue view: not supported by the module.
