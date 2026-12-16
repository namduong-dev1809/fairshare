// Pure logic for suggesting a fairer split of the remaining work, free of Forge imports for unit tests.

// A member counts as overloaded when their projected load exceeds the team average by this factor.
const OVERLOAD_FACTOR = 1.25;

/**
 * Suggests who should take which open issue so projected loads even out.
 * Projected load = points already completed in the window + points of open issues they hold.
 * 1. Unassigned open issues go, largest first, to whoever has the lowest projected load.
 * 2. Then overloaded members (heaviest first) hand their biggest gap-narrowing issue to the lowest-loaded member.
 * Each issue appears at most once, as original owner -> final owner. Nothing is changed in Jira: a person confirms.
 *
 * @param {Array<{accountId: string, name: string, points: number}>} members from the contribution report
 * @param {Array<{key: string, summary: string, points: number | null, assigneeId: string | null}>} openIssues
 * @param {number} maxSuggestions
 */
export function proposeRebalance(members, openIssues, maxSuggestions = 10) {
  if (members.length < 2) return { suggestions: [], before: [], after: [] };
  const issuePoints = (i) => (Number.isFinite(i.points) && i.points >= 0 ? i.points : 1);
  const load = new Map(members.map((m) => [m.accountId, m.points]));
  const name = new Map(members.map((m) => [m.accountId, m.name]));
  const held = new Map(members.map((m) => [m.accountId, []]));
  const unassigned = [];
  for (const issue of openIssues) {
    if (issue.assigneeId && held.has(issue.assigneeId)) {
      held.get(issue.assigneeId).push(issue);
      load.set(issue.assigneeId, load.get(issue.assigneeId) + issuePoints(issue));
    } else if (!issue.assigneeId) {
      unassigned.push(issue);
    }
    // Issues held by non-members (bots, people outside the project) are left alone.
  }
  const before = members.map((m) => ({ accountId: m.accountId, name: m.name, load: load.get(m.accountId) }));
  const byLoad = (dir) => [...load].sort((a, b) => dir * (a[1] - b[1]) || a[0].localeCompare(b[0])).map(([id]) => id);

  // Planned moves per issue: original owner, current planned owner, last reason.
  const moves = new Map();
  const move = (issue, from, to, reason) => {
    const points = issuePoints(issue);
    if (from) load.set(from, load.get(from) - points);
    load.set(to, load.get(to) + points);
    const planned = moves.get(issue.key) ?? { issue, original: from };
    moves.set(issue.key, { ...planned, to, reason });
  };
  // Distinct issues whose final owner differs from the original one.
  const effective = () => [...moves.values()].filter((m) => m.to !== m.original).length;

  for (const issue of [...unassigned].sort((a, b) => issuePoints(b) - issuePoints(a))) {
    if (effective() >= maxSuggestions) break;
    const to = byLoad(1)[0];
    held.get(to).push(issue);
    move(issue, null, to, 'Unassigned; goes to the member with the lowest projected load.');
  }

  for (let guard = 0; guard < 100 && effective() < maxSuggestions; guard++) {
    const average = [...load.values()].reduce((a, b) => a + b, 0) / load.size;
    const light = byLoad(1)[0];
    let moved = false;
    // Try every overloaded member, heaviest first: one with nothing movable must not block the others.
    for (const heavy of byLoad(-1)) {
      if (load.get(heavy) <= average * OVERLOAD_FACTOR || heavy === light) break;
      const gap = load.get(heavy) - load.get(light);
      // Moving p points changes the gap by 2p, so any p < gap narrows it; take the biggest such issue.
      const candidate = held
        .get(heavy)
        .filter((i) => issuePoints(i) > 0 && issuePoints(i) < gap)
        .sort((a, b) => issuePoints(b) - issuePoints(a))[0];
      if (!candidate) continue;
      held.get(heavy).splice(held.get(heavy).indexOf(candidate), 1);
      held.get(light).push(candidate);
      move(candidate, heavy, light, `${name.get(heavy)} carries well above the team average; ${name.get(light)} has the lowest load.`);
      moved = true;
      break;
    }
    if (!moved) break;
  }

  const suggestions = [...moves.values()]
    .filter((m) => m.to !== m.original)
    .map(({ issue, original, to, reason }) => ({
      issueKey: issue.key,
      summary: issue.summary,
      points: issuePoints(issue),
      from: original,
      fromName: original ? name.get(original) : null,
      to,
      toName: name.get(to),
      reason,
    }));
  const after = members.map((m) => ({ accountId: m.accountId, name: m.name, load: load.get(m.accountId) }));
  return { suggestions, before, after };
}
