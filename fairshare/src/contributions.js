// Pure scoring logic for FairShare, kept free of Forge imports so it can be unit tested with `node --test`.

// Issues with no story point estimate still count, so teams that skip estimation are not scored as zero.
export const DEFAULT_POINTS = 1;

// A Confluence page a member created or edited is worth less than delivered work, so documentation counts but cannot dominate.
export const PAGE_WEIGHT = 0.5;

// A member is "at risk" when their share is below this fraction of an equal split (e.g. 4 members -> below 12.5%).
export const AT_RISK_RATIO = 0.5;

/** Empty per-member record; `points` is the total of story points and weighted Confluence pages. */
function newEntry(accountId, name) {
  return { accountId, name, points: 0, storyPoints: 0, docPoints: 0, issues: [], pages: [] };
}

/**
 * Turns completed Jira issues and Confluence page edits into a per-member contribution summary.
 *
 * @param {Array<{key: string, assignee: {accountId: string, displayName: string} | null, points: number | null}>} issues
 * @param {Array<{accountId: string, displayName: string}> | null} roster Team members (null = credit every assignee); seeding them means people with zero completed work still appear (and get flagged).
 * @param {Array<{authorId: string, pageId: string, title: string}>} pageEdits One entry per (author, page) edited in the window.
 * @param {{pageWeight?: number, atRiskRatio?: number}} weights Per-project overrides of PAGE_WEIGHT and AT_RISK_RATIO.
 *   nonMemberPages lists pages with at least one edit by someone outside the roster; members' own edits on them still count.
 * @returns {{totalPoints: number, unassignedIssues: string[], nonMemberIssues: string[], nonMemberPages: string[], members: Array<{accountId: string, name: string, points: number, storyPoints: number, docPoints: number, issues: string[], pages: string[], share: number, atRisk: boolean}>}}
 */
export function summarizeContributions(issues, roster = null, pageEdits = [], { pageWeight = PAGE_WEIGHT, atRiskRatio = AT_RISK_RATIO } = {}) {
  const byMember = new Map((roster ?? []).map((user) => [user.accountId, newEntry(user.accountId, user.displayName)]));
  const unassignedIssues = [];
  const nonMemberIssues = [];
  const nonMemberPages = [];

  for (const issue of issues) {
    // Unassigned work cannot be credited to anyone, so it is reported separately instead of being dropped silently.
    if (!issue.assignee) {
      unassignedIssues.push(issue.key);
      continue;
    }
    // Work by apps, bots or deactivated accounts would distort the team's shares, so it is listed apart from the roster.
    // A supplied roster is enforced even when empty; only an omitted roster (null) credits every assignee.
    if (roster && !byMember.has(issue.assignee.accountId)) {
      nonMemberIssues.push(issue.key);
      continue;
    }
    // An explicit 0 estimate is kept as 0; only a missing estimate falls back to the default.
    const points = Number.isFinite(issue.points) && issue.points >= 0 ? issue.points : DEFAULT_POINTS;
    const entry = byMember.get(issue.assignee.accountId) ?? newEntry(issue.assignee.accountId, issue.assignee.displayName);
    entry.storyPoints += points;
    entry.issues.push(issue.key);
    byMember.set(entry.accountId, entry);
  }

  // Page edits only carry an account id, so they can only be credited to known roster members.
  const seenEdits = new Set();
  for (const edit of pageEdits) {
    const id = `${edit.authorId}:${edit.pageId}`;
    if (seenEdits.has(id)) continue; // several edits of one page by one person count once
    seenEdits.add(id);
    const entry = byMember.get(edit.authorId);
    if (!entry) {
      if (!nonMemberPages.includes(edit.title)) nonMemberPages.push(edit.title);
      continue;
    }
    entry.docPoints += pageWeight;
    entry.pages.push(edit.title);
  }

  const members = [...byMember.values()];
  for (const m of members) m.points = m.storyPoints + m.docPoints;
  const totalPoints = members.reduce((sum, m) => sum + m.points, 0);
  const fairShare = members.length ? 1 / members.length : 0;

  for (const m of members) {
    m.share = totalPoints ? m.points / totalPoints : 0;
    // With no completed points at all there is nothing to compare against, so nobody is flagged.
    m.atRisk = totalPoints > 0 && members.length > 1 && m.share < fairShare * atRiskRatio;
  }
  // Highest contributor first, which is the order people expect when reading a report.
  members.sort((a, b) => b.points - a.points);

  return { totalPoints, unassignedIssues, nonMemberIssues, nonMemberPages, members };
}
