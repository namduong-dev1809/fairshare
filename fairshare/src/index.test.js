// Backend tests: src/index.js against in-memory fakes of Jira, Confluence, Forge KVS and the resolver.
// Run with `npm test` (needs --experimental-test-module-mocks, set in package.json).
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const now = new Date().toISOString();
const users = {
  a: { accountId: 'a', displayName: 'An', accountType: 'atlassian', active: true },
  b: { accountId: 'b', displayName: 'Binh', accountType: 'atlassian', active: true },
  c: { accountId: 'c', displayName: 'Chi', accountType: 'atlassian', active: true },
  d: { accountId: 'd', displayName: 'Dung', accountType: 'atlassian', active: true },
};
const bot = { accountId: 'bot', displayName: 'Automation', accountType: 'app', active: true };

// --- fake products -------------------------------------------------------------------------------
let world;
const calls = [];
beforeEach(() => {
  calls.length = 0;
  store.clear();
  world = {
    admin: true,
    roster: [users.a, users.b, users.c],
    issues: [
      { key: 'FS-1', fields: { assignee: users.a, customfield_10016: 5 } },
      { key: 'FS-2', fields: { assignee: users.b, customfield_10016: 3 } },
      { key: 'FS-3', fields: { assignee: null, customfield_10016: 2 } },
      { key: 'FS-4', fields: { assignee: bot, customfield_10016: 8 } },
    ],
    // 500 = space homepage, 777 = FairShare's own report page: neither may earn points.
    searchHits: [
      { content: { id: '500', title: 'Home' } },
      { content: { id: '501', title: 'Requirements' } },
      { content: { id: '777', title: 'FairShare contribution report (FS)' } },
    ],
    versions: { 501: [{ authorId: 'b', createdAt: now }, { authorId: 'c', createdAt: now }] },
    openIssues: [
      { key: 'FS-7', fields: { summary: 'Write tests', assignee: null, customfield_10016: 3 } },
      { key: 'FS-8', fields: { summary: 'Deploy', assignee: users.a, customfield_10016: 2 } },
    ],
    pages: {},
  };
});

const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });

function jira(path, opts) {
  calls.push(path);
  if (path === '/rest/api/3/field') return json([{ id: 'customfield_10016', name: 'Story point estimate' }]);
  if (path.startsWith('/rest/api/3/user/assignable/search')) {
    if (world.rateLimited > 0 && path.includes('startAt=0&')) {
      world.rateLimited -= 1;
      return json({}, 429);
    }
    return json(path.includes('startAt=0&') ? world.roster : []);
  }
  if (path.startsWith('/rest/api/3/users/search')) return json([]);
  if (path === '/rest/api/3/search/jql') {
    const { jql } = JSON.parse(opts.body);
    if (jql === 'project = "FS" AND statusCategory != Done') return json({ issues: world.openIssues, isLast: true });
    assert.match(jql, /^project = "FS" AND statusCategory = Done/);
    return json({ issues: world.issues, isLast: true });
  }
  const issue = path.match(/^\/rest\/api\/3\/issue\/([A-Z]+-\d+)(\/assignee|\?.*)?$/);
  if (issue) {
    const found = world.openIssues.find((i) => i.key === issue[1]);
    if (!found) return json({ message: 'not found' }, 404);
    if (issue[2] === '/assignee') {
      found.fields.assignee = Object.values(users).find((u) => u.accountId === JSON.parse(opts.body).accountId);
      return json(null, 204);
    }
    return json({ key: found.key, fields: { project: { key: 'FS' }, status: { statusCategory: { key: 'new' } }, ...found.fields } });
  }
  if (path === '/rest/api/3/project/FS' || path === '/rest/api/3/project/1') return json({ id: '1', key: 'FS' });
  if (path.startsWith('/rest/api/3/project/search')) {
    assert.match(path, /action=browse/);
    return json({ values: [{ id: '1', key: 'FS', name: 'FairShare Demo' }], isLast: true });
  }
  if (path.startsWith('/rest/api/3/user?accountId=')) return json({ displayName: 'Binh Renamed' });
  if (path.startsWith('/rest/api/3/mypermissions')) return json({ permissions: { ADMINISTER_PROJECTS: { havePermission: world.admin } } });
  return json({ message: `unexpected ${path}` }, 404);
}

