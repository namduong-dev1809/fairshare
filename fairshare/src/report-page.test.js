import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderReportPage, escapeXml } from './report-page.js';
import { summarizeContributions } from './contributions.js';

const alice = { accountId: 'a', displayName: 'Alice <script>' };
const bob = { accountId: 'b', displayName: 'Bob & Co' };

test('escapes user-controlled text', () => {
  assert.equal(escapeXml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
});

test('renders members, at-risk names and warnings without leaking page titles', () => {
  const summary = summarizeContributions(
    [{ key: 'P-1', assignee: alice, points: 5 }],
    [alice, bob],
    [{ authorId: 'a', pageId: '1', title: 'Secret salary page' }],
  );
  const html = renderReportPage(
    { days: 7, warnings: ['Check <this>'], ...summary },
    new Date('2026-11-02T00:00:00Z'),
  );

  assert.match(html, /2026-11-02/);
  assert.match(html, /At risk: Bob &amp; Co/);
  assert.match(html, /Alice &lt;script&gt;/);
  assert.match(html, /Check &lt;this&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /Secret salary page/);
});

test('peer review section shows averages and flags, and missing scores as not enough reviews', () => {
  const html = renderReportPage(
    {
      days: 7,
      warnings: [],
      members: [],
      unassignedIssues: [],
      peerReview: {
        round: { name: 'Sprint <1>' },
        members: [
          { accountId: 'b', name: 'Bob', overall: 4.5, flag: 'rated-high-low-activity' },
          { accountId: 'c', name: 'Chi', overall: null, flag: null },
        ],
      },
    },
    new Date('2026-11-02T00:00:00Z'),
  );
  assert.match(html, /Peer review: Sprint &lt;1&gt;/);
  assert.match(html, /Rated highly, low activity/);
  assert.match(html, /Not enough reviews/);
});

test('at-risk members are @-mentioned only when the project opted in', () => {
  const summary = summarizeContributions([{ key: 'P-1', assignee: alice, points: 5 }], [alice, bob]);
  const report = { days: 7, warnings: [], ...summary };
  const date = new Date('2026-11-02T00:00:00Z');
  assert.doesNotMatch(renderReportPage(report, date), /ri:user/);
  assert.match(renderReportPage(report, date, { mentionAtRisk: true }), /At risk: <ac:link><ri:user ri:account-id="b" \/><\/ac:link>/);
});
