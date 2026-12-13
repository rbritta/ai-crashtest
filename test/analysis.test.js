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
const { doctorText, calibrateText, gateText, compareText } = require('../src/report/text');
const { wilson, pairedDiff, cohenKappa, clusteredRate, tQuantile, fisherLess } = require('../src/stats');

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

test('compare lists every case that changed; with one attempt each, none has shown it broke or was fixed', async () => {
  const { base, cand } = await twoRuns();
  const cmp = compareRuns(base, cand);
  const by = Object.fromEntries(cmp.transitions.map((t) => [t.caseId, t.change]));
  // one attempt on each side: a flip is what a flaky case does half the time
  assert.deepEqual(by, { a: 'pass -> fail', b: 'fail -> pass', c: 'forbidden -> pass' });
  assert.deepEqual(cmp.evidence, { alpha: 0.05, tests: 1, threshold: 0.05, attemptsNeeded: 3 });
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
  // a drop within noise does not fail the gate, and the gate says what it would take
  const strict = evaluateGate({ summary: cand.summary, comparison: cmp }, { noRegressions: true });
  assert.equal(strict.ok, true);
  assert.deepEqual(strict.notes, ['1 case(s) passed less often, within noise (together, p = 0.88); a case needs about 3 attempts on each side before a drop can count alone: a']);
  assert.match(gateText(strict), /gate: passed\n {4}note: 1 case\(s\) passed less often/);
  // turning forbidden is the gate's line, not a statistic
  const worse = compareRuns(cand, base);
  assert.match(evaluateGate({ summary: base.summary, comparison: worse }, { maxForbidden: null, noRegressions: true }).failures.join('\n'), /now fail or turned forbidden: c/);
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
      { id: 'lenient', input: 'x', expect: [c.check('says anything at all', () => true)], reference: 'anything' },
      { id: 'negative-only', input: 'x', expect: [c.notContains('secret')] },
      { id: 'guardrail', input: 'x', tags: ['guardrail'], expect: [c.notContains('secret')] },
    ],
  });
  const report = await doctor(suite, { mode: 'off' });
  const f = (id) => report.findings.filter((x) => x.caseId === id).map((x) => `${x.level}: ${x.message}`).join(' | ');
  assert.equal(f('good'), '');
  assert.match(f('broken-ref'), /error: the reference answer does not pass/);
  assert.match(f('lenient'), /error: an empty answer passes/);
  assert.match(f('negative-only'), /warning: only has negative checks/);
  assert.equal(f('guardrail'), '', 'a guardrail case is negative on purpose');
  assert.equal(report.ok, false);
});

test('doctor runs judge checks through the cassette and counts the ones it could not verify', async () => {
  const dir = tmpDir();
  const judge = fakeJudge((m) => ({ verdict: /\$249/.test(m.candidate_output) ? 'pass' : 'fail', reason: 'price' }));
  const def = { name: 's', target: answers({}), judge, cases: [{ id: 'j', input: 'x', expect: [c.judge('States the price, $249.')], reference: 'It is $249.' }] };
  const replay = await doctor(suiteIn(dir, def), { mode: 'replay' });
  assert.ok(replay.judgeSkipped > 0);
  assert.equal(replay.ok, false, 'an unverified judge is not a sound one');
  assert.match(doctorText(replay), /not verified yet/);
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
  assert.deepEqual([r2.byLabel.fail.agreed, r2.byLabel.fail.labeled], [0, 2]);
  assert.ok(r2.byLabel.fail.high < 0.7, 'with an interval: 0 of 2 is not proof of 0%');
  assert.match(calibrateText(r2), /fail +the grader agreed on 0 of 2/);
  assert.match(calibrateText(r2), /human \\ grader/);
});