function confluence(path, opts = {}) {
  calls.push(path);
  if (path.startsWith('/wiki/api/v2/spaces?keys=FSD')) return json({ results: [{ id: '99', homepageId: '500' }] });
  if (world.sameKeySpace && path === '/wiki/api/v2/spaces?keys=FS') return json({ results: [{ id: '98', homepageId: '500' }] });
  if (path.startsWith('/wiki/rest/api/search')) return json({ results: world.searchHits, _links: {} });
  const versions = path.match(/^\/wiki\/api\/v2\/pages\/(\d+)\/versions/);
  if (versions) return json({ results: world.versions[versions[1]] ?? [], _links: {} });
  if (path === '/wiki/api/v2/pages' && opts.method === 'POST') {
    const body = JSON.parse(opts.body);
    // Confluence refuses a second page with the same title in a space.
    if (Object.values(world.pages).some((p) => p.title === body.title)) return json({ message: 'duplicate title' }, 400);
    const id = String(800 + Object.keys(world.pages).length);
    world.pages[id] = { id, spaceId: body.spaceId, version: { number: 1 }, ...body };
    return json({ id, _links: { webui: `/pages/${id}` } });
  }
  const page = path.match(/^\/wiki\/api\/v2\/pages\/(\d+)$/);
  if (page) {
    const existing = world.pages[page[1]];
    if (!existing) return json({ message: 'not found' }, 404);
    if (opts.method === 'PUT') {
      const body = JSON.parse(opts.body);
      assert.equal(body.version.number, existing.version.number + 1);
      Object.assign(existing, body);
      return json({ id: existing.id, _links: { webui: `/pages/${existing.id}` } });
    }
    return json(existing);
  }
  return json({ message: `unexpected ${path}` }, 404);
}

// world.beforeJira lets a test run code while a request is "in flight".
const client = { requestJira: async (p, o) => (await world.beforeJira?.(p), jira(p, o)), requestConfluence: async (p, o) => confluence(p, o) };

// --- module mocks --------------------------------------------------------------------------------
const store = new Map();
const kvs = {
  // Copies on read, like the real KVS: code that forgets to save a change must fail these tests.
  get: async (k) => (store.has(k) ? structuredClone(store.get(k)) : undefined),
  set: async (k, v) => void store.set(k, structuredClone(v)),
  delete: async (k) => void store.delete(k),
  query() {
    let prefix = '';
    const q = {
      where: (_field, cond) => ((prefix = cond.prefix), q),
      limit: () => q,
      cursor: () => q,
      getMany: async () => ({
        results: [...store].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value: structuredClone(value) })),
      }),
    };
    return q;
  },
};
mock.module('@forge/kvs', { namedExports: { kvs, WhereConditions: { beginsWith: (prefix) => ({ prefix }) } } });
mock.module('@forge/api', {
  // Every request must act as a user; asApp() would bypass product permissions.
  defaultExport: {
    asUser: () => client,
    // asApp() is only allowed where a test opts in (the privacy job, which has no user).
    asApp: () => {
      if (!world.allowAsApp) throw new Error('asApp() must not be used');
      return client;
    },
  },
  namedExports: {
    privacy: { reportPersonalData: async (accounts) => ((world.reported = accounts), world.privacyUpdates ?? []) },
    route: (strings, ...vals) => strings.reduce((out, s, i) => out + s + (i < vals.length ? vals[i] : ''), '') },
});
mock.module('@forge/resolver', {
  defaultExport: class {
    defs = {};
    define(name, fn) {
      this.defs[name] = fn;
    }
    getDefinitions() {
      return this.defs;
    }
  },
});

