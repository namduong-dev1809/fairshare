// Getting-started checklist derived from a contribution report, so a fresh install never shows an unexplained empty page.

/**
 * @param {object} report Result of buildReport (without `error`).
 * @returns {{steps: Array<{key: string, label: string, done: boolean, hint: string}>, complete: boolean}}
 *   `complete` is true once the steps FairShare needs for useful numbers are done; Confluence and peer review are optional.
 */
export function setupSteps(report) {
  const steps = [
    {
      key: 'members',
      label: 'At least two people can be assigned issues in this project',
      done: report.members.length >= 2,
      hint:
        'Ask a project admin to add teammates with a role that can be assigned issues: Project settings → Access (team-managed) or → People (company-managed).',
    },
    {
      key: 'points',
      // The field check is site-wide, so the label says exactly that rather than promising this project uses it.
      label: 'A story point field exists on this site',
      done: report.storyPointField === true,
      hint: 'Team-managed: Project settings → Features → Estimation → Story points. Company-managed: add the "Story Points" field to the issue screens. Issues without an estimate count as 1 point.',
    },
    {
      key: 'done',
      label: `Some contribution points were earned in the last ${report.days} days`,
      done: report.totalPoints > 0,
      hint: 'Move a few issues to Done (with estimates), or choose a longer window above.',
    },
    {
      key: 'space',
      label: 'Optional: a Confluence space is linked for documentation',
      done: Boolean(report.spaceKey),
      hint: 'A project admin links the team space in the Settings tab; pages edited there then count.',
      optional: true,
    },
    {
      key: 'peer',
      label: 'Optional: a peer review round has been closed',
      done: Boolean(report.peerReview),
      hint: 'A project admin opens a round in the Peer review tab; results need at least 3 reviewers per person.',
      optional: true,
    },
  ];
  return { steps, complete: steps.filter((s) => !s.optional).every((s) => s.done) };
}
