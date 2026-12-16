import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupSteps } from './setup.js';

const fresh = { days: 14, members: [{}], storyPointField: false, totalPoints: 0, spaceKey: null, peerReview: null };

test('a fresh install shows every step as to do', () => {
  const { steps, complete } = setupSteps(fresh);
  assert.equal(complete, false);
  assert.ok(steps.every((s) => !s.done));
  assert.match(steps.find((s) => s.key === 'done').label, /last 14 days/);
});

test('setup is complete without the optional Confluence and peer review steps', () => {
  const ready = { ...fresh, members: [{}, {}], storyPointField: true, totalPoints: 3 };
  const { steps, complete } = setupSteps(ready);
  assert.equal(complete, true);
  assert.equal(steps.find((s) => s.key === 'space').done, false);
  assert.equal(steps.find((s) => s.key === 'peer').done, false);
});

test('completed work worth zero points does not count as earned points', () => {
  const zero = { ...fresh, members: [{}, {}], storyPointField: true, totalPoints: 0 };
  assert.equal(setupSteps(zero).complete, false);
  assert.match(setupSteps(zero).steps.find((s) => s.key === 'done').label, /contribution points/);
});