const app = await import('./index.js');
const ctx = (accountId = 'a') => ({ accountId, extension: { project: { key: 'FS', id: '1' } } });

// --- tests ---------------------------------------------------------------------------------------
test('report: roster members, unassigned and bot work, and no Confluence link yet', async () => {
  const r = await app.getContributionReport({ projectKey: 'fs' });
  assert.equal(r.projectKey, 'FS');
  assert.deepEqual(r.members.map((m) => [m.name, m.points, m.atRisk]), [
    ['An', 5, false],
    ['Binh', 3, false],
    ['Chi', 0, true],
  ]);
  assert.deepEqual(r.unassignedIssues, ['FS-3']);
  assert.deepEqual(r.nonMemberIssues, ['FS-4']);
  assert.ok(r.warnings.some((w) => /No Confluence space linked/.test(w)));
  assert.equal(r.storyPointField, true);
});

test('report: with no link visible, a Confluence space with the project key is used, with a warning', async () => {
  world.sameKeySpace = true;
  try {
    const r = await app.getContributionReport({ projectKey: 'FS' });
    assert.equal(r.spaceKey, 'FS');
    assert.ok(r.warnings.some((w) => /project's key \(FS\) is used/.test(w)));
    assert.ok(!r.warnings.some((w) => /No Confluence space linked/.test(w)));
    // An admin's deliberate unlink must win over the fallback.
    world.admin = true;
    assert.deepEqual(await app.handler.setSpaceKey({ payload: { spaceKey: '' }, context: ctx() }), { spaceKey: null });
    const unlinked = await app.getContributionReport({ projectKey: 'FS' });
    assert.equal(unlinked.spaceKey, null);
    assert.ok(unlinked.warnings.some((w) => /No Confluence space linked/.test(w)));
  } finally {
    store.delete('confluence-space:1');
    world.sameKeySpace = false;
  }
});

test('report: a rate-limited roster read (HTTP 429) is retried instead of failing the report', async () => {
  world.rateLimited = 1;
  const r = await app.getContributionReport({ projectKey: 'FS' });
  assert.equal(r.error, undefined);
  assert.equal(r.members.length, 3);
  assert.equal(world.rateLimited, 0);
});

test('report: an invalid project key is rejected before any API call', async () => {
  const r = await app.getContributionReport({ projectKey: 'FS" OR project = X' });
  assert.match(r.error, /not a valid Jira project key/);
  assert.equal(calls.length, 0);
});

test('linking a space: admins only, the space must be visible, owner is recorded', async () => {
  world.admin = false;
  assert.match((await app.handler.setSpaceKey({ payload: { spaceKey: 'FSD' }, context: ctx() })).error, /Only project admins/);
  world.admin = true;
  assert.match((await app.handler.setSpaceKey({ payload: { spaceKey: 'NOPE' }, context: ctx() })).error, /not found/);
  assert.deepEqual(await app.handler.setSpaceKey({ payload: { spaceKey: 'FSD' }, context: ctx() }), { spaceKey: 'FSD' });
  const link = store.get('confluence-space:1');
  assert.deepEqual([link.spaceKey, link.ownerAccountId], ['FSD', 'a']);
  assert.ok(Date.parse(link.linkedAt) > 0);
});

test('docs: homepage and the report page earn nothing; other edits earn 0.5 per page', async () => {
  store.set('confluence-space:1', { spaceKey: 'FSD', ownerAccountId: 'a' });
  store.set('report-page:1:FSD', '777');
  const r = await app.getContributionReport({ projectKey: 'FS' });
  const byName = Object.fromEntries(r.members.map((m) => [m.name, m]));
  assert.equal(byName.Binh.docPoints, 0.5);
  assert.equal(byName.Chi.docPoints, 0.5);
  assert.ok(!calls.some((p) => p.includes('/pages/500/') || p.includes('/pages/777/')));
});

test('weights: admins pick from allowed values and the report uses them', async () => {
  assert.match((await app.handler.setWeights({ payload: { pageWeight: 3, atRiskRatio: 0.5 }, context: ctx() })).error, /offered values/);
  world.admin = false;
  assert.match((await app.handler.setWeights({ payload: { pageWeight: 1, atRiskRatio: 0.5 }, context: ctx() })).error, /Only project admins/);
  world.admin = true;
  assert.deepEqual(await app.handler.setWeights({ payload: { pageWeight: 1, atRiskRatio: 0.75 }, context: ctx() }), { pageWeight: 1, atRiskRatio: 0.75 });
  const r = await app.getContributionReport({ projectKey: 'FS' });
  assert.deepEqual(r.weights, { pageWeight: 1, atRiskRatio: 0.75 });
  assert.deepEqual((await app.listAtRiskMembers({ projectKey: 'FS' })).weights, { pageWeight: 1, atRiskRatio: 0.75 });
  assert.match((await app.handler.setWeights({ payload: { pageWeight: null, atRiskRatio: 0.5 }, context: ctx() })).error, /offered values/);
});

test('weights: corrupted stored values fall back to defaults with a warning', async () => {
  store.set('weights:1', { pageWeight: '0.25', atRiskRatio: null });
  const r = await app.getContributionReport({ projectKey: 'FS' });
  assert.deepEqual(r.weights, { pageWeight: 0.5, atRiskRatio: 0.5 });
  assert.ok(r.warnings.some((w) => /invalid/.test(w)));
});

test('publish: report page is created once and its id remembered; only admins may publish', async () => {
  store.set('confluence-space:1', { spaceKey: 'FSD', ownerAccountId: 'a' });
  const res = await app.handler.publishNow({ context: ctx() });
  assert.equal(res.title, 'FairShare contribution report (FS)');
  assert.equal(store.get('report-page:1:FSD'), '800');
  assert.doesNotMatch(world.pages['800'].body.value, /Requirements/); // page titles never published
  assert.doesNotMatch(world.pages['800'].body.value, /ri:user/); // no mentions unless opted in
  assert.deepEqual(await app.handler.setNotifyAtRisk({ payload: { enabled: true }, context: ctx() }), { enabled: true });
  // Second publish updates the same page instead of creating a duplicate.
  assert.equal((await app.handler.publishNow({ context: ctx() })).title, 'FairShare contribution report (FS)');
  assert.deepEqual(Object.keys(world.pages), ['800']);
  assert.equal(world.pages['800'].version.number, 2);
  assert.match(world.pages['800'].body.value, /ri:account-id="c"/); // Chi (0 points) is mentioned now
  world.admin = false;
  assert.match((await app.handler.publishNow({ context: ctx() })).error, /Only project admins/);
});

test('peer review: frozen anonymous results, raw ratings deleted, comments only for their subject', async () => {
  world.roster = Object.values(users);
  const all = (n) => ({ quality: n, reliability: n, communication: n, initiative: n });
  assert.deepEqual(await app.handler.openPeerRound({ payload: { name: 'Sprint 1' }, context: ctx() }), { ok: true });
  const { round } = await app.handler.getPeerState({ context: ctx() });

  for (const reviewer of ['a', 'b', 'd']) {
    const ratings = Object.fromEntries(Object.keys(users).filter((id) => id !== reviewer).map((id) => [id, all(id === 'c' ? 5 : 3)]));
    const comments = reviewer === 'a' ? { c: 'Quiet but helpful' } : {};
    const res = await app.handler.submitPeerReview({ payload: { roundId: round.id, submission: { ratings, comments } }, context: ctx(reviewer) });
    assert.deepEqual(res, { ok: true });
  }
  // A stale form from another round is refused.
  const stale = await app.handler.submitPeerReview({ payload: { roundId: 'old', submission: {} }, context: ctx('c') });
  assert.match(stale.error, /round has changed/);

  assert.deepEqual(await app.handler.closePeerRound({ context: ctx() }), { ok: true });
  assert.equal([...store.keys()].filter((k) => k.startsWith('peer-review:')).length, 0);

  const report = await app.handler.getReport({ payload: { days: 14 }, context: ctx() });
  const chi = report.peerReview.members.find((m) => m.name === 'Chi');
  assert.equal(chi.overall, 5);
  assert.equal(chi.flag, 'rated-high-low-activity'); // rated 5 but did 0 points
  assert.equal(chi.comments, undefined);
  assert.equal(report.peerReview.members.find((m) => m.name === 'Binh').overall, null); // only 2 reviewers

  assert.deepEqual((await app.handler.getPeerState({ context: ctx('c') })).feedbackForMe.comments, ['Quiet but helpful']);
  assert.deepEqual((await app.handler.getPeerState({ context: ctx('b') })).feedbackForMe.comments, []);
});

test('peer review: opening round 21 drops round 1 together with its stored feedback', async () => {
  const rounds = Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, name: `S${i}`, status: 'closed' }));
  store.set('peer-rounds:1', rounds);
  store.set('peer-feedback:1:r0:c', ['old note']);
  store.set('peer-feedback:1:r5:c', ['kept']);
  assert.deepEqual(await app.handler.openPeerRound({ payload: { name: 'Sprint 21' }, context: ctx() }), { ok: true });
  assert.equal(store.get('peer-rounds:1').length, 20);
  assert.equal(store.has('peer-feedback:1:r0:c'), false);
  assert.deepEqual(store.get('peer-feedback:1:r5:c'), ['kept']);
});

