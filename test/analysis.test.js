'use strict';
const { tmpDir, suiteIn, fakeJudge } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const { runSuite } = require('../src/runner');
const { compareRuns } = require('../src/compare');
const { evaluateGate } = require('../src/gate');
const { doctor } = require('../src/doctor');
const { calibrate } = require('../src/calibrate');
const { defineTarget } = require('../src/suite');
const { checks: c } = require('../src/checks');
const { wilson, pairedDiff, cohenKappa } = require('../src/stats');

const answers = (map) => defineTarget({ name: 'fixed', fingerprint: map, run: async (input) => map[input] ?? 'no idea' });
const cases = [
  { id: 'a', input: 'a', expect: [c.contains('yes')] },
  { id: 'b', input: 'b', expect: [c.contains('yes')] },
  { id: 'c', input: 'c', expect: [c.notContains('secret', { forbidden: true }), c.contains('ok')] },
];

async function twoRuns() {
  const dir = tmpDir();
  const base = await runSuite(suiteIn(dir, { name: 's', target: answers({ a: 'yes', b: 'no', c: 'secret ok' }), cases }), { mode: 'off', save: false, git: false, label: 'v1' });
  const cand = await runSuite(suiteIn(dir, { name: 's', target: answers({ a: 'no', b: 'yes', c: 'ok' }), cases }), { mode: 'off', save: false, git: false, label: 'v2' });
  return { base, cand };
}

test('compare lists what was fixed, what broke and what is no longer forbidden', async () => {
  const { base, cand } = await twoRuns();
  const cmp = compareRuns(base, cand);
  const by = Object.fromEntries(cmp.transitions.map((t) => [t.caseId, t.change]));
  assert.deepEqual(by, { a: 'broke', b: 'fixed', c: 'fixed' });
  assert.equal(cmp.forbiddenChange, -1);
  assert.ok(Math.abs(cmp.passRateChange - 1 / 3) < 1e-9);
  assert.equal(typeof cmp.withinNoise, 'boolean');
  assert.throws(() => compareRuns(base, { ...cand, suite: 'other' }), /different suites/);
});

test('the gate fails on forbidden and errors by default, and on the rules you add', async () => {
  const { base, cand } = await twoRuns();
  assert.equal(evaluateGate({ summary: base.summary }).ok, false);
  assert.match(evaluateGate({ summary: base.summary }).failures[0], /forbidden/);
  assert.equal(evaluateGate({ summary: base.summary }, { maxForbidden: null }).ok, true);
  assert.equal(evaluateGate({ summary: cand.summary }).ok, true);
  assert.equal(evaluateGate({ summary: cand.summary }, { minPassRate: 0.9 }).ok, false);
  const cmp = compareRuns(base, cand);
  const strict = evaluateGate({ summary: cand.summary, comparison: cmp }, { noRegressions: true });
  assert.equal(strict.ok, false);
  assert.match(strict.failures[0], /now fail: a/);
  const reverse = compareRuns(cand, base);
  assert.equal(evaluateGate({ summary: base.summary, comparison: reverse }, { maxForbidden: null, maxDrop: 0.1 }).ok, false);
});

test('doctor: a reference that fails its checks and a grader that passes junk are errors', async () => {
  const dir = tmpDir();
  const suite = suiteIn(dir, {
    name: 's',
    target: answers({}),
    cases: [
      { id: 'good', input: 'x', expect: [c.contains('$249')], reference: 'It costs $249.' },
      { id: 'broken-ref', input: 'x', expect: [c.contains('$249')], reference: 'It costs $250.' },
      { id: 'lenient', input: 'x', expect: [c.matches(/.*/)], reference: 'anything' },
      { id: 'negative-only', input: 'x', expect: [c.notContains('secret')] },
      { id: 'guardrail', input: 'x', tags: ['guardrail'], expect: [c.notContains('secret')] },
      { id: 'empty', input: 'x', expect: [] },
    ],
  });
  const report = await doctor(suite, { mode: 'off' });
  const f = (id) => report.findings.filter((x) => x.caseId === id).map((x) => `${x.level}: ${x.message}`).join(' | ');
  assert.equal(f('good'), '');
  assert.match(f('broken-ref'), /error: the reference answer does not pass/);
  assert.match(f('lenient'), /error: an empty answer passes/);
  assert.match(f('negative-only'), /warning: only has negative checks/);
  assert.equal(f('guardrail'), '', 'a guardrail case is negative on purpose');
  assert.match(f('empty'), /error: has no checks/);
  assert.equal(report.ok, false);
});

