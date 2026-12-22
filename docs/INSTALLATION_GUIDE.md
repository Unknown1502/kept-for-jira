# Installing and trying Kept

This guide is for Atlassian Codegeist 2026 judges and anyone else who wants to try Kept on their own Jira Cloud
site. It takes about 10 minutes for the core flow, and about 20 more for the optional customer-acceptance flow.

## Before you start

You need:

- a **Jira Cloud** site that you can administer. Use a test or development site, not one with real customer
  data: Kept is a hackathon submission and is not production ready;
- for the optional customer-acceptance flow: **Jira Service Management** on the same site, a service desk, and
  a second Atlassian account that is a **portal-only customer** of that service desk.

Kept runs entirely on Atlassian Forge. It has no external services, sends nothing outside Atlassian, and makes
no AI or language-model calls.

## 1. Install

1. Open the installation link given with the Kept submission. The Developer Console generates it, and it
   always installs the production version of the app.
2. Choose your site and **Jira**.
3. Review the permissions and approve them:

   | Scope                       | Why Kept needs it                                                                      |
   | --------------------------- | -------------------------------------------------------------------------------------- |
   | `read:jira-user`            | Show owner names and check membership of the Editor group                              |
   | `read:jira-work`            | Read the issues linked to a commitment to forecast delivery                            |
   | `write:jira-work`           | Keep the Kept entity property on linked issues up to date, and add Kept's comments     |
   | `read:servicedesk-request`  | Read the customer's delivery-confirmation request                                      |
   | `write:servicedesk-request` | Raise that request for the customer, and add internal comments                         |
   | `report:personal-data`      | Report stored Atlassian account IDs to Atlassian, as Atlassian's privacy rules require |

4. Installing starts the creation of Kept's tables in Forge SQL in the background. Open **Apps → Kept** in
   Jira. If Kept shows an error straight after installing, wait a minute and reload.

## 2. Choose who can edit (required)

Kept has two roles: Viewers (any Jira user, read-only, never sees ARR) and Editors (members of one Jira group).
Until the group is set, **nobody can edit**. This is deliberate, so a new install is closed by default.

1. In Atlassian administration, create a Jira group, for example `kept-commitment-editors`, and add yourself.
2. In Kept, open **Settings**. Only Jira administrators can open it.
3. Under **Access and time**, enter the group name in **Commitment Editors group**. Also set **Time zone**
   (for example `Asia/Kolkata`), which decides what "today" means for due dates, and **Currency**.
4. Select **Save settings**. Reload Kept: the role badge at the top right should now read **Role: Editor**.

The **Get started with Kept** checklist on the Commitments page shows which setup steps are done.

## 3. Record your first commitment

1. On **Commitments**, select **New commitment**.
2. Fill in **Customer**, **Commitment** (what was promised), **Due date** (the contractual date), and
   optionally **Owner**, **Grace days**, **ARR**, **Consequence if missed** and **Contract reference**.
3. Select **Save and activate**. **Save as Draft** keeps it out of forecasting until you activate it.

To record several commitments at once, use **Import CSV**. **Download template** gives the expected headings.
Imported rows are created as Drafts.

## 4. Link the Jira work and read the forecast

1. Open the commitment and, under **Linked work**, search for the Jira issues that deliver the promise and
   link them. You can also link from the **Customer commitments** panel in a Jira issue (new issue view).
2. Kept forecasts a delivery date from the linked issues and shows the **Promise Delta**: the contract date
   minus the forecast date. A positive number means spare days, a negative number means late. When facts are
   missing or stale, the status is **Unknown**, never a false green.
3. Try **Risk**, **Dependencies** and **Release impact** from the left-hand menu. In a Jira issue, the panel's
   what-if preview shows how a date change would move every promise that depends on that issue. Nothing is
   saved.
4. **Open Full Dossier** opens the full detail, with the evidence and the append-only audit trail. The Proof
   Pack, an evidence summary for sharing, never contains ARR.

## 5. Customer acceptance in Jira Service Management (optional)

In Kept, Jira "Done" is not the same as "Fulfilled". When every linked issue is done, the commitment becomes
**Delivered, awaiting acceptance**, and only the customer's own confirmation makes it **Fulfilled**.

1. In **Settings → Customer acceptance**, choose the **Service desk** and a **Request type** whose only required
   fields are Summary and Description.
2. Under **Who confirms for each customer**, enter the Atlassian account ID of the portal customer for each
   Kept customer, and save. A customer appears here once it has a commitment.
3. Link the Jira work before you activate the commitment, then move the linked issues to Done.
4. Kept raises a delivery-confirmation request in the service desk on the customer's behalf, at most once per
   delivery cycle.
5. Sign in to the portal as the customer and open that request. The **Delivery confirmation** panel shows only
   that customer's promise, with **Confirm delivery** and **Report a gap**.
6. **Confirm delivery** makes the commitment **Fulfilled**. **Report a gap** holds it until the work is
   delivered again, and the next delivery raises a new request.

The customer panel never shows ARR, forecasts, risk, owners, internal notes or other customers' promises.
Kept's comments on the request are internal, so the customer does not see them.

## What to check

- With the Editor group unset, nobody can edit. Once it is set, only group members can.
- Linking unfinished work gives a forecast and a Promise Delta. Removing the work, or letting it go stale,
  gives Unknown.
- Moving linked work to Done gives **Delivered, awaiting acceptance**, not Fulfilled.
- A portal customer sees only their own request, and only the eight allow-listed fields.
- **Export CSV** and the Proof Pack contain no ARR for Viewers.

## Known limitations

- Kept was verified on a Forge development site. The production build is the same code, but its live behaviour
  has not been tested on another site.
- Viewer behaviour (a non-Editor user) is covered by tests but has not been verified live.
- Discovery of candidate promises is pull-based: candidates appear when an Editor opens the inbox, at most 50
  per run.
- Kept sends no email or chat notifications to owners.
- The issue panel works in the new Jira issue view; the Jira mobile apps were not tested.
- If a customer has no mapped portal contact, delivery events for that customer are retried until the contact is
  mapped or the commitment is waived. Nothing is sent and nothing is lost.
- A duplicate acceptance request is still possible in rare recovery cases. The acceptance design (ADR 0023)
  explains exactly when.
- Roles are fixed: Viewer, Editor and Jira administrator. Only the Editor group name can be configured.

The full list is in the [README](../README.md#known-limitations).

## Your data

Kept stores its data in Forge SQL inside your Atlassian site. The only personal data it stores is Atlassian
account IDs: owners, editors, audit actors and mapped portal customers. Kept reports those IDs to Atlassian, as
Atlassian requires. When Atlassian reports an account as closed, Kept replaces the ID everywhere with the
placeholder `system:erased-account`. When you uninstall Kept, Forge deletes the app's data. See the
[Privacy Policy](privacy-policy.md) and the [Terms of Service](terms-of-service.md).

## Support

Prajwal Sutar, prajwalsutar116@gmail.com. Source code: <https://github.com/Unknown1502/kept-for-jira>