test('peer review: admins delete all closed results, including orphans, but never while a round is open', async () => {
  const closed = { id: 'r1', name: 'S1', status: 'closed', results: { members: [{ accountId: 'c', name: 'Chi' }] } };
  store.set('peer-rounds:1', [closed, { id: 'r2', name: 'S2', status: 'open' }]);
  store.set('peer-feedback:1:r1:c', ['note']);
  store.set('peer-review:1:r2:a', { ratings: {} });

  // An open round blocks deletion, so no submission or close can race with it.
  assert.equal((await app.handler.getPeerState({ context: ctx() })).canDeleteResults, false);
  assert.match((await app.handler.deletePeerResults({ context: ctx() })).error, /Close the open review round first/);
  assert.equal(store.has('peer-review:1:r2:a'), true);

  store.set('peer-rounds:1', [closed]);
  store.delete('peer-review:1:r2:a');
  store.set('peer-review:1:r1:a:b', { ratings: {} }); // leftover raw rating; account id with ':'
  store.set('peer-feedback:1:r0:c', ['orphan of a round already dropped from the list']);
  store.set('peer-feedback:10:r1:c', ['other project']);
  world.admin = false;
  assert.equal((await app.handler.getPeerState({ context: ctx() })).canDeleteResults, false);
  assert.match((await app.handler.deletePeerResults({ context: ctx() })).error, /Only project admins/);
  assert.equal(store.has('peer-feedback:1:r1:c'), true);
  world.admin = true;

  assert.equal((await app.handler.getPeerState({ context: ctx() })).canDeleteResults, true);
  assert.deepEqual(await app.handler.deletePeerResults({ context: ctx() }), { ok: true, deleted: 1 });
  assert.equal(store.has('peer-rounds:1'), false);
  assert.deepEqual([...store.keys()].filter((k) => k.startsWith('peer-')), ['peer-feedback:10:r1:c']);
  assert.equal((await app.handler.getReport({ payload: { days: 14 }, context: ctx() })).peerReview, null);
  assert.match((await app.handler.deletePeerResults({ context: ctx() })).error, /no closed review rounds/);
});

