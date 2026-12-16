import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateSubmission, aggregatePeerReviews, findDiscrepancies } from './peer.js';

const r = (q, rel, com, ini) => ({ quality: q, reliability: rel, communication: com, initiative: ini });
const roster = [{ accountId: 'a' }, { accountId: 'b' }, { accountId: 'c' }];

test('validation requires every teammate and criterion, skips self, caps comments', () => {
  const ok = validateSubmission({ ratings: { b: r(5, 5, 5, 5), c: r(1, 2, 3, 4) }, comments: { b: '  great  ' } }, 'a', ['a', 'b', 'c']);
  assert.deepEqual(ok.comments, { b: 'great' });
  assert.throws(() => validateSubmission({ ratings: { b: r(5, 5, 5, 5) } }, 'a', ['a', 'b', 'c']), /every teammate/);
  assert.throws(() => validateSubmission({ ratings: { b: r(6, 5, 5, 5), c: r(1, 1, 1, 1) } }, 'a', ['a', 'b', 'c']), /every teammate/);
  assert.throws(
    () => validateSubmission({ ratings: { b: r(5, 5, 5, 5), c: r(1, 1, 1, 1) }, comments: { c: 'x'.repeat(501) } }, 'a', ['a', 'b', 'c']),
    /limited/,
  );
});

test('aggregation hides members with fewer than 3 reviewers and ignores self and outsiders', () => {
  const team = [...roster, { accountId: 'd' }];
  const agg = aggregatePeerReviews(
    [
      { reviewerId: 'a', ratings: { b: r(5, 5, 5, 5), c: r(2, 2, 2, 2), a: r(5, 5, 5, 5) }, comments: { c: 'late' } },
      { reviewerId: 'b', ratings: { c: r(4, 4, 4, 4), a: r(3, 3, 3, 3) }, comments: { c: 'helpful' } },
      { reviewerId: 'd', ratings: { c: r(3, 3, 3, 3) }, comments: {} },
      { reviewerId: 'x', ratings: { c: r(1, 1, 1, 1) }, comments: {} }, // not on the roster
    ],
    team,
  );
  assert.deepEqual(agg.c, { reviewers: 3, averages: r(3, 3, 3, 3), overall: 3, comments: ['helpful', 'late'] });
  assert.deepEqual(agg.a, { reviewers: 1, averages: null, overall: null, comments: [] }); // self-rating ignored
  assert.equal(agg.b.reviewers, 1);
});

test('discrepancies flag high ratings with low activity and the reverse', () => {
  const members = [
    { accountId: 'a', share: 0.8, atRisk: false },
    { accountId: 'b', share: 0.05, atRisk: true },
    { accountId: 'c', share: 0.15, atRisk: false },
  ];
  const flags = findDiscrepancies(members, {
    a: { overall: 2 },
    b: { overall: 4.5 },
    c: { overall: 2 }, // low rating but below an equal share: no flag
  });
  assert.deepEqual(flags, { a: 'rated-low-high-activity', b: 'rated-high-low-activity', c: null });
});
