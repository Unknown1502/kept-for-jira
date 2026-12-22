# Privacy Policy

**Kept — Customer Commitment Intelligence Platform for Jira**

Last updated: 22 December 2026. Effective date: 22 December 2026.

This policy explains what information Kept processes, why, where it is kept, who can see it and how
long it stays. It is written for three groups of people:

- the organizations that install Kept;
- the people who use Kept in Jira;
- the customers who answer a delivery-confirmation request through Jira Service Management.

Kept is an app for Jira and Jira Service Management, built on Atlassian Forge. An independent
developer, Prajwal Sutar ("we", "us"), builds and publishes it. Kept is not an Atlassian product.
Atlassian's own privacy policy covers how Atlassian handles your Jira and Jira Service Management data.

## 1. Summary

- Kept runs entirely on Atlassian's Forge platform. It has no servers of its own, and its app
  manifest allows no network calls outside Atlassian.
- Kept stores two kinds of information: the commitment information your team enters, and the
  Atlassian account IDs of the people who own, change or answer a commitment. It does not store
  names, email addresses or profile photos.
- Everything Kept stores is kept in Forge SQL. This is Atlassian-hosted storage that belongs to
  Kept's installation on your Jira site.
- Kept reports the account IDs it stores to Atlassian, as Atlassian requires, and removes the
  account ID of any account Atlassian reports as closed (see section 13).
- Kept contains no analytics, advertising, tracking cookies or AI services. We do not sell or share
  your information.
- We do not receive a copy of your Kept data. We can see the operational logs and platform metrics
  that Atlassian provides to app developers (see section 9).

## 2. Your organization's role

The organization that installs Kept decides what information goes into it, who may use it and how
long the app stays installed. Site administrators control access through Jira groups and Kept's
settings. If you have a request about information in your organization's Kept installation, start
with your organization's administrators. We will help where the app's design allows (see section 13).

## 3. Information Kept stores

Kept stores information in Forge SQL, in a separate database for each installation.

| Category                 | What is stored                                                                                                                                                                                                                                                                                                                                                                         | Where it comes from                                                                            |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Commitments              | Customer name and optional Jira Service Management organization ID. Promise title and description. Contractual date and grace days. Consequence text. Optional annual recurring revenue (ARR) figure. Source reference. Lifecycle and forecast status. A reference such as C-101. Created and updated times. Account IDs of the owner and of the people who created or last changed it | Entered by Editors, imported from a CSV file, or created from an approved Discovery suggestion |
| Linked Jira work         | Jira issue ID and key, and its role (primary or supporting). When the link was added or removed, and the account ID of the person who did it                                                                                                                                                                                                                                           | Editors                                                                                        |
| Forecasts                | Forecast dates, status and method, and a fingerprint of the inputs. A snapshot of the Jira delivery facts used: issue keys, statuses, resolution, due and release dates, open child issues and weekly throughput                                                                                                                                                                       | Calculated by Kept from Jira                                                                   |
| Customer acceptance      | Delivery cycle. Request key and ID. Account ID of the portal customer the request was raised for. State. Account ID of the person who answered, and when. The customer's gap note. Error codes. A random 12-character request marker and internal dispatch bookkeeping                                                                                                                 | Kept, Jira Service Management and the customer's answer                                        |
| Audit trail              | Event type and time. Account ID of the person who acted, or `system:kept` for automatic actions. The before and after values of what changed, which can include ARR, notes and reasons                                                                                                                                                                                                 | Every change made in Kept                                                                      |
| Settings                 | Editor group name. Service desk and request type. Which portal customer account receives each customer's requests. Discovery rules. Time zone, currency, and the vendor name shown to customers. Risk thresholds. Account ID of the person who changed a setting                                                                                                                       | Jira administrators                                                                            |
| Discovery decisions      | Jira issue ID and the decision. Account ID of the person who decided, and when. An optional reason                                                                                                                                                                                                                                                                                     | Editors                                                                                        |
| Owner notifications      | Which status change was notified. The Jira comment ID and attempt counts. The notification content: the owner's account ID, and the commitment's title and customer name                                                                                                                                                                                                               | Kept                                                                                           |
| Event processing records | A fingerprint and type for each Jira event, issue or version identifiers, and the names of changed fields. No summaries, descriptions, comments or user details                                                                                                                                                                                                                        | Jira events                                                                                    |
| Sync bookkeeping         | IDs of Jira issues whose Kept property needs updating                                                                                                                                                                                                                                                                                                                                  | Kept                                                                                           |
| Privacy reporting list   | Each account ID Kept stores, when Kept first stored it, and when Kept last reported it to Atlassian                                                                                                                                                                                                                                                                                    | Kept                                                                                           |