test('peer review: a submission that lands after its round closed and was deleted leaves nothing behind', async () => {
  world.roster = Object.values(users);
  assert.deepEqual(await app.handler.openPeerRound({ payload: { name: 'Sprint 1' }, context: ctx() }), { ok: true });
  const { round } = await app.handler.getPeerState({ context: ctx() });
  const all = { quality: 3, reliability: 3, communication: 3, initiative: 3 };
  const ratings = Object.fromEntries(['b', 'c', 'd'].map((id) => [id, all]));
  // While the reviewer's roster lookup is in flight, the round is closed and all results deleted.
  world.beforeJira = async (path) => {
    if (!path.startsWith('/rest/api/3/user/assignable/search')) return;
    world.beforeJira = null;
    assert.deepEqual(await app.handler.closePeerRound({ context: ctx() }), { ok: true });
    assert.equal((await app.handler.deletePeerResults({ context: ctx() })).ok, true);
  };
  const res = await app.handler.submitPeerReview({ payload: { roundId: round.id, submission: { ratings, comments: { c: 'hi' } } }, context: ctx('a') });
  assert.match(res.error, /closed before your review was saved/);
  assert.deepEqual([...store.keys()].filter((k) => k.startsWith('peer-')), []);
});

test('rebalance: suggests, then assigns only valid issues to project members', async () => {
  const r = await app.suggestRebalanceAction({ projectKey: 'FS' });
  // Chi (0 points) takes the unassigned FS-7; An (5 done + 2 open) is then overloaded and hands FS-8 to Binh.
  assert.deepEqual(r.suggestions.map((x) => [x.issueKey, x.toName]), [
    ['FS-7', 'Chi'],
    ['FS-8', 'Binh'],
  ]);
  assert.equal(r.openIssues, 2);

  assert.match((await app.assignIssueAction({ projectKey: 'FS', issueKey: 'OTHER-1', assigneeAccountId: 'c' })).error, /not an issue of project/);
  assert.match((await app.assignIssueAction({ projectKey: 'FS', issueKey: 'FS-7', assigneeAccountId: 'bot' })).error, /not an assignable member/);
  const ok = await app.assignIssueAction({ projectKey: 'FS', issueKey: 'FS-7', assigneeAccountId: 'c' });
  assert.deepEqual(ok, { ok: true, issueKey: 'FS-7', assignee: 'Chi', previousAssignee: null });
  assert.equal(world.openIssues[0].fields.assignee.accountId, 'c');
});

