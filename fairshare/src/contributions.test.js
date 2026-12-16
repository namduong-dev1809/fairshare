import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeContributions } from './contributions.js';

const alice = { accountId: 'a', displayName: 'Alice' };
const bob = { accountId: 'b', displayName: 'Bob' };
const chi = { accountId: 'c', displayName: 'Chi' };

test('sums story points per member and flags the low contributor', () => {
  const result = summarizeContributions([
    { key: 'P-1', assignee: alice, points: 5 },
    { key: 'P-2', assignee: alice, points: 3 },
    { key: 'P-3', assignee: bob, points: 5 },
    { key: 'P-4', assignee: chi, points: null }, // no estimate -> counts as 1
    { key: 'P-5', assignee: null, points: 8 },
  ]);

  assert.equal(result.totalPoints, 14);
  assert.deepEqual(result.unassignedIssues, ['P-5']);
  assert.deepEqual(result.members.map((m) => [m.name, m.points, m.atRisk]), [
    ['Alice', 8, false],
    ['Bob', 5, false],
    ['Chi', 1, true],
  ]);
});

test('roster members with no completed work still appear and are flagged', () => {
  const result = summarizeContributions([{ key: 'P-1', assignee: alice, points: 5 }], [alice, bob]);
  assert.deepEqual(result.members.map((m) => [m.name, m.points, m.atRisk]), [
    ['Alice', 5, false],
    ['Bob', 0, true],
  ]);
});

test('work assigned to someone outside the roster (app, bot, deactivated) is listed separately', () => {
  const bot = { accountId: 'bot', displayName: 'Automation' };
  const result = summarizeContributions(
    [
      { key: 'P-1', assignee: bot, points: 9 },
      { key: 'P-2', assignee: alice, points: 1 },
      { key: 'P-3', assignee: bob, points: 1 },
    ],
    [alice, bob],
  );
  assert.deepEqual(result.nonMemberIssues, ['P-1']);
  assert.equal(result.totalPoints, 2);
  assert.ok(result.members.every((m) => !m.atRisk));
});

test('an empty roster still excludes non-members', () => {
  const result = summarizeContributions([{ key: 'P-1', assignee: alice, points: 9 }], []);
  assert.deepEqual(result.nonMemberIssues, ['P-1']);
  assert.deepEqual(result.members, []);
});

test('an explicit zero estimate stays zero, and zero total flags nobody', () => {
  const result = summarizeContributions([{ key: 'P-1', assignee: alice, points: 0 }], [alice, bob]);
  assert.equal(result.totalPoints, 0);
  assert.ok(result.members.every((m) => m.share === 0 && m.atRisk === false));
});

test('confluence pages add half a point each, once per page per member', () => {
  const result = summarizeContributions(
    [{ key: 'P-1', assignee: alice, points: 3 }],
    [alice, bob],
    [
      { authorId: 'b', pageId: '10', title: 'Requirements' },
      { authorId: 'b', pageId: '10', title: 'Requirements' }, // second edit of same page
      { authorId: 'b', pageId: '11', title: 'Meeting notes' },
      { authorId: 'x', pageId: '12', title: 'Template' }, // not on the roster
    ],
  );
  const bobRow = result.members.find((m) => m.name === 'Bob');
  assert.deepEqual([bobRow.storyPoints, bobRow.docPoints, bobRow.points], [0, 1, 1]);
  assert.deepEqual(bobRow.pages, ['Requirements', 'Meeting notes']);
  assert.deepEqual(result.nonMemberPages, ['Template']);
  assert.equal(result.totalPoints, 4);
  assert.equal(bobRow.atRisk, false); // 25% is exactly half of an equal 2-way split, not below it
});

test('per-project weights change page value and the at-risk threshold', () => {
  const issues = [
    { key: 'P-1', assignee: alice, points: 6 },
    { key: 'P-2', assignee: bob, points: 2 },
  ];
  // Default: Bob has 25% of an equal 50% split, exactly half, so not at risk; a stricter 0.75 ratio flags him.
  assert.equal(summarizeContributions(issues, [alice, bob]).members[1].atRisk, false);
  assert.equal(summarizeContributions(issues, [alice, bob], [], { atRiskRatio: 0.75 }).members[1].atRisk, true);
  const pages = [{ authorId: 'b', pageId: '1', title: 'Spec' }];
  assert.equal(summarizeContributions(issues, [alice, bob], pages, { pageWeight: 1 }).members.find((m) => m.name === 'Bob').points, 3);
  assert.equal(summarizeContributions(issues, [alice, bob], pages, { pageWeight: 0 }).members.find((m) => m.name === 'Bob').docPoints, 0);
});

test('a solo member or an empty project is never at risk', () => {
  assert.equal(summarizeContributions([{ key: 'P-1', assignee: alice, points: 2 }]).members[0].atRisk, false);
  assert.deepEqual(summarizeContributions([]).members, []);
});
