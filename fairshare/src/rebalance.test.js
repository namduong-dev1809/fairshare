import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proposeRebalance } from './rebalance.js';

const members = [
  { accountId: 'a', name: 'An', points: 10 },
  { accountId: 'b', name: 'Binh', points: 4 },
  { accountId: 'c', name: 'Chi', points: 0 },
];

test('unassigned work goes to the lightest member, largest issue first', () => {
  const { suggestions, after } = proposeRebalance(members, [
    { key: 'FS-10', summary: 'Small', points: 1, assigneeId: null },
    { key: 'FS-11', summary: 'Big', points: 5, assigneeId: null },
  ]);
  // Chi (0) takes the 5-point issue first; then Binh (4) is lightest and takes the 1-point one.
  assert.deepEqual(suggestions.map((s) => [s.issueKey, s.toName]), [
    ['FS-11', 'Chi'],
    ['FS-10', 'Binh'],
  ]);
  assert.equal(after.find((m) => m.name === 'Chi').load, 5);
});

test('an overloaded member hands their biggest gap-narrowing issue to the lightest member', () => {
  const { suggestions, before, after } = proposeRebalance(members, [
    { key: 'FS-20', summary: 'Docs', points: 3, assigneeId: 'a' },
    { key: 'FS-21', summary: 'API', points: 20, assigneeId: 'a' },
  ]);
  assert.equal(before.find((m) => m.name === 'An').load, 33);
  // 20 < gap of 33, so it moves (An 13, Chi 20); afterwards Chi's only issue (20) exceeds the new gap, so it stops.
  assert.deepEqual(suggestions.map((s) => [s.issueKey, s.fromName, s.toName]), [['FS-21', 'An', 'Chi']]);
  assert.equal(after.find((m) => m.name === 'An').load, 13);
});

test('an issue as large as the gap is never moved, since that would only swap who is overloaded', () => {
  const pair = [
    { accountId: 'a', name: 'An', points: 0 },
    { accountId: 'b', name: 'Binh', points: 0 },
  ];
  assert.deepEqual(proposeRebalance(pair, [{ key: 'FS-1', summary: 'x', points: 8, assigneeId: 'a' }]).suggestions, []);
});

test('balanced teams, solo teams and issues held by outsiders are left alone', () => {
  const even = [
    { accountId: 'a', name: 'An', points: 5 },
    { accountId: 'b', name: 'Binh', points: 5 },
  ];
  assert.deepEqual(proposeRebalance(even, [{ key: 'FS-1', summary: 'x', points: 2, assigneeId: 'a' }]).suggestions, []);
  assert.deepEqual(proposeRebalance([members[0]], [{ key: 'FS-1', summary: 'x', points: 2, assigneeId: null }]).suggestions, []);
  assert.deepEqual(proposeRebalance(members, [{ key: 'FS-2', summary: 'bot', points: 8, assigneeId: 'bot' }]).suggestions, []);
});

test('an issue moved twice is reported once, from its original owner to its final owner', () => {
  const team = [
    { accountId: 'a', name: 'An', points: 0 },
    { accountId: 'b', name: 'Binh', points: 1 },
    { accountId: 'c', name: 'Chi', points: 9 },
  ];
  const { suggestions } = proposeRebalance(team, [
    { key: 'FS-1', summary: 'x', points: 4, assigneeId: 'c' },
    { key: 'FS-2', summary: 'y', points: 7, assigneeId: 'b' },
    { key: 'FS-3', summary: 'z', points: 4, assigneeId: 'b' },
  ]);
  const keys = suggestions.map((s) => s.issueKey);
  assert.equal(new Set(keys).size, keys.length);
  for (const s of suggestions) assert.notEqual(s.from, s.to);
});

test('a heaviest member with nothing movable does not block other overloaded members', () => {
  const team = [
    { accountId: 'a', name: 'An', points: 30 },
    { accountId: 'b', name: 'Binh', points: 0 },
    { accountId: 'c', name: 'Chi', points: 0 },
  ];
  const open = Array.from({ length: 5 }, (_, i) => ({ key: `FS-${i}`, summary: 's', points: 5, assigneeId: 'b' }));
  const { suggestions } = proposeRebalance(team, open);
  assert.ok(suggestions.length > 0);
  assert.ok(suggestions.every((s) => s.fromName === 'Binh' && s.toName === 'Chi'));
});