test('notify opt-in: admins only, strict booleans, default off, per project, can be turned off again', async () => {
  assert.equal((await app.handler.getSettings({ context: ctx() })).notifyAtRisk, false);
  world.admin = false;
  assert.match((await app.handler.setNotifyAtRisk({ payload: { enabled: true }, context: ctx() })).error, /Only project admins/);
  assert.equal(store.has('notify-at-risk:1'), false);
  world.admin = true;
  assert.match((await app.handler.setNotifyAtRisk({ payload: { enabled: 'yes' }, context: ctx() })).error, /on or off/);
  await app.handler.setNotifyAtRisk({ payload: { enabled: true }, context: ctx() });
  assert.equal((await app.handler.getSettings({ context: ctx() })).notifyAtRisk, true);
  const other = { accountId: 'a', extension: { project: { key: 'FS', id: '2' } } };
  assert.equal((await app.handler.getSettings({ context: other })).notifyAtRisk, false);

  store.set('confluence-space:1', { spaceKey: 'FSD', ownerAccountId: 'a' });
  await app.handler.setNotifyAtRisk({ payload: { enabled: false }, context: ctx() });
  await app.handler.publishNow({ context: ctx() });
  assert.doesNotMatch(Object.values(world.pages)[0].body.value, /ri:user/);
});

