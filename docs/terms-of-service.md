# Terms of Service

**Kept — Customer Commitment Intelligence Platform for Jira**

Last updated: 22 December 2026. Effective date: 22 December 2026.

These Terms of Service ("Terms") apply to your use of Kept — Customer Commitment Intelligence
Platform for Jira ("Kept"). Kept is an Atlassian Forge app built and published by an independent
developer, Prajwal Sutar ("we", "us").

You accept these Terms by installing or using Kept. If you install Kept for an organization, you
confirm that you are allowed to accept these Terms on its behalf. In that case, "you" means the
organization and the people who use Kept on its Jira site.

Our [Privacy Policy](privacy-policy.md) explains how Kept handles information. It forms part of
these Terms.

## 1. What Kept does

Kept helps teams keep track of the promises they make to customers. It does four things:

- it records customer commitments and links them to the Jira work that delivers them;
- it forecasts whether that work will meet the promised date;
- it asks the customer to confirm delivery through Jira Service Management;
- it keeps an audit trail of every change.

Kept is a decision-support tool. Its forecasts are estimates calculated from your Jira data. They
are not guarantees. Your commitments to your customers remain your responsibility.

## 2. Current status of Kept

- **Development stage.** Kept is under active development and was created for the Atlassian
  Codegeist 2026 hackathon. It has been tested on a Forge development site. It is not yet offered
  as a production-grade service.
- **No guarantees.** There is no service level agreement and no guaranteed support.
- **Price.** Kept is currently free of charge.
- **Try it first.** We recommend evaluating Kept on a test site before using it with important
  data.

## 3. Installing Kept

A site administrator installs Kept on an Atlassian Cloud site with Jira. The customer acceptance
features also need Jira Service Management. Your agreements with Atlassian still apply to your
Atlassian products. These Terms do not change them.

## 4. Your data

- **Ownership.** You own the information you and your users put into Kept, and the information Kept
  reads from your Jira site. We claim no ownership of it.
- **How Kept uses it.** Kept processes this information only to provide its features, as described
  in the Privacy Policy.
- **Where it lives.** Kept stores the information in Atlassian-hosted Forge storage that belongs to
  your installation. We do not receive a copy of it.

## 5. Your responsibilities

Administrators and users are responsible for:

- choosing the right Jira group for Kept Editors, and keeping your Jira permissions appropriate. Any
  Jira user who can open the Kept page can view commitments, except ARR;
- configuring the service desk and request type, and mapping each customer to the correct portal
  customer account. A wrong mapping sends a delivery-confirmation request to the wrong person;
- making sure you are allowed to enter the customer, commercial and personal information you put
  into Kept, and giving any notices the law requires;
- keeping sensitive personal information, such as health, financial account or government
  identification details, out of free-text fields;
- reviewing forecasts and statuses before you rely on them;
- protecting the CSV exports and printed Proof Packs you create.

## 6. Acceptable use

You must not use Kept to:

- break any law or anyone's rights, including privacy and intellectual property rights;
- send unwanted, misleading or abusive requests or messages to customers through Jira Service
  Management;
- try to get around Kept's permission checks, or reach data you are not allowed to see;
- probe or test Kept's security, except through responsible disclosure to us at prajwalsutar116@gmail.com;
- overload or disrupt Kept or Atlassian's platform, or deliberately exceed platform limits;
- upload malicious content.

## 7. Access and permissions

When an administrator installs Kept, they approve the Atlassian permissions it requests:

| Permission                  | Why Kept needs it                                                                               |
| --------------------------- | ----------------------------------------------------------------------------------------------- |
| `read:jira-user`            | To check the current user's groups (Editor membership) and Jira administrator permission        |
| `read:jira-work`            | To read issues, versions and search results for delivery evidence, linking and the issue picker |
| `write:jira-work`           | To write the `kept-commitments` issue property and post notification comments on linked issues  |
| `read:servicedesk-request`  | To list service desks and request types in Kept's settings                                      |
| `write:servicedesk-request` | To raise the delivery-confirmation request for the mapped portal customer                       |
| `report:personal-data`      | To report the account IDs Kept stores to Atlassian and learn which accounts were closed         |

Kept performs some actions as the person using it, so Jira's own permissions apply. It performs
others as the app: notification comments, issue properties and delivery-confirmation requests. A
future version that needs new permissions will ask an administrator to approve them.

## 8. Availability, updates and support

- **Availability.** Kept is provided "as is" and "as available". It may be unavailable at times,
  including during Atlassian platform outages or when platform limits apply.
- **Changes.** We may change, add or remove features.
- **Updates.** Atlassian applies minor updates automatically. Major updates, such as updates that
  need new permissions, need an administrator's approval.
- **Support.** Support is best effort, through the contact details below.

## 9. Intellectual property

- **Ownership.** We own Kept's software, design and documentation.
- **Source code.** The source code is visible in a public GitHub repository, but it is not licensed
  for copying, modification or redistribution.
- **Your right to use Kept.** While these Terms apply, you have a limited, non-exclusive,
  non-transferable and revocable right to use Kept with your Atlassian site.
- **Feedback.** If you send us feedback, we may use it without any obligation to you.

## 10. Disclaimers

To the extent the law allows, Kept is provided without warranties of any kind, express or implied.
This includes warranties of merchantability, fitness for a particular purpose, non-infringement,
accuracy of forecasts, and uninterrupted or error-free operation. Kept does not give legal,
financial or contractual advice.

## 11. Limitation of liability

To the extent the law allows:

- we are not liable for indirect, incidental, special, consequential or punitive damages, or for any
  loss of profits, revenue, data or goodwill;
- our total liability for all claims relating to Kept is limited to the amount you paid us for Kept
  in the twelve months before the claim. Kept is currently free.

Nothing in these Terms limits liability that cannot be limited by law.

## 12. Suspension and termination

- **You can stop at any time.** You can stop using Kept by uninstalling it from your site.
- **We can end your use.** We may suspend or end your right to use Kept if you break these Terms, or
  if we must do so for security or legal reasons.
- **We can stop offering Kept.** We may stop sharing Kept, stop releasing updates or discontinue it.
  When we reasonably can, we will give notice in the public repository.
- **What happens to your data.** After you uninstall Kept, Atlassian handles its stored data as
  described in the Privacy Policy. Comments, issue properties and requests that Kept wrote into Jira
  stay on your site.

Sections 4, 9, 10, 11 and 15 continue to apply after your use of Kept ends.

## 13. Changes to these Terms

We may update these Terms. We will change the "Last updated" date and note material changes at the
top. If you keep using Kept after a change takes effect, you accept the updated Terms.

## 14. General

- **Entire agreement.** These Terms and the Privacy Policy are the whole agreement between you and
  us about Kept.
- **Severability.** If a court finds part of these Terms unenforceable, the rest still applies.
- **No waiver.** If we do not enforce a term, we have not given up the right to enforce it later.
- **Transfers.** You may not transfer these Terms without our consent. We may transfer them if Kept
  is transferred to someone else.

## 15. Governing law

These Terms are governed by the laws of India, without regard to conflict-of-law rules. Subject to
applicable law, the courts of competent jurisdiction in Pune, Maharashtra, India have jurisdiction
over any dispute arising from these Terms or Kept. Where mandatory local law gives you additional
rights, those rights still apply.

## 16. Contact

Prajwal Sutar, prajwalsutar116@gmail.com

Public repository: <https://github.com/Unknown1502/kept-for-jira>
