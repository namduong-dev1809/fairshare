// Pure peer-review logic for FairShare (validation, anonymous aggregation, discrepancy check), free of Forge imports.

// The four rubric criteria every teammate is rated on, 1 (poor) to 5 (excellent).
export const CRITERIA = ['quality', 'reliability', 'communication', 'initiative'];

// Results for a member are only shown once this many teammates reviewed them. With 2, a reviewer who knows their own
// rating could subtract it from the average and recover the other person's; 3 leaves at least two unknown ratings.
export const MIN_REVIEWERS = 3;

export const MAX_COMMENT_LENGTH = 500;

// "Rated highly" / "rated poorly" thresholds on the 1-5 overall average used by the discrepancy check.
const HIGH_RATING = 4;
const LOW_RATING = 2.5;

/**
 * Validates and normalises one reviewer's submission. Throws with a user-readable message on bad input.
 *
 * @param {{ratings: Object<string, Object<string, number>>, comments?: Object<string, string>}} submission keyed by teammate accountId
 * @param {string} reviewerId accountId of the person submitting
 * @param {string[]} teammateIds accountIds the reviewer must rate (the roster without the reviewer)
 */
export function validateSubmission(submission, reviewerId, teammateIds) {
  const ratings = {};
  const comments = {};
  for (const targetId of teammateIds) {
    if (targetId === reviewerId) continue; // nobody reviews themselves
    const given = submission?.ratings?.[targetId];
    if (!given) throw new Error('Please rate every teammate on every criterion.');
    ratings[targetId] = {};
    for (const criterion of CRITERIA) {
      const value = given[criterion];
      if (!Number.isInteger(value) || value < 1 || value > 5) {
        throw new Error('Please rate every teammate on every criterion.');
      }
      ratings[targetId][criterion] = value;
    }
    const comment = String(submission?.comments?.[targetId] ?? '').trim();
    if (comment.length > MAX_COMMENT_LENGTH) throw new Error(`Comments are limited to ${MAX_COMMENT_LENGTH} characters.`);
    if (comment) comments[targetId] = comment;
  }
  return { ratings, comments };
}

/**
 * Averages all submissions per reviewed member. Members with fewer than MIN_REVIEWERS reviewers get no numbers,
 * only their reviewer count. Comments are returned without reviewer identity, sorted so order reveals nothing.
 *
 * @param {Array<{reviewerId: string, ratings: object, comments: object}>} submissions
 * @param {Array<{accountId: string}>} roster current team members; ratings of or by non-members are ignored
 */
export function aggregatePeerReviews(submissions, roster) {
  const memberIds = new Set(roster.map((u) => u.accountId));
  const byTarget = new Map(roster.map((u) => [u.accountId, { totals: Object.fromEntries(CRITERIA.map((c) => [c, 0])), reviewers: 0, comments: [] }]));

  for (const sub of submissions) {
    if (!memberIds.has(sub.reviewerId)) continue;
    for (const [targetId, given] of Object.entries(sub.ratings ?? {})) {
      const entry = byTarget.get(targetId);
      if (!entry || targetId === sub.reviewerId) continue;
      for (const c of CRITERIA) entry.totals[c] += given[c];
      entry.reviewers += 1;
      if (sub.comments?.[targetId]) entry.comments.push(sub.comments[targetId]);
    }
  }

  const result = {};
  for (const [accountId, entry] of byTarget) {
    if (entry.reviewers < MIN_REVIEWERS) {
      result[accountId] = { reviewers: entry.reviewers, averages: null, overall: null, comments: [] };
      continue;
    }
    const averages = Object.fromEntries(CRITERIA.map((c) => [c, round1(entry.totals[c] / entry.reviewers)]));
    const overall = round1(CRITERIA.reduce((sum, c) => sum + entry.totals[c], 0) / (entry.reviewers * CRITERIA.length));
    result[accountId] = { reviewers: entry.reviewers, averages, overall, comments: [...entry.comments].sort() };
  }
  return result;
}

/**
 * Compares peer ratings with measured contribution and flags members where the two disagree:
 * - "rated-high-low-activity": teammates rate them highly, but the data shows them at risk.
 * - "rated-low-high-activity": teammates rate them poorly, although they did at least an equal share.
 *
 * @param {Array<{accountId: string, share: number, atRisk: boolean}>} members from summarizeContributions
 * @param {object} aggregates from aggregatePeerReviews
 */
export function findDiscrepancies(members, aggregates) {
  const fairShare = members.length ? 1 / members.length : 0;
  return Object.fromEntries(
    members.map((m) => {
      const overall = aggregates[m.accountId]?.overall;
      let flag = null;
      if (overall != null && overall >= HIGH_RATING && m.atRisk) flag = 'rated-high-low-activity';
      if (overall != null && overall <= LOW_RATING && !m.atRisk && m.share >= fairShare) flag = 'rated-low-high-activity';
      return [m.accountId, flag];
    }),
  );
}

function round1(n) {
  return Math.round(n * 10) / 10;
}