Free-text fields contain whatever people type into them: titles, descriptions, consequences, notes,
reasons and customer names. Please do not enter sensitive personal information in Kept, such as
health, financial account or government identification details.

## 4. Information Kept reads but does not store

Kept reads some information from your Jira site to do its job. It reads either as the person using
Kept, in which case Jira's own permissions apply, or as the app.

- **Jira issues and projects:**
  - Issue fields: summary, type, status, project, assignee, due date, fix versions, parent and child
    issues, labels, resolution date and last update.
  - Project lists and project versions.
- **Jira users:**
  - The current user's groups, to check Editor membership, and their Jira administrator permission.
  - User search results and display names, so people can choose and recognise a commitment owner.
    These names are shown in your browser. Kept does not store them.
- **Jira Service Management:**
  - Service desks and request types, for administrators.
  - Requests found by searching for Kept's request marker: summary, reporter, creator and creation
    time.
- **Context from Atlassian:** the account ID of the person using Kept, and the issue or request
  being viewed.

## 5. Information Kept writes into Jira and Jira Service Management

- **Issue property.** On each linked issue, Kept keeps a small property named `kept-commitments`
  with three values: whether an active commitment depends on the issue, the nearest due date and the
  status. It contains no ARR and no personal data. Anyone who can see the issue can read it.
- **Comments.** When a commitment's forecast status changes in a way that needs attention, Kept may
  comment on a linked issue. The comment mentions the commitment owner and names the customer, the
  reference and the title. It follows the issue's permissions. On a service-desk request, the
  comment is internal.
- **Delivery-confirmation requests.** When all of a commitment's primary work is done, Kept raises a
  Jira Service Management request on behalf of the portal customer mapped to that customer. The
  request summary contains the commitment title and a reference marker, and the description is a
  fixed text. The customer sees the request in the portal, and your service-desk agents see it in
  Jira Service Management.

Information written into Jira and Jira Service Management becomes part of your Jira site. It stays
there after Kept is uninstalled.

## 6. Why Kept processes this information

Kept processes information only to provide its features:

- recording commitments;
- calculating forecasts and showing risk;
- requesting and recording customer acceptance;
- enforcing permissions;
- keeping an audit trail;
- notifying commitment owners;
- running and troubleshooting the app.

We do not use the information for advertising, marketing or profiling. We do not sell it, and we do
not use it to train machine-learning or AI models. Kept does not use a language model.

## 7. Where information is stored

Kept stores information only in Forge SQL. Atlassian's documentation says that Forge-hosted storage
does three things:

- it encrypts data on disk;
- it keeps each installation's data separate;
- it holds the data in the same location as the Jira site it belongs to.

Kept has no external servers or storage. Its manifest declares no external network access, and
Kept's automated tests check that this stays true.

## 8. Who can see information on your site

| Role                                                                         | What they can see or do                                                                                                                                                                                |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Viewer: any Jira user who can open the Kept page                             | Commitments, forecasts, risk, history, the Proof Pack and exports, all without ARR                                                                                                                     |
| Editor: a member of the Jira group an administrator names in Kept's settings | Everything a Viewer sees, plus ARR. Can create and change commitments                                                                                                                                  |
| Jira administrator                                                           | Kept's settings and the Automation Center                                                                                                                                                              |
| A Jira user viewing an issue                                                 | The commitments that depend on that issue, in the issue panel                                                                                                                                          |
| Portal customer                                                              | Only their own delivery-confirmation request, with eight fields: vendor name, promise, contractual date, delivery date, decision, decision time, their own gap note, and whether they can still answer |

Kept checks these permissions on the server for every request. CSV exports and printed Proof Packs
leave Kept, and your organization is responsible for them.

## 9. What we, the developer, can access

We do not receive a copy of your Kept data, and Kept never sends data to us. Atlassian's developer
console gives app developers the following:

- app logs, unless a site administrator turns off log access for the app in Atlassian
  Administration;
- platform metrics, such as invocation counts, errors and database performance;
- for each installation, the site, the app version, and the database size and schema status.

Atlassian's developer console shows database contents only for a developer's own development and
staging environments. It does not show them for customer installations.

Kept's logs record events, counts and identifiers, such as commitment IDs, Jira issue IDs and
request keys. They do not record account IDs. Kept's logger removes any field whose name suggests an
account, actor or owner, ARR, amounts, email, notes, text, titles, descriptions, tokens, secrets,
consequences or sources. Atlassian may add its own metadata to log entries. We use logs and
metrics only to run, support and fix Kept.

## 10. Third parties

