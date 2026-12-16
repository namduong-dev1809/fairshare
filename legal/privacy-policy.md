# FairShare – Privacy Policy

_Last updated: 31 October 2026_

FairShare is an Atlassian Forge app for Jira and Confluence, developed by Nam Dương Thành, an independent student
developer ("we"). This policy explains what data FairShare reads, stores, shows and logs when installed on an
Atlassian site.

## 1. Where data goes

- FairShare runs on Atlassian's Forge platform ("Runs on Atlassian"). We operate no servers of our own, FairShare
  makes no network calls outside Atlassian, uses no analytics or advertising services, and we sell no data.
- Results are shown to people on your site, and can leave Atlassian only through features your admins enable:
  the **Rovo agent** (processed by Atlassian Rovo under your Atlassian agreement) and **MCP tools**, which an admin can
  expose to external AI clients such as Claude or Cursor. Once a user connects such a client, the results it receives
  (names, account IDs, issue keys and summaries, Confluence page titles, points, flags and peer review averages) are handled under
  that client's own policies.
- If you email us, your message is handled by our email provider (Gmail).
- FairShare changes Jira data in one case only: when a person confirms a suggested move ("Assign" button, or the
  assign-issue action in Rovo or an MCP client), it changes that issue's assignee **as that person**, so Jira's own
  "Assign issues" permission applies. Like any assignment, it may trigger Jira's normal notifications, depending on
  your site's and users' notification settings.

## 2. Data read to build a report

With the permissions of the person using FairShare (or, for the weekly report, of the admin who linked the space),
FairShare reads:

- **Jira**: project ID and key; story point field definitions; completed issues in the chosen window (key,
  assignee, story point estimate); open issues when a fairer split is requested (key, summary, assignee, estimate);
  the project's assignable users (account ID, display name, account type, active status); whether the site has more
  than 1,000 users; the user's project admin permission; on the "All teams" page, the projects the viewer can browse
  (ID, key, name).
- **Confluence** (only if a space is linked): the space's ID and homepage; IDs and titles of pages edited in the
  window; author account ID and date of each page version; and the report page FairShare maintains.

This data is processed to produce the report and is not stored, except as listed in section 3. Live views (the Jira
tab, Rovo agent and MCP tools) show it, including Confluence page titles and issue keys, only to people allowed to
read the underlying Jira and Confluence data.

## 3. Data stored by FairShare

Stored in Forge storage on Atlassian's infrastructure, per installation:

| Stored item | Contents | How long it stays in FairShare's storage |
|---|---|---|
| Space link (per project ID) | Confluence space key; account ID of the admin who linked it; when it was linked | Until the link is changed or removed; the account ID is removed if the account is closed |
| Scoring settings (per project ID) | Page weight and at-risk threshold chosen by a project admin | Until changed |
| Early-warning setting (per project ID) | Whether at-risk members are @-mentioned in the weekly report | Until changed |
| Report page record (per project ID and space key) | ID of the Confluence page FairShare writes | No automatic removal; kept when the space is unlinked |
| Peer review rounds (per project ID) | Round ID, name, status, open/close dates; after closing, frozen results per member: account ID, display name (and when it was last refreshed), average scores, discrepancy flag, comparison period | The 20 most recent rounds; older rounds and their results are removed when a new round opens. A project admin can delete all closed rounds when no round is open or closing (Peer review → Delete closed review results) |
| Ratings during an open round (per reviewer) | Reviewer account ID, ratings and comments per reviewed member, submission time | Deletion is attempted when the round closes, and again when the round drops out of the latest 20 (best effort: a failed deletion is logged, not retried); a round never closed keeps them; a project admin's "Delete closed review results" also removes any left behind |
| Feedback (per round and member) | Comments about that member, without the reviewer's identity | Deleted (best effort) when the round drops out of the latest 20 rounds, or when a project admin deletes the closed review results |

When an app is uninstalled or data is deleted, Atlassian removes it from active storage and handles any remaining
copies under its own [Forge data lifecycle policy](https://developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/).
We do not promise immediate destruction of those copies.

## 4. The weekly Confluence report

If a project admin links a space, FairShare writes a report page there every week (and when an admin clicks
"Publish report now"). If a project admin turns on the early warning, at-risk members are @-mentioned on that page
(their account ID becomes a profile link), and Confluence may notify them by e-mail or on mobile depending on their
own settings. It contains member names, points, shares, page-edit counts, **at-risk** statuses,
each member's completed issue keys, unassigned issue keys, warnings, round names and peer review averages and flags, but never Confluence page titles
or written comments. It is built with the access of the admin who linked (or published) it, and can then be read by
anyone who can read that page, which may be a wider group. Confluence keeps every earlier version in page history;
unlinking or uninstalling FairShare does **not** delete the page or its history. Admins should link a space whose
audience is appropriate and manage existing pages themselves.

## 5. Peer review: what is and isn't anonymous

- Other users never see who gave which rating. Averages appear only when at least three teammates reviewed a member,
  and reviewer counts are hidden.
- While a round is open, each reviewer's answers are stored linked to their account so they can edit them.
- Averages can still reveal information (for example, a top average shows that all or nearly all reviewers gave the highest score), and the wording
  of a comment can identify its author. Treat results as feedback, not secrets.
- Frozen results and discrepancy flags reflect the project as the closing admin could see it, and stay visible as
  stored, even for people who later leave the project.

## 6. Logs

FairShare writes operational and error logs to Atlassian's Forge logging, for example project IDs, Confluence page
IDs, titles and URLs, publication results and error messages (which can include parts of Jira or Confluence
responses). If your site admin enables log sharing, we can view these logs for troubleshooting; Atlassian keeps them
available for about 30 days. Logs we download for troubleshooting are deleted once the issue is resolved.

## 7. Your choices and rights

- Project admins can unlink the Confluence space; site admins can disable MCP exposure, disable log sharing, or
  uninstall the app.
- Every week FairShare reports the account IDs it stores to Atlassian's personal data reporting API. For accounts
  Atlassian reports as **closed**, FairShare removes them from its storage (link owner, frozen results become
  "Former member", ratings and feedback are deleted). For accounts reported as **updated**, stored display names are
  refreshed: because no user is present in this weekly job, FairShare reads those display names from Jira **as the
  app** (the only app-level read it makes). If the closed account was the admin who linked a Confluence space, the
  weekly report stops until another project admin links the space again. Each record is handled separately; a
  failure is logged and retried the next week. Confluence report
  pages already published are product content and are not changed: your admins control them.
- You can also email us with your site URL to ask about, correct or delete data stored by FairShare.

## 8. Contact

Nam Dương Thành – dtnam2007bk@gmail.com

## 9. Changes

We will update this page when FairShare's data handling changes, and change the date at the top.