test('lecturer overview: lists browsable projects and summarises one team at a time', async () => {
  const list = await app.handler.listProjects({ payload: { query: 'Fair' } });
  assert.deepEqual(list, { projects: [{ id: '1', key: 'FS', name: 'FairShare Demo' }], more: false });
  const summary = await app.handler.getTeamSummary({ payload: { projectKey: 'FS', days: 14 } });
  assert.equal(summary.totalPoints, 8);
  assert.deepEqual(summary.atRisk, ['Chi']);
  assert.ok(summary.warnings.some((w) => /No Confluence space linked/.test(w)));
  assert.match((await app.handler.getTeamSummary({ payload: { projectKey: 'bad key' } })).error, /not a valid/);
});

test('personal data: reports stored accounts, erases closed ones, refreshes updated names', async () => {
  world.allowAsApp = true;
  store.set('confluence-space:1', { spaceKey: 'FSD', ownerAccountId: 'c', linkedAt: '2026-10-01T00:00:00.000Z' });
  store.set('peer-rounds:1', [
    { id: 'r1', name: 'S1', status: 'closed', closedAt: '2026-10-20T00:00:00.000Z', results: { periodDays: 14, members: [
      { accountId: 'b', name: 'Binh', overall: 4, flag: null },
      { accountId: 'c', name: 'Chi', overall: 3, flag: 'rated-high-low-activity' },
    ] } },
  ]);
  store.set('peer-review:1:r2:c', { ratings: { a: {} }, comments: {}, submittedAt: '2026-10-25T00:00:00.000Z' });
  store.set('peer-review:1:r2:a', { ratings: { c: {}, b: {} }, comments: { c: 'x' }, submittedAt: '2026-10-25T00:00:00.000Z' });
  store.set('peer-feedback:1:r1:c', ['note']);
  world.privacyUpdates = [
    { accountId: 'c', status: 'closed' },
    { accountId: 'b', status: 'updated' },
  ];

  await app.personalDataReport();

  assert.deepEqual(world.reported.map((a) => a.accountId).sort(), ['a', 'b', 'c']);
  // The oldest time we hold anything about c is reported, not the newest: feedback carries no timestamp, so the
  // conservative fallback wins (Atlassian then reports any change since).
  assert.equal(world.reported.find((a) => a.accountId === 'c').updatedAt, '2026-01-01T00:00:00.000Z');
  assert.equal(world.reported.find((a) => a.accountId === 'b').updatedAt, '2026-10-20T00:00:00.000Z');
  assert.deepEqual(store.get('confluence-space:1'), { spaceKey: 'FSD', linkedAt: '2026-10-01T00:00:00.000Z' });
  const members = store.get('peer-rounds:1')[0].results.members;
  assert.deepEqual(members.map((m) => [m.accountId, m.name]), [['b', 'Binh Renamed'], [null, 'Former member']]);
  assert.ok(members[0].nameFetchedAt);
  assert.equal(store.has('peer-review:1:r2:c'), false);
  assert.deepEqual(Object.keys(store.get('peer-review:1:r2:a').ratings), ['b']);
  assert.equal(store.has('peer-feedback:1:r1:c'), false);
});

test('personal data: account ids containing colons are erased in full', async () => {
  world.allowAsApp = true;
  const id = '712020:abc-def';
  store.set(`peer-review:1:r2:${id}`, { ratings: {}, comments: {}, submittedAt: '2026-10-25T00:00:00.000Z' });
  store.set(`peer-feedback:1:r1:${id}`, ['note']);
  world.privacyUpdates = [{ accountId: id, status: 'closed' }];
  await app.personalDataReport();
  assert.deepEqual(world.reported.map((a) => a.accountId), [id]);
  assert.equal(store.has(`peer-review:1:r2:${id}`), false);
  assert.equal(store.has(`peer-feedback:1:r1:${id}`), false);
});