Atlassian is the only third party involved. It hosts Kept, stores its data, keeps its logs and
provides the Jira and Jira Service Management APIs that Kept uses. Kept also sends Atlassian the
account IDs it stores, through Atlassian's personal data reporting API. Atlassian requires this of
apps that store personal data; it uses the list to show people which apps store their data, and it
tells Kept when an account has been closed. Kept uses no other service
providers: no analytics, AI, email or content delivery services. The user interface includes
open-source libraries, such as React, that are compiled into the app. They do not send data
anywhere.

Kept does not send email and does not contact anyone outside Jira and Jira Service Management.

## 11. Cookies and browser storage

Kept's user interface does not set cookies and does not use browser local storage or session
storage. Atlassian's products use their own cookies under Atlassian's policies.

## 12. How long information is kept

| Information                                                                                                         | How long it is kept                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Commitments, links, forecasts, acceptance records, audit trail, settings, Discovery decisions, notification records | As long as Kept is installed. Kept has no automatic expiry. A commitment can be waived but not deleted in the app, a removed link is recorded rather than erased, and the audit trail is append-only. The one exception is closed accounts (see section 13) |
| Account IDs of closed Atlassian accounts                                                                            | Replaced with a placeholder by Kept's daily privacy job after Atlassian reports the account as closed                                                                                                                                                       |
| Event processing records                                                                                            | Completed and failed records are deleted after 14 days by Kept's daily maintenance job                                                                                                                                                                      |
| Sync bookkeeping                                                                                                    | Deleted once the issue property has been updated                                                                                                                                                                                                            |
| All of Kept's stored data after uninstall                                                                           | Atlassian first soft-deletes the data of an uninstalled app. Atlassian's documentation says it is kept for 28 days, and a recovery request must be made within 21 days. After that, it is deleted under Atlassian's retention policy                        |
| Comments, issue properties and requests written into Jira                                                           | They are part of your Jira site and stay under your site's control                                                                                                                                                                                          |
| Logs                                                                                                                | Kept under Atlassian's log retention                                                                                                                                                                                                                        |

## 13. Your rights and choices

- **Access and correction.** Editors can correct commitment information and change a commitment's
  owner. Administrators can change settings and customer mappings.
- **Deletion.** Kept does not let you delete individual records in the app. To remove all of Kept's
  data, a site administrator can uninstall Kept (see section 12). If you need a specific deletion,
  contact us and we will explain what is possible.
- **Closed Atlassian accounts.** Once a day, Kept reports the account IDs it stores to Atlassian's
  personal data reporting API. Each account is reported about once every 7 days, with the time Kept
  first stored it. When Atlassian answers that an account is closed, Kept replaces that account ID
  with the placeholder `system:erased-account` everywhere it is stored, including the audit trail,
  and deletes any customer-contact mapping that points to it. The commitments and their history
  stay; only the person's identity is removed. A commitment whose owner was removed shows "Erased
  account" until an Editor assigns a new owner. If a step fails, Kept retries on the next daily run.
  Kept finds account IDs in the fields where it stores them; it does not search free text, so an ID
  that someone types into a note or a reason is not reported or removed.
  When Atlassian answers that an account's details changed, there is nothing to refresh, because
  Kept stores no names, emails or other profile details.
- **Portal customers.** Questions about a delivery-confirmation request should go first to the
  organization that sent it, whose own privacy policy applies. You may choose not to answer a
  request.
- **Legal rights.** Depending on where you live, you may have legal rights over your personal data,
  such as access, correction, deletion and objection. Contact us or your organization's
  administrator. We will respond as soon as reasonably possible, and some requests need your
  organization's administrator to act.

## 14. Security

Kept is designed with these safeguards:

- **Permission checks.** The server checks permissions on every request, based on the part of Jira
  the request comes from (the Kept page, the issue panel or the portal) and on the user's role.
- **Limited exposure.** ARR is left out of every response to non-Editors, and the portal shows
  customers a fixed list of fields.
- **Input handling.** Input is validated, and there is no external network access.
- **Records and logs.** The audit trail is append-only, except that the account ID of a closed
  account is replaced with a placeholder. The logger removes sensitive fields and does not log
  account IDs.

Kept also relies on the security of Atlassian's Forge platform. No system is completely secure.
Kept has not had an independent security audit or penetration test, and we hold no security
certifications. Please report security concerns to prajwalsutar116@gmail.com.

## 15. Children

Kept is a business tool. It is not meant for children, and we do not knowingly collect information
about children.

## 16. Changes to this policy

When this policy changes, we will update the "Last updated" date. Material changes will be noted at
the top of the policy and are visible in the repository history.

## 17. Contact

Questions or requests about privacy: Prajwal Sutar, prajwalsutar116@gmail.com.

General questions about Kept can also be raised in the public GitHub repository,
<https://github.com/Unknown1502/kept-for-jira>. Please do not post personal information there.
