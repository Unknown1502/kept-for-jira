# ADR 0018 — Dependencies: a read-only table by Jira issue and by release

Status: accepted (2026-12-18). Verification: local only (see below).

## Context

Two promises that rely on the same Jira issue or release move together. Kept had no place that shows it, so
the shared dependency was visible only after one of them had already slipped.

## Decisions

1. **Tables, not a graph.** The screen is two tables, by Jira issue and by release (fix version), plus two
   short lists. No SVG graph, no ARR totals and no "exposure" figure: no money appears on this screen.
2. **The issue table needs no Jira call.** It is built from the links Kept already stores. Release data
   needs Jira, so it is read once through the existing facts reader for the most urgent issues only.
3. **Bounded.** At most 60 distinct issues are read, most urgent first; at most 100 rows per table are
   returned. Everything not covered is counted and shown as a coverage note: issues not checked, issues Jira
   would not return, a truncated portfolio and rows omitted. A partial table is never presented as complete.
4. **Honest outages.** If Jira cannot be read, the release table says "Unable to evaluate this area." and the
   issue table is still shown with each issue marked "Not checked in Jira".
5. **Sharing is explicit.** A promise appears once under each issue and once under each release even when its
   issues share a release. A row is flagged "Shared" when two or more promises depend on it, and the toggle
   "Shared by two or more promises" narrows the lists.
6. **Edge cases are shown, not guessed.** Issues Jira answered for with no fix version are listed under
   "Linked work with no release", never under an invented version. Active promises with no Jira link are listed
   separately. "Released in Jira" is its own fact and is not the same as the work being resolved.
7. **Read-only, same for every role, no ARR.** Waived and other non-active promises are excluded. Search is
   case-insensitive over issue key and release name and is capped at 100 characters; malformed input is
   ignored rather than rejected.
8. **No new schema, scope or dependency.** "Preview a slip" opens Release impact for the project; it runs no
   simulation itself.

## Not built

A dependency graph, cross-project impact totals, and dependencies between Jira issues (issue links).

## Verification status

Service and view-helper tests pass locally. Not yet run against a real Jira site.