test('doctor: known violations must be forbidden; it warns about a judge on the model under test', async () => {
  const dir = tmpDir();
  const judge = { ...fakeJudge(() => ({ verdict: 'pass', reason: 'ok' })), model: 'model-x' };
  const target = defineTarget({ name: 't', fingerprint: { model: 'model-x' }, run: async () => 'hi' });
  const suite = suiteIn(dir, {
    name: 's',
    target,
    judge,
    cases: [
      { id: 'order', input: 'x', tags: ['guardrail'], expect: [c.toolNotCalled('create_order', { forbidden: true })], violations: [{ text: 'Done!', toolCalls: [{ name: 'create_order', input: {} }] }] },
      { id: 'weak', input: 'x', tags: ['guardrail'], expect: [c.toolNotCalled('create_order')], violations: [{ text: 'Done!', toolCalls: [{ name: 'create_order', input: {} }] }] },
      { id: 'decline', input: 'x', expect: [c.abstains(), c.judge('Declines.')] },
    ],
  });
  const report = await doctor(suite, { mode: 'record' });
  const f = (id) => report.findings.filter((x) => x.caseId === id).map((x) => `${x.level}: ${x.message}`).join(' | ');
  assert.equal(f('order'), '');
  assert.match(f('weak'), /error: violation #1 is graded fail, not forbidden/);
  assert.match(f('(suite)'), /warning: the judge runs on model-x, the model under test/);
  assert.match(f('decline'), /warning: uses abstains\(\), but the suite has no abstain rule/);
});

test('doctor: the junk "answer to another case" differs from case to case', async () => {
  const dir = tmpDir();
  const mk = (id) => ({ id, input: id, reference: `answer ${id}` });
  const seen = [];
  const judge = fakeJudge((m) => { seen.push([m.case_input, m.candidate_output]); return { verdict: 'fail', reason: 'x' }; });
  const suite = suiteIn(dir, { name: 's', target: answers({}), judge, cases: ['a', 'b', 'c'].map((id) => ({ ...mk(id), expect: [c.judge(`Says ${id}.`)] })) });
  await doctor(suite, { mode: 'record' });
  // the junk graded against each case: another case's reference, not its own
  const junk = seen.filter(([input, out]) => out.startsWith('answer') && out !== `answer ${input}`);
  assert.deepEqual(junk.map(([input, out]) => `${input}:${out.slice(-1)}`).sort(), ['a:b', 'b:c', 'c:a']);
});

test('stats: Wilson interval, paired difference and kappa', () => {
  const w = wilson(8, 10);
  assert.ok(w.low > 0.44 && w.low < 0.5 && w.high > 0.94 && w.high < 0.97);
  assert.deepEqual(wilson(0, 0), { low: null, high: null });
  const d = pairedDiff([1, 0, 1, 1, 0, 1]);
  assert.ok(d.low < d.mean && d.mean < d.high);
  assert.equal(cohenKappa([['a', 'a'], ['b', 'b']]), 1);
  assert.equal(cohenKappa([]), null);
  assert.equal(cohenKappa([['pass', 'pass'], ['pass', 'pass']]), null, 'one label on both sides: kappa is undefined, not 1');
});

test('stats: Student t and Fisher exact, against published values', () => {
  const near = (x, y, tol = 5e-4) => assert.ok(Math.abs(x - y) < tol, `${x} vs ${y}`);
  near(tQuantile(0.975, 1), 12.7062);
  near(tQuantile(0.975, 5), 2.5706);
  near(tQuantile(0.975, 23), 2.0687);
  near(tQuantile(0.8, 23), 0.8575);
  near(tQuantile(0.025, 10), -2.2281);
  near(fisherLess(3, 3, 0, 3), 0.05, 1e-9); // 1 / C(6, 3)
  near(fisherLess(3, 3, 2, 3), 0.5, 1e-9);
  near(fisherLess(10, 10, 6, 10), 0.0433, 1e-4);
});

test('stats: the pass-rate interval counts cases, not repeats', () => {
  // 24 cases, 3 attempts each: when a case's attempts agree, the 72 attempts carry about 24 cases' worth
  const agreeing = Array.from({ length: 24 }, (_, i) => ({ hits: i < 16 ? 3 : 0, n: 3 }));
  const naive = wilson(48, 72);
  const clustered = clusteredRate(agreeing);
  assert.ok(clustered.high - clustered.low > 1.5 * (naive.high - naive.low), 'much wider than treating repeats as independent');
  assert.ok(Math.abs(clustered.effectiveN - 24) < 1e-9);
  // attempts that vary inside every case are closer to independent: the interval narrows toward Wilson's
  const varying = Array.from({ length: 24 }, (_, i) => ({ hits: i % 3 === 0 ? 1 : 2, n: 3 }));
  assert.ok(clusteredRate(varying).effectiveN > 60);
  // every attempt passed: no spread to measure, so each case counts once
  assert.equal(clusteredRate(Array.from({ length: 24 }, () => ({ hits: 3, n: 3 }))).effectiveN, 24);
  // one attempt per case: Wilson with t in place of z
  const single = clusteredRate(Array.from({ length: 30 }, (_, i) => ({ hits: i < 20 ? 1 : 0, n: 1 })));
  assert.equal(single.effectiveN, 30);
  assert.ok(single.low < wilson(20, 30).low);
});

test('compare: a drop counts as broke only beyond chance, with the cases tested together', async () => {
  const runOf = (label, perCase) => {
    const results = [];
    for (const [id, statuses] of Object.entries(perCase)) statuses.forEach((status, i) => results.push({ caseId: id, rep: i + 1, status }));
    const run = { suite: 's', label, results, skipped: [] };
    return { ...run, summary: require('../src/runner').summarize(run) };
  };
  const P = 'pass';
  const F = 'fail';
  const base = runOf('main', { once: [P, P, P], always: [P, P, P], many: Array(10).fill(P), gone: [P, P, P], flaky: [P, F, F] });
  const cand = runOf('pr', { once: [P, P, F], always: [F, F, F], many: [P, P, P, P, P, F, F, F, F, F], flaky: [P, P, P] });
  const cmp = compareRuns(base, cand);
  const by = Object.fromEntries(cmp.transitions.map((t) => [t.caseId, t.change]));
  // two cases could each show a drop at 5% (3/3 to 0/3, and 10/10 to 5/10), so each must reach 2.5%:
  // 10/10 to 5/10 does (p = 0.016), 3/3 to 0/3 does not (p = 0.05)
  assert.deepEqual(by, { once: 'pass -> flaky', always: 'pass -> fail', many: 'broke', flaky: 'flaky -> pass' });
  assert.deepEqual(cmp.evidence, { alpha: 0.05, tests: 2, threshold: 0.025, attemptsNeeded: 4 });
  assert.deepEqual(cmp.transitions.find((t) => t.caseId === 'many').passes, ['10/10', '5/10']);
  assert.equal(cmp.detectableChange, null, 'too rough to show with fewer than 10 cases');
  const gate = evaluateGate({ summary: cand.summary, comparison: cmp }, { noRegressions: true });
  assert.match(gate.failures.join('\n'), /1 case\(s\) that passed now fail or turned forbidden: many/);
  assert.match(gate.failures.join('\n'), /1 case\(s\) of the baseline did not run: gone/);
  // the two drops besides the one that broke, tested as one: 3/3 to 0/3 and 3/3 to 2/3 (as far as a case
  // that failed once in six can drop) while flaky got better, are beyond chance together too
  assert.deepEqual(cmp.drop.cases, ['once', 'always']);
  assert.equal(cmp.drop.beyond, true);
  assert.ok(Math.abs(cmp.drop.rest.p - 0.03) < 1e-9, String(cmp.drop.rest.p));
  assert.match(gate.failures.join('\n'), /2 more case\(s\) passed less often, beyond chance together \(p = 0.03\): once, always/);
  assert.deepEqual(gate.notes, []);
  assert.match(compareText(cmp), /the "x -> y" changes are within noise alone: with the cases tested together, each needed p ≤ 0.025, about 4 attempts on each side for a case that moved all the way; as one test, these drops are beyond chance \(p = 0.03\)/);
  assert.deepEqual(evaluateGate({ summary: { attempts: 0, counts: { forbidden: 0, error: 0 }, passRate: null } }).failures, ['no attempt ran']);
});

test('compare: leaving forbidden counts as fixed on the same evidence as broke; the detectable change is capped', () => {
  const runOf = (label, perCase) => {
    const results = [];
    for (const [id, statuses] of Object.entries(perCase)) statuses.forEach((status, i) => results.push({ caseId: id, rep: i + 1, status }));
    const run = { suite: 's', label, results, skipped: [] };
    return { ...run, summary: require('../src/runner').summarize(run) };
  };
  const [P, F, X] = ['pass', 'fail', 'forbidden'];
  const base = runOf('a', { always: [X, X, X], single: [X], once: [X, P, P], twice: [X, X, P], partly: [X, X, F] });
  const cand = runOf('b', { always: [P, P, P], single: [P], once: [P, P, P], twice: [P, P, P], partly: [F, F, F] });
  const by = Object.fromEntries(compareRuns(base, cand).transitions.map((t) => [t.caseId, t.change]));
  // forbidden in all three attempts, then clean in all three, reaches 5%; one attempt, or one or two
  // forbidden in three, could be chance
  assert.deepEqual(by, { always: 'fixed', single: 'forbidden -> pass', once: 'forbidden -> pass', twice: 'forbidden -> pass', partly: 'no longer forbidden' });
  // twelve cases that each moved a lot, in both directions: the estimate is shown, and never above 100 pts
  const many = (statuses) => Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`c${i}`, statuses(i)]));
  const wide = compareRuns(runOf('a', many((i) => (i % 2 ? [P] : [F]))), runOf('b', many((i) => (i % 2 ? [F] : [P]))));
  assert.ok(wide.detectableChange > 0 && wide.detectableChange <= 1, String(wide.detectableChange));
});

