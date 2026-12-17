/**
 * The run report: findings with their screenshots, the journey drawn as a map
 * of pages, everything from the run escaped, and a cap on inlined pictures.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Run } from '../src/files.ts';
import { buildReport, journeyMap, journeySvg, type ActivityLine } from '../src/report.ts';

const run: Run = {
  format: 'stuntdouble.run/1',
  id: '20260101-000000-checkout',
  runner: { kind: 'local', judged: false },
  status: 'completed',
  url: 'http://localhost:3000',
  started_at: '2026-01-01T00:00:00Z',
  finished_at: '2026-01-01T00:02:00Z',
  checklist: 'checkout',
  actor: 'visitor',
  checklist_snapshot: {
    checks: [
      { key: 'price', description: 'The price is shown <b>' },
      { key: 'pay', description: 'Pay works' },
    ],
  },
  results: [
    { check: 'price', status: 'passed', evidence: 'Shows "$5"', screenshot: 'shots/price.png' },
    { check: 'pay', status: 'failed', evidence: 'No pay button', screenshot: 'shots/pay.png' },
  ],
  score: { score: 50, outcome: 'failed' },
  summary: 'Pay is missing <script>alert(1)</script>',
  cloud: null,
} as Run;

const activity: ActivityLine[] = [
  { tool: 'start_run', text: 'Started' },
  { tool: 'navigate', input: { url: '/' }, page: { url: 'http://localhost:3000/', title: 'Home' } },
  {
    tool: 'click',
    page: { url: 'http://localhost:3000/cart', title: 'Cart' },
    shot: 'steps/0001.jpg',
  },
  { tool: 'click', page: { url: 'http://localhost:3000/cart', title: 'Cart' } },
  { tool: 'click', page: { url: 'http://localhost:3000/', title: 'Home' } },
  { tool: 'evaluate_check', input: { check: 'pay' } },
  { tool: 'finish_run', text: 'Finished: failed' },
];

test('journeyMap: pages in first-reached order, edges counted, steps per page', () => {
  const map = journeyMap(activity);
  assert.deepEqual(
    map.pages.map((p) => [p.url, p.visits, p.steps]),
    [
      ['http://localhost:3000/', 2, 1],
      ['http://localhost:3000/cart', 1, 2],
    ]
  );
  assert.deepEqual(map.edges, [
    { from: 0, to: 1, count: 1 },
    { from: 1, to: 0, count: 1 },
  ]);
  assert.equal(map.steps, 3);
  assert.equal(journeySvg({ pages: [], edges: [], steps: 0 }), '');
  assert.match(journeySvg(map), /<svg[^>]*aria-label/);
});

test('buildReport: findings first by severity, pictures inlined, run text escaped', async () => {
  const html = await buildReport({
    run,
    activity,
    actorName: 'First-time visitor',
    readImage: async (rel) => Buffer.from(`img:${rel}`),
  });
  assert.ok(html.indexOf('Failed (1)') < html.indexOf('Passed (1)'));
  assert.match(
    html,
    new RegExp(`data:image/png;base64,${Buffer.from('img:shots/pay.png').toString('base64')}`)
  );
  assert.match(html, /data:image\/jpeg;base64/);
  assert.match(html, /First-time visitor/);
  assert.doesNotMatch(html, /<script>alert|<b>/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script|src="http|href="http/);
});

test('buildReport: carries the Stunt Double lockup and favicon, loading nothing', async () => {
  const html = await buildReport({ run, activity, readImage: async () => null });
  assert.match(html, /<header><svg class="lockup"[^>]*aria-label="Stunt Double"/);
  assert.match(html, /<link rel="icon" href="data:image\/svg\+xml,/);
  assert.doesNotMatch(html, /url\((?!#)|@import|@font-face/);
});

test('buildReport: a picture past the size cap is left out, not truncated', async () => {
  const big = Buffer.alloc(12_000_001);
  const html = await buildReport({ run, activity, readImage: async () => big });
  assert.match(html, /Screenshot left out/);
  assert.doesNotMatch(html, /src="data:image/);
});
