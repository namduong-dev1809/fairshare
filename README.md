# FairShare

**Fair, transparent contribution for student team projects in Jira and Confluence.**

In university group projects, one or two students often carry the team while others coast. Lecturers cannot see
who did what, so everyone gets the same grade, and peer review forms turn into polite 5/5s. FairShare measures
contribution from the work itself, warns the team early, and lets teammates review each other anonymously.

Built on [Atlassian Forge](https://developer.atlassian.com/platform/forge/) for
[Codegeist 2026](https://codegeist2026.devpost.com/) (Apps for Specialized Industries – education).

## What it does

| Where | What you get |
|---|---|
| **FairShare tab** in a Jira project | Per-member table and chart: story points done, Confluence pages edited, total, share, *At risk* flag; 7/14/30-day window. |
| **Rovo agent** "FairShare" | Ask "Who is falling behind in FS?"; the agent is instructed to answer in your language with numbers and issue keys, not a bare score. |
| **MCP tools** (Claude, Cursor, …) | `get-contribution-report`, `get-member-summary`, `list-at-risk-members`, `suggest-rebalance`, `assign-issue`, plus [`skill.md`](fairshare/skill.md). |
| **Weekly Confluence report** | A report page in the team's space, updated every week (history keeps past weeks) for the lecturer. |
| **Anonymous peer review** | Rounds opened by the project admin; 4 criteria (quality, reliability, communication, initiative) rated 1–5. |
| **Fairer split of open work** | "Suggest a fairer split": who could take which open issue so loads even out, with reasons. Nothing changes until someone clicks **Assign** (or confirms in Rovo/MCP); the move runs with that person's Jira permissions. |
| **Lecturer overview** | A Jira page "FairShare – All teams": up to 50 projects the viewer can browse per search (filter by name/key for more), with members, points, at-risk names, peer review flags and data warnings. |
| **Early warning (opt-in)** | Admins can have at-risk members @-mentioned in the weekly Confluence report, so Confluence may notify them. |
| **Discrepancy check** | When a round closes: overall rating ≥ 4 but at risk → "rated highly, low activity"; rating ≤ 2.5 but at least an equal share → "rated low, high activity". Compared with contribution over a lookback equal to the round's length in whole days (rounded up, minimum 1). |

## How contribution is measured

- **Members** are the active human users assignable in the Jira project. If lecturers or admins are assignable,
  they count too (the agent is told to point that out rather than flag them).
- **Story points**: issues currently in the Done status category whose status category changed inside the window,
  credited to the **current assignee** with the current estimate. Issues without an estimate count as 1 point,
  an explicit 0 stays 0. Reassigning a finished issue moves its credit.
- **Docs**: **0.5 per Confluence page** (project admins can choose 0, 0.25, 0.5 or 1) a member created or edited in the linked space during the window (once per
  page). The space homepage and FairShare's own report page do not count.
- A member is **at risk** when their share of the total is below **half of an equal split** (4 members: below 12.5%;
  admins can choose 25%, 50% or 75%),
  only when the team has more than one member and completed some work.
- Work assigned to nobody, or to bots/apps/deactivated accounts, is kept out of the shares. The Jira tab and
  `get-contribution-report` list it separately; the weekly Confluence report lists only unassigned issues.
- Limits, shown as warnings: up to 200 Confluence pages per report; roster lookup covers the first 1,000 site users.
- Work done outside Jira and Confluence is invisible. FairShare is a conversation starter for the team and the
  lecturer, not grading evidence on its own.

## Privacy by design

- **Live views** (project page, Rovo agent, MCP tools) read data **as the person asking** (`asUser()`), so they only
  show issues and pages that person can open.
- The **weekly Confluence report** is built as the admin who linked the space (Forge user impersonation, never as an
  all-seeing app) and is then readable by everyone who can read that page: it shows names, totals and issue keys,
  but never page titles or peer review comments. Only a project admin who can see the space can link it.
- **Peer review**: during a round, each person's ratings are stored under their account so they can change them.
  When the round closes, results are computed once and frozen (as the closing admin sees the project), then the
  raw ratings are deleted (a failed delete is logged; frozen results never read them again). Scores appear only
  with **at least 3 reviewers**, reviewer counts are hidden, and written comments go **only to the person they are
  about**.

- **Personal data reporting**: a weekly job reports stored account IDs to Atlassian, removes closed accounts from
  FairShare's storage and refreshes changed names (published Confluence pages are left to your admins).

## Architecture

```
Jira project page (UI Kit) ─┐
Rovo agent / MCP tools ─────┼─► buildReport(client, project, days) ─► Jira REST (issues, roster)
Weekly scheduled trigger ───┘           │                            └► Confluence REST (pages, versions)
                                        ├─ contributions.js  (pure scoring, tested)
                                        ├─ peer.js           (validation, anonymous aggregation, discrepancies)
                                        └─ report-page.js    (Confluence storage-format report, escaped)
Forge KVS: space link per project id, peer review rounds and frozen results, report page id
```

One `buildReport` feeds every surface, so they all apply the same rules. Numbers can still differ by caller
permissions, time window (live views default to 14 days, the weekly report uses 7) and when they were generated.

## Run it yourself

Requires Node.js ≥ 24.22.1 and the [Forge CLI](https://developer.atlassian.com/platform/forge/getting-started/).

```bash
cd fairshare
npm install
npm test                      # 40 tests: scoring, rebalancing, peer review, report page, privacy job, and the backend against faked Jira/Confluence/KVS
forge register                # registers the app under your Atlassian developer account
forge deploy -e development
forge install --site <your-site>.atlassian.net --product jira -e development
forge install --site <your-site>.atlassian.net --product confluence -e development
```

### Demo path

1. Open a Jira project with a few Done issues (with story points) → **FairShare** tab (this also grants the app
   access for your account).
2. As project admin, link a Confluence space at the bottom of the page, then **Publish report now** (needs
   permission to create pages in that space) and open the report page in Confluence.
3. Peer review needs **at least 4 project members** (3 reviewers per person, no self-review): open a round, let three
   teammates submit, close the round, and see averages and discrepancy flags in the FairShare tab.
4. Rovo agent: requires Rovo on the site (e.g. Teamwork Collection). MCP tools: enable them under Atlassian
   Administration → Apps → Sites → your site → Connected apps, then connect
   `https://mcp.atlassian.com/forge/<app-id>` from Claude or Cursor.

## Repository

- `fairshare/` – the Forge app (`manifest.yml`, `src/`, tests, `skill.md`)
- `legal/` – privacy policy and terms of service; `submission/assets/` – logo and thumbnail