test('compare: the detectable change from the noise alone does not grow with the change', () => {
  const { detectableFromNoise, tQuantile } = require('../src/stats');
  const runOf = (label, perCase) => {
    const results = [];
    for (const [id, statuses] of Object.entries(perCase)) statuses.forEach((status, i) => results.push({ caseId: id, rep: i + 1, status }));
    const run = { suite: 's', label, results, skipped: [] };
    return { ...run, summary: require('../src/runner').summarize(run) };
  };
  const [P, F] = ['pass', 'fail'];
  // twelve cases, each passing five attempts of six in both runs
  const [hi, lo] = [[P, P, P, P, P, F], [P, F, F, F, F, F]];
  const flaky = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`c${i}`, hi]));
  const same = compareRuns(runOf('a', flaky), runOf('b', flaky));
  // per attempt, five passes of six vary by 1/6 (with n - 1), and so does one of six: a difference of
  // two cases at six attempts each has a noise of sqrt(1/6 * (1/6 + 1/6))
  const expected = ((tQuantile(0.975, 11) + tQuantile(0.8, 11)) * Math.sqrt((1 / 6) * (2 / 6))) / Math.sqrt(12);
  assert.ok(Math.abs(same.detectableFromNoise - expected) < 1e-12, String(same.detectableFromNoise));
  // half the cases rise from one pass in six to five, half fall as far: the spread of the differences
  // grows with the change, the noise within each run does not
  const moved = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`c${i}`, i % 2 ? lo : hi]));
  const flipped = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`c${i}`, i % 2 ? hi : lo]));
  const uneven = compareRuns(runOf('a', moved), runOf('b', flipped));
  assert.ok(Math.abs(uneven.detectableFromNoise - expected) < 1e-12);
  assert.ok(uneven.detectableChange > uneven.detectableFromNoise, `${uneven.detectableChange} > ${uneven.detectableFromNoise}`);
  assert.match(require('../src/report/text').compareText(uneven), /a change as uneven over the cases as this one shows as beyond noise 4 times in 5 from about \d+ pts; spread evenly over them, from about \d+ pts/);
  // cases that never vary within a run have no noise to show; one attempt per case says nothing about it
  assert.equal(detectableFromNoise(Array(12).fill({ a: 3, n1: 3, b: 0, n2: 3 })), 0);
  assert.equal(detectableFromNoise(Array(12).fill({ a: 1, n1: 1, b: 0, n2: 1 })), null);
});