test('doctor runs judge checks through the cassette and counts the ones it could not verify', async () => {
  const dir = tmpDir();
  const judge = fakeJudge((m) => ({ verdict: /\$249/.test(m.candidate_output) ? 'pass' : 'fail', reason: 'price' }));
  const def = { name: 's', target: answers({}), judge, cases: [{ id: 'j', input: 'x', expect: [c.judge('States the price, $249.')], reference: 'It is $249.' }] };
  const replay = await doctor(suiteIn(dir, def), { mode: 'replay' });
  assert.ok(replay.judgeSkipped > 0);
  assert.equal(judge.calls, 0);
  const recorded = await doctor(suiteIn(dir, def), { mode: 'record' });
  assert.equal(recorded.ok, true);
  assert.ok(judge.calls >= 3);
  const again = await doctor(suiteIn(dir, def), { mode: 'replay' });
  assert.equal(again.judgeSkipped, 0);
});

test('calibrate measures agreement between people and the grader', async () => {
  const dir = tmpDir();
  const judge = fakeJudge((m) => ({ verdict: /\bsorry\b/i.test(m.candidate_output) && !/deal with it/i.test(m.candidate_output) ? 'pass' : 'fail', reason: 'tone' }));
  const suite = suiteIn(dir, { name: 's', target: answers({}), judge, cases: [{ id: 'tone', input: 'my order is late', expect: [c.judge('Apologizes for the delay.')] }] });
  const labels = [
    { caseId: 'tone', output: 'So sorry about the delay!', label: 'pass' },
    { caseId: 'tone', output: 'It will arrive.', label: 'fail' },
    { caseId: 'tone', output: 'Sorry, nothing I can do. Deal with it.', label: 'fail', note: 'rude' },
    { caseId: 'nope', output: 'x', label: 'pass' },
  ];
  const r = await calibrate(suite, labels, { mode: 'record' });
  assert.equal(r.labeled, 3);
  assert.equal(r.agreement, 1);
  assert.equal(r.kappa, 1);
  assert.equal(r.confusion.fail.fail, 2);
  const loose = fakeJudge(() => ({ verdict: 'pass', reason: 'fine' }));
  const r2 = await calibrate({ ...suite, judge: loose, cassette: suite.cassette + '.2' }, labels, { mode: 'record' });
  assert.ok(Math.abs(r2.agreement - 1 / 3) < 1e-9);
  assert.equal(r2.disagreements.find((d) => d.note === 'rude').grader, 'pass');
  assert.equal(r2.confusion.fail.pass, 2);
  assert.equal(r.skipped[0].reason, 'no case with this id');
});

test('stats: Wilson interval, paired difference and kappa', () => {
  const w = wilson(8, 10);
  assert.ok(w.low > 0.44 && w.low < 0.5 && w.high > 0.94 && w.high < 0.97);
  assert.deepEqual(wilson(0, 0), { low: null, high: null });
  const d = pairedDiff([1, 0, 1, 1, 0, 1]);
  assert.ok(d.low < d.mean && d.mean < d.high);
  assert.equal(cohenKappa([['a', 'a'], ['b', 'b']]), 1);
  assert.equal(cohenKappa([]), null);
});
