---
name: fairshare
description: Check who is contributing to a student team project in Jira and Confluence, who is falling behind, and how teammates rated each other. Use when someone asks about workload balance, free-riders, or contribution in a Jira project that has the FairShare app.
---

# FairShare

FairShare measures contribution in a Jira project (story points of issues moved to Done, plus `weights.pageWeight`
points, default 0.5, per Confluence page created or edited in the project's linked space; admins can change both
weights) and runs anonymous peer review rounds. It is built for
student group projects and the lecturers who grade them.

## Tools

| Tool | Use it for |
|---|---|
| `list-at-risk-members` | "Who is falling behind in FS?" Fast answer: only flagged members. |
| `get-member-summary` | "How is Chi doing?" One member's numbers and peer review averages. |
| `get-contribution-report` | Full picture: every member, shares, unassigned work, peer review, warnings. |
| `suggest-rebalance` | "Split the remaining work fairly." Proposes issue moves with reasons; changes nothing. |
| `assign-issue` | Assigns ONE issue. **Only after the user explicitly confirms that exact issue and person.** |

Every tool needs `projectKey` (e.g. `FS`); ask for it if you do not know it. Report tools and `suggest-rebalance`
also take optional `days` (default 14). `get-member-summary` needs `member` (name or account id). `assign-issue`
needs `issueKey` and `assigneeAccountId` (from `suggest-rebalance`) and takes no `days`. Data is read with the caller's own Jira and Confluence permissions.

**Before first use:** a site admin enables the FairShare tools under Atlassian Administration > Apps > Sites >
your site > Connected apps, and each user opens the FairShare page in their Jira project once to grant the app
access. If a tool returns an authentication or permission error, ask the user to do that and retry.

## How to explain results

- Trust the returned `atRisk` flag. It is set when a member's share is below `weights.atRiskRatio` of an equal
  split (default 0.5: with 4 members, below 12.5%), and only when the team has more than one member and completed some work at all. Always say why,
  with numbers and issue keys, e.g. "Chi completed 1 point (FS-4) out of 14".
- Mention `storyPoints` and `docPoints` separately so documentation work is visible.
- State any `warnings` first: they mean the numbers are incomplete (no story point field, no linked space, etc.).
- Peer review scores are anonymous averages (1-5) from the last closed round, shown only when at least 3 teammates
  reviewed someone. A `flag` means ratings and measured activity disagree. Never guess who gave a rating.
- Data misses work done outside Jira and Confluence. Suggest a conversation, not a verdict.
