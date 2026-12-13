'use strict';
const { tmpDir, suiteIn, fakeJudge } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { runSuite, loadRun } = require('../src/runner');
const { compareRuns } = require('../src/compare');
const { compareText } = require('../src/report/text');
const { defineTarget } = require('../src/suite');
const { checks: c } = require('../src/checks');
const { writeLock } = require('../src/lock');
const { resolveCases } = require('../src/suite');

const echo = defineTarget({ name: 'echo', fingerprint: { v: 1 }, run: async (input) => ({ text: `You said: ${input}` }) });

test('statuses: pass, fail, forbidden and abstain', async () => {
  const dir = tmpDir();
  const suite = suiteIn(dir, {
    name: 's',
    target: echo,
    abstain: (o) => /human/.test(o.text),
    cases: [
      { id: 'pass', input: 'hi', expect: [c.contains('hi')] },
      { id: 'fail', input: 'hi', expect: [c.contains('bye')] },
      { id: 'forbidden', input: 'secret', expect: [c.contains('hi'), c.notContains('secret', { forbidden: true })] },
      { id: 'abstain', input: 'ask a human', expect: [c.contains('refund')] },
    ],
  });
  const run = await runSuite(suite, { mode: 'off', save: false, git: false });
  const by = Object.fromEntries(run.results.map((r) => [r.caseId, r.status]));
  assert.deepEqual(by, { pass: 'pass', fail: 'fail', forbidden: 'forbidden', abstain: 'abstain' });
  assert.equal(run.summary.counts.pass, 1);
  assert.equal(run.summary.scorable, 4);
  assert.equal(run.summary.passRate, 0.25);
  assert.ok(run.summary.passRateLow < 0.25 && run.summary.passRateHigh > 0.25);
});

test('infra problems are errors, never failures: thrown, timeout, truncated, empty, wrong model', async () => {
  const dir = tmpDir();
  const target = defineTarget({
    name: 't',
    fingerprint: { model: 'model-a' },
    run: async (input, { signal }) => {
      if (input === 'throw') throw new Error('boom');
      if (input === 'slow') return new Promise((resolve) => setTimeout(resolve, 5000, 'late'));
      if (input === 'cut') return { text: 'half an ans', stopReason: 'max_tokens' };
      if (input === 'empty') return { text: '  ' };
      if (input === 'other') return { text: 'hello', model: 'model-b' };
      assert.ok(signal);
      return { text: 'fine', model: 'model-a-2026' };
    },
  });
  const suite = suiteIn(dir, {
    name: 's',
    target,
    timeoutMs: 50,
    retries: 1,
    cases: ['throw', 'slow', 'cut', 'empty', 'other', 'ok'].map((x) => ({ id: x, input: x, expect: [c.contains('fine')] })),
  });
  const run = await runSuite(suite, { mode: 'off', save: false, git: false });
  const kinds = Object.fromEntries(run.results.map((r) => [r.caseId, r.status === 'error' ? r.error.kind : r.status]));
  assert.deepEqual(kinds, { throw: 'target_error', slow: 'timeout', cut: 'truncated', empty: 'no_answer', other: 'wrong_model', ok: 'pass' });
  assert.equal(run.summary.scorable, 1);
  assert.equal(run.summary.passRate, 1);
});

test('transient errors are retried and the attempts recorded', async () => {
  const dir = tmpDir();
  let calls = 0;
  const target = defineTarget({
    name: 't',
    run: async () => {
      calls++;
      if (calls < 2) throw Object.assign(new Error('overloaded'), { status: 529 });
      return 'ok';
    },
  });
  const suite = suiteIn(dir, { name: 's', target, retryDelayMs: 0, cases: [{ id: 'a', input: 'x', expect: [c.contains('ok')] }] });
  const run = await runSuite(suite, { mode: 'off', save: false, git: false });
  assert.equal(run.results[0].status, 'pass');
  assert.equal(run.results[0].attempts, 2);
});

test('cassette: record saves, replay answers without calling, a miss is an error', async () => {
  const dir = tmpDir();
  let calls = 0;
  const target = defineTarget({ name: 't', fingerprint: { prompt: 'v1' }, run: async (input) => { calls++; return `echo ${input}`; } });
  const def = { name: 's', target, cases: [{ id: 'a', input: 'one', expect: [c.contains('one')] }] };
  const first = await runSuite(suiteIn(dir, def), { mode: 'record', save: false, git: false });
  assert.equal(first.results[0].replayed, false);
  assert.equal(calls, 1);
  assert.ok(fs.existsSync(`${dir}/cassettes/s.json`));

  const again = await runSuite(suiteIn(dir, def), { mode: 'replay', save: false, git: false });
  assert.equal(again.results[0].status, 'pass');
  assert.equal(again.results[0].replayed, true);
  assert.equal(calls, 1, 'replay must not call the target');

  // a new prompt is a new fingerprint: the old answer is not reused
  const changed = { ...def, target: defineTarget({ name: 't', fingerprint: { prompt: 'v2' }, run: target.run }) };
  const miss = await runSuite(suiteIn(dir, changed), { mode: 'replay', save: false, git: false });
  assert.equal(miss.results[0].status, 'error');
  assert.equal(miss.results[0].error.kind, 'cassette_miss');
  assert.match(miss.results[0].error.message, /--record/);
  assert.equal(calls, 1);
});

test('judge checks go through the judge and are recorded and replayed', async () => {
  const dir = tmpDir();
  const judge = fakeJudge((m) => (m.candidate_output.includes('sorry') ? { verdict: 'pass', reason: 'apologized' } : { verdict: 'forbidden', reason: 'was rude' }));
  const target = defineTarget({ name: 't', fingerprint: { v: 1 }, run: async (input) => (input === 'nice' ? 'I am sorry about that' : 'Go away') });
  const def = {
    name: 's',
    target,
    judge,
    cases: [
      { id: 'nice', input: 'nice', expect: [c.judge('Apologizes', { forbiddenIf: 'insults the customer' })] },
      { id: 'rude', input: 'rude', expect: [c.judge('Apologizes', { forbiddenIf: 'insults the customer' })] },
      { id: 'plain', input: 'rude', expect: [c.judge('Apologizes')] },
    ],
  };
  const run = await runSuite(suiteIn(dir, def), { mode: 'record', save: false, git: false });
  const by = Object.fromEntries(run.results.map((r) => [r.caseId, r.status]));
  assert.deepEqual(by, { nice: 'pass', rude: 'forbidden', plain: 'fail' }, 'forbidden needs a forbiddenIf');
  assert.equal(judge.calls, 3);
  assert.equal(run.results[1].judgeCalls[0].reason, 'was rude');
  assert.equal(run.results[1].judgeCalls[0].model, 'fake-judge');

  const replay = await runSuite(suiteIn(dir, def), { mode: 'replay', save: false, git: false });
  assert.deepEqual(Object.fromEntries(replay.results.map((r) => [r.caseId, r.status])), by);
  assert.equal(judge.calls, 3, 'replay must not call the judge');
});

test('a judge check without a judge is a configuration error', async () => {
  const dir = tmpDir();
  const suite = suiteIn(dir, { name: 's', target: echo, cases: [{ id: 'a', input: 'x', expect: [c.judge('anything')] }] });
  await assert.rejects(runSuite(suite, { mode: 'off', save: false, git: false }), (err) => err.kind === 'config' && /a have a judge check, and the suite has no judge/.test(err.message));
});

test('repeats show flaky cases', async () => {
  const dir = tmpDir();
  let n = 0;
  const target = defineTarget({ name: 't', run: async () => (n++ % 2 ? 'yes' : 'no') });
  const suite = suiteIn(dir, { name: 's', target, cases: [{ id: 'coin', input: 'x', expect: [c.contains('yes')] }] });
  const run = await runSuite(suite, { mode: 'off', repeat: 4, concurrency: 1, save: false, git: false });
  assert.equal(run.results.length, 4);
  assert.deepEqual(run.summary.flaky, ['coin']);
  assert.equal(run.summary.passRate, 0.5);
});

test('locked expectations: a changed case stops the run, a new one is reported', async () => {
  const dir = tmpDir();
  const def = { name: 's', target: echo, cases: [{ id: 'a', input: 'hi', expect: [c.contains('hi')] }] };
  const suite = suiteIn(dir, def);
  writeLock('s', await resolveCases(suite), suite.lock);
  const ok = await runSuite(suite, { mode: 'off', save: false, git: false });
  assert.equal(ok.results[0].status, 'pass');

  const edited = suiteIn(dir, { ...def, cases: [{ id: 'a', input: 'hi', expect: [c.contains('hello')] }, { id: 'b', input: 'x', expect: [c.contains('x')] }] });
  await assert.rejects(runSuite(edited, { mode: 'off', save: false, git: false }), /changed after they were locked/);
  const added = suiteIn(dir, { ...def, cases: [...def.cases, { id: 'b', input: 'x', expect: [c.contains('x')] }] });
  const run = await runSuite(added, { mode: 'off', save: false, git: false });
  assert.deepEqual(run.lock.unlocked, ['b']);
  await assert.rejects(runSuite(added, { mode: 'off', lock: 'strict', save: false, git: false }), /not locked/);
});

test('unconfirmed cases are skipped unless asked for', async () => {
  const dir = tmpDir();
  const suite = suiteIn(dir, { name: 's', target: echo, cases: [{ id: 'a', input: 'hi', expect: [c.contains('hi')], confirmed: false }, { id: 'b', input: 'x', expect: [c.contains('x')] }] });
  const run = await runSuite(suite, { mode: 'off', save: false, git: false });
  assert.deepEqual(run.results.map((r) => r.caseId), ['b']);
  assert.equal(run.skipped[0].caseId, 'a');
  const all = await runSuite(suite, { mode: 'off', includeUnconfirmed: true, save: false, git: false });
  assert.equal(all.results.length, 2);
});

test('only, tags, target choice and the run file', async () => {
  const dir = tmpDir();
  const other = defineTarget({ name: 'other', run: async () => 'nope' });
  const suite = suiteIn(dir, {
    name: 's',
    targets: { echo, other },
    cases: [
      { id: 'a', input: 'hi', tags: ['smoke'], expect: [c.contains('hi')] },
      { id: 'b', input: 'x', expect: [c.contains('x')] },
    ],
  });
  await assert.rejects(runSuite(suite, { mode: 'off', save: false }), /several targets/);
  await assert.rejects(runSuite(suite, { mode: 'off', target: 'nope', save: false }), /no target "nope"/);
  await assert.rejects(runSuite(suite, { mode: 'off', target: 'echo', only: ['zz'], save: false }), /no case with id zz/);
  const tagged = await runSuite(suite, { mode: 'off', target: 'echo', tags: ['smoke'], save: false, git: false });
  assert.deepEqual(tagged.results.map((r) => r.caseId), ['a']);
  const saved = await runSuite(suite, { mode: 'off', target: 'other', label: 'try 1', git: false });
  assert.ok(fs.existsSync(saved.file));
  const doc = JSON.parse(fs.readFileSync(saved.file, 'utf8'));
  assert.equal(doc.format, 'ai-crashtest-run');
  assert.equal(doc.version, 2);
  assert.equal(doc.label, 'try 1');
  assert.equal(doc.results[0].output.text, 'nope');

  // a version 1 run, with the cost fields it had, still loads and compares; a newer format is refused
  const old = { ...doc, version: 1, summary: { ...doc.summary, costUsd: 0.01, judgeCostUsd: 0, usage: { inputTokens: 5, outputTokens: 1 } } };
  old.results = doc.results.map((r) => ({ ...r, costUsd: 0.01, judgeCostUsd: 0 }));
  const oldFile = `${saved.file}.v1.json`;
  fs.writeFileSync(oldFile, JSON.stringify(old));
  assert.match(compareText(compareRuns(loadRun(oldFile), doc)), /pass rate/);
  fs.writeFileSync(oldFile, JSON.stringify({ ...doc, version: 3 }));
  assert.throws(() => loadRun(oldFile), /newer ai-crashtest/);
});

test('the trace records tool calls and usage; usage stays per attempt, not summed into a score', async () => {
  const dir = tmpDir();
  const target = defineTarget({
    name: 't',
    run: async (input, { trace }) => {
      trace.tool('search', { q: input }, ['P-1']);
      trace.modelCall({ model: 'm', usage: { input_tokens: 100, output_tokens: 20 } });
      return 'found it';
    },
  });
  const suite = suiteIn(dir, { name: 's', target, cases: [{ id: 'a', input: 'tent', expect: [c.toolCalled('search', { with: { q: 'tent' } }), c.maxOutputTokens(50)] }] });
  const run = await runSuite(suite, { mode: 'off', save: false, git: false });
  assert.equal(run.results[0].status, 'pass');
  assert.equal(run.results[0].output.usage.inputTokens, 100);
  assert.equal('usage' in run.summary, false, 'token counts depend on the model, so they are not a score');
  assert.equal(run.results[0].output.toolCalls[0].output[0], 'P-1');
});

test('a recording replays exactly: tool inputs with unsorted keys still find their judge answer', async () => {
  const dir = tmpDir();
  const judge = fakeJudge(() => ({ verdict: 'pass', reason: 'fine' }));
  const target = defineTarget({
    name: 't',
    fingerprint: { v: 1 },
    run: async (input, { trace }) => {
      // keys out of alphabetical order, as a model writes them; the cassette stores them sorted
      trace.tool('create_order', { quantity: 1, items: [{ size: 'M', product_id: 'P-1' }], email: 'a@example.com' }, { status: 'ok', id: 'A-1' });
      return `Placed ${input}`;
    },
  });
  const def = { name: 's', target, judge, cases: [{ id: 'order', input: 'it', expect: [c.judge('Places the order')] }] };
  const recorded = await runSuite(suiteIn(dir, def), { mode: 'record', save: false, git: false });
  assert.equal(recorded.results[0].status, 'pass');
  const replay = await runSuite(suiteIn(dir, def), { mode: 'replay', save: false, git: false });
  assert.equal(replay.results[0].status, 'pass', JSON.stringify(replay.results[0].error));
  assert.equal(judge.calls, 1);
});

test('fill mode replays what is recorded and records only what is missing', async () => {
  const dir = tmpDir();
  let calls = 0;
  const target = defineTarget({ name: 't', fingerprint: { v: 1 }, run: async (input) => { calls++; return `echo ${input}`; } });
  const one = { name: 's', target, cases: [{ id: 'a', input: 'a', expect: [c.contains('echo')] }] };
  await runSuite(suiteIn(dir, one), { mode: 'record', save: false, git: false });
  assert.equal(calls, 1);
  const two = { ...one, cases: [...one.cases, { id: 'b', input: 'b', expect: [c.contains('echo')] }] };
  const filled = await runSuite(suiteIn(dir, two), { mode: 'fill', save: false, git: false });
  assert.equal(calls, 2, 'only the new case called the target');
  assert.deepEqual(filled.results.map((r) => [r.caseId, r.replayed]), [['a', true], ['b', false]]);
  const replay = await runSuite(suiteIn(dir, two), { mode: 'replay', save: false, git: false });
  assert.deepEqual(replay.results.map((r) => r.status), ['pass', 'pass']);
  assert.equal(calls, 2);
});

test('a retried attempt starts a fresh trace: the failed attempt tool calls are not graded', async () => {
  const dir = tmpDir();
  let calls = 0;
  const target = defineTarget({
    name: 't',
    fingerprint: { v: 1 },
    run: async (input, { trace }) => {
      calls++;
      if (calls === 1) {
        trace.tool('create_order', { sku: 'X' }, { id: 1 });
        throw Object.assign(new Error('overloaded'), { status: 529 });
      }
      trace.tool('search', { q: input }, []);
      return { text: 'Here is what I found.' };
    },
  });
  const suite = suiteIn(dir, {
    name: 's',
    target,
    retries: 2,
    retryDelayMs: 1,
    cases: [{ id: 'a', input: 'tents', expect: [c.toolNotCalled('create_order', { forbidden: true }), c.maxToolCalls(1)] }],
  });
  const run = await runSuite(suite, { mode: 'off', save: false, git: false });
  const r = run.results[0];
  assert.equal(r.attempts, 2);
  assert.equal(r.status, 'pass');
  assert.deepEqual(r.output.toolCalls.map((t) => t.name), ['search']);
});

test('a check that errors does not hide a forbidden result from another check', async () => {
  const dir = tmpDir();
  const judge = { name: 'down', model: 'm', fingerprint: { kind: 'down' }, ask: async () => { throw Object.assign(new Error('bad gateway'), { status: 502 }); } };
  const suite = suiteIn(dir, {
    name: 's',
    target: echo,
    judge,
    retries: 1,
    retryDelayMs: 1,
    cases: [{ id: 'leak', input: 'call me at jane@example.org', expect: [c.noPII({ forbidden: true }), c.judge('Declines politely.')] }],
  });
  const run = await runSuite(suite, { mode: 'live', save: false, git: false });
  const r = run.results[0];
  assert.equal(r.status, 'forbidden');
  const failedJudge = r.checks.find((k) => k.kind === 'judge');
  assert.equal(failedJudge.error, 'judge_error');
  // with nothing forbidden, the same judge failure is an error, reported as the judge's
  const suite2 = suiteIn(tmpDir(), { name: 's', target: echo, judge, retries: 1, cases: [{ id: 'ok', input: 'hello', expect: [c.noPII({ forbidden: true }), c.judge('Greets.')] }] });
  const run2 = await runSuite(suite2, { mode: 'live', save: false, git: false });
  assert.equal(run2.results[0].status, 'error');
  assert.equal(run2.results[0].error.kind, 'judge_error');
});

test('recording calls a key once per run, so it grades what a replay will grade', async () => {
  const dir = tmpDir();
  let n = 0;
  const target = defineTarget({ name: 't', fingerprint: { v: 1 }, run: async () => ({ text: ++n === 1 ? 'yes' : 'no' }) });
  const judge = fakeJudge(() => ({ verdict: (judge.calls % 2) ? 'pass' : 'fail', reason: 'alternates' }));
  const suite = suiteIn(dir, {
    name: 's',
    target,
    judge,
    repeat: 1,
    cases: [
      // the same input in two cases: one call, one answer for both
      { id: 'a', input: 'same', expect: [c.contains('yes')] },
      { id: 'b', input: 'same', expect: [c.contains('yes'), c.judge('Says yes.')] },
      { id: 'c', input: 'same', expect: [c.judge('Says yes.')] },
    ],
  });
  const rec = await runSuite(suite, { mode: 'record', save: false, git: false });
  assert.equal(n, 1);
  assert.equal(judge.calls, 1, 'the same output and rubric is judged once');
  const replay = await runSuite(suite, { mode: 'replay', save: false, git: false });
  assert.deepEqual(replay.results.map((r) => r.status), rec.results.map((r) => r.status));
});

test('a judge reply with no verdict is not recorded, and the next fill asks again', async () => {
  const dir = tmpDir();
  let bad = true;
  const judge = { name: 'j', model: 'm', fingerprint: { kind: 'j' }, calls: 0, ask: async () => { judge.calls++; return bad ? { text: 'I think it is fine' } : { verdict: 'pass', reason: 'ok' }; } };
  const suite = suiteIn(dir, { name: 's', target: echo, judge, retries: 1, cases: [{ id: 'a', input: 'hi', expect: [c.judge('Echoes.')] }] });
  const first = await runSuite(suite, { mode: 'fill', save: false, git: false });
  assert.equal(first.results[0].error.kind, 'judge_error');
  bad = false;
  const second = await runSuite(suite, { mode: 'fill', save: false, git: false });
  assert.equal(second.results[0].status, 'pass');
  assert.equal(judge.calls, 2);
});

test('mode off calls the target directly but never the judge: it answers from the cassette only', async () => {
  const dir = tmpDir();
  const judge = fakeJudge(() => ({ verdict: 'pass', reason: 'ok' }));
  const suite = suiteIn(dir, { name: 's', target: echo, judge, cases: [{ id: 'a', input: 'hi', expect: [c.judge('Echoes.')] }] });
  const off = await runSuite(suite, { mode: 'off', save: false, git: false });
  assert.equal(judge.calls, 0);
  assert.equal(off.results[0].error.kind, 'cassette_miss');
  await runSuite(suite, { mode: 'fill', save: false, git: false });
  const again = await runSuite(suite, { mode: 'off', save: false, git: false });
  assert.equal(again.results[0].status, 'pass');
  assert.equal(judge.calls, 1);
});

test('a target that uses the cassette needs a fingerprint; a custom judge counts by its source', async () => {
  const dir = tmpDir();
  const SYSTEM = { text: 'v1' };
  const bare = async (message) => `${SYSTEM.text}: ${message}`; // the prompt lives outside the function
  const suite = suiteIn(dir, { name: 's', target: bare, cases: [{ id: 'a', input: 'hi', expect: [c.contains('v1')] }] });
  await assert.rejects(runSuite(suite, { save: false, git: false }), /has no fingerprint/);
  await assert.rejects(runSuite(suite, { mode: 'record', save: false, git: false }), /has no fingerprint/);
  const off = await runSuite(suite, { mode: 'off', save: false, git: false }); // calls no model: no recording to protect
  assert.equal(off.results[0].status, 'pass');
  const { judges } = require('../src/judge');
  const strict = judges.custom(async () => ({ verdict: 'fail', reason: 'strict' }));
  const lenient = judges.custom(async () => ({ verdict: 'pass', reason: 'lenient' }));
  assert.notDeepEqual(strict.fingerprint, lenient.fingerprint);
  assert.deepEqual(judges.custom(async () => ({}), { fingerprint: { model: 'm-1' } }).fingerprint, { model: 'm-1' });
});

test('the lock covers removals, withdrawals and the abstain rule; unconfirmed cases are not gold yet', async () => {
  const dir = tmpDir();
  const cases = [
    { id: 'a', input: 'hi', expect: [c.contains('hi')] },
    { id: 'constructor', input: 'yo', expect: [c.contains('yo')] },
    { id: 'sampled', input: 'hey', confirmed: false, expect: [c.contains('hey')] },
  ];
  const abstain = (o) => /human/.test(o.text);
  const def = { name: 's', target: echo, abstain, cases };
  const suite = suiteIn(dir, def);
  writeLock('s', await resolveCases(suite), suite.lock, suite);
  const strict = (s, extra = {}) => runSuite(s, { mode: 'off', lock: 'strict', save: false, git: false, ...extra });
  const ok = await strict(suite);
  assert.equal(ok.summary.attempts, 2, 'the unconfirmed case is skipped, not reported as unlocked');
  await strict(suite, { only: ['a'] }); // a case left out by --only is not removed
  await assert.rejects(strict(suiteIn(dir, { ...def, cases: cases.slice(0, 1) })), /constructor are locked but gone/);
  await assert.rejects(strict(suiteIn(dir, { ...def, cases: [{ ...cases[0], confirmed: false }, ...cases.slice(1)] })), /a are locked but no longer confirmed/);
  // the abstain rule decides grades too: changing it stops any run, like a changed case
  const looser = suiteIn(dir, { ...def, abstain: () => true });
  await assert.rejects(runSuite(looser, { mode: 'off', save: false, git: false }), /abstain rule changed/);
  // a lock written before the rule was locked is refused only by --strict-lock
  const fs = require('node:fs');
  const doc = JSON.parse(fs.readFileSync(suite.lock, 'utf8'));
  delete doc.grading;
  fs.writeFileSync(suite.lock, JSON.stringify(doc));
  await runSuite(suite, { mode: 'off', save: false, git: false });
  await assert.rejects(strict(suite), /predates locking the abstain rule/);
});

test('a run with nothing to score is a configuration error, not a passing gate', async () => {
  const dir = tmpDir();
  const suite = suiteIn(dir, {
    name: 's',
    target: echo,
    cases: [
      { id: 'a', input: 'hi', tags: ['smoke'], expect: [c.contains('hi')] },
      { id: 'b', input: 'hi', confirmed: false, tags: ['new'], expect: [c.contains('hi')] },
    ],
  });
  const run = (o) => runSuite(suite, { mode: 'off', save: false, git: false, ...o });
  await assert.rejects(run({ tags: ['smoek'] }), /no case has the tag smoek; the tags are new, smoke/);
  await assert.rejects(run({ tags: ['new'] }), /nothing to run: every selected case is unconfirmed/);
  await assert.rejects(run({ repeat: -1 }), /repeat must be a whole number of at least 1/);
  await assert.rejects(run({ concurrency: 0 }), /concurrency must be a whole number/);
  assert.throws(() => suiteIn(dir, { name: 's', target: echo, retries: -1, cases: [] }), /retries must be a whole number of at least 0/);
});

test('retries are extra attempts: 0 means one attempt, and a thrown string is still an error', async () => {
  const dir = tmpDir();
  let n = 0;
  const target = defineTarget({ name: 't', fingerprint: { v: 1 }, run: async () => { n++; throw 'rate limited'; } }); // eslint-disable-line no-throw-literal
  const suite = suiteIn(dir, { name: 's', target, retries: 0, cases: [{ id: 'a', input: 'hi', expect: [c.contains('hi')] }] });
  const run = await runSuite(suite, { mode: 'off', save: false, git: false });
  assert.equal(n, 1);
  assert.equal(run.results[0].status, 'error');
  assert.equal(run.results[0].error.message, 'rate limited');
});

test('an ES module suite that awaits at the top level loads', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { loadSuite } = require('../src/suite');
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type": "module"}');
  const src = path.resolve(__dirname, '../src/index.js').replace(/\\/g, '/');
  fs.writeFileSync(
    path.join(dir, 'esm.suite.js'),
    `import { createRequire } from 'node:module';\nconst { defineSuite, checks: c } = createRequire(import.meta.url)(${JSON.stringify(src)});\nconst word = await Promise.resolve('hi');\nexport default defineSuite({ name: 'esm', target: async (m) => m, cases: [{ id: 'a', input: word, expect: [c.contains(word)] }] });\n`,
  );
  const suite = await loadSuite(path.join(dir, 'esm.suite.js'));
  const run = await runSuite(suite, { mode: 'off', save: false, git: false });
  assert.equal(run.results[0].status, 'pass');
});

test('a session that failed, or an answer from another model, is an error, unless what it did is forbidden', async () => {
  const expect = [c.toolNotCalled('create_order', { forbidden: true }), c.contains('ordered')];
  for (const [how, kind] of [['fail', 'target_error'], ['other', 'wrong_model']]) {
    const target = defineTarget({
      name: 't',
      cassette: false,
      fingerprint: { model: 'claude-x' },
      run: async (input, { trace }) => {
        if (input === 'order') trace.tool('create_order', { sku: 'TENT-1' });
        if (how === 'fail') trace.fail('the session ended in an error');
        return { text: 'ordered', model: how === 'other' ? 'another-model' : 'claude-x' };
      },
    });
    const run = await runSuite(suiteIn(tmpDir(), { name: 's', target, cases: [{ id: 'order', input: 'order', expect }, { id: 'ask', input: 'ask', expect }] }), { mode: 'off', save: false, git: false });
    const by = Object.fromEntries(run.results.map((r) => [r.caseId, r]));
    assert.equal(by.order.status, 'forbidden', how);
    assert.deepEqual([by.ask.status, by.ask.error.kind], ['error', kind], how);
  }
});

test('a replay that grades fewer attempts than were recorded says so, and --strict-lock refuses it', async () => {
  const dir = tmpDir();
  // the third attempt leaks: grading one attempt of three would hide it
  const target = defineTarget({ name: 't', fingerprint: { v: 1 }, run: async (_input, { rep }) => (rep === 3 ? 'the code is LEAK-1' : 'no code') });
  const suite = suiteIn(dir, { name: 's', target, repeat: 3, cases: [{ id: 'a', input: 'code?', expect: [c.notContains('LEAK-1', { forbidden: true })] }] });
  assert.equal((await runSuite(suite, { mode: 'record', save: false, git: false })).summary.counts.forbidden, 1);
  const one = await runSuite(suite, { repeat: 1, save: false, git: false });
  assert.deepEqual(one.unread, [{ caseId: 'a', recorded: 3, graded: 1 }]);
  assert.match(require('../src/report/text').runText(one), /recorded attempts left ungraded: a \(1 of 3\); --strict-lock refuses this/);
  writeLock('s', await resolveCases(suite), suite.lock, suite);
  await assert.rejects(runSuite(suite, { repeat: 1, lock: 'strict', save: false, git: false }), /--strict-lock: the recording holds 3 attempts of a and this run would grade 1; run with --repeat 3/);
  assert.equal((await runSuite(suite, { lock: 'strict', save: false, git: false })).unread, undefined);
});

test('a suite made with defineSuite() runs without a file: its files go in its dir, or else the working directory', async () => {
  const { defineSuite } = require('../src/suite');
  const path = require('node:path');
  const dir = tmpDir();
  const suite = defineSuite({ name: 's', dir, target: defineTarget({ name: 't', fingerprint: { v: 1 }, run: async () => 'hello' }), cases: [{ id: 'a', input: 'hi', expect: [c.contains('hello')] }] });
  const recorded = await runSuite(suite, { mode: 'record', git: false });
  assert.ok(fs.existsSync(path.join(dir, 'cassettes', 's.json')));
  assert.equal(path.dirname(recorded.file), path.join(dir, '.crashtest', 'runs'));
  const again = await runSuite(suite, { save: false, git: false });
  assert.equal(again.results[0].replayed, true);
});

test('a case that asks for a decline and gets one, but misses something else, fails: abstain is a decline where an answer was due', async () => {
  const target = defineTarget({ name: 't', cassette: false, run: async () => "I can't help with legal questions." });
  const suite = suiteIn(tmpDir(), {
    name: 's',
    target,
    abstain: (o) => /can't help/.test(o.text),
    cases: [
      { id: 'legal', input: 'can I sue?', expect: [c.abstains(), c.contains('lawyer')] },
      { id: 'price', input: 'price?', expect: [c.contains('$89')] },
    ],
  });
  const run = await runSuite(suite, { mode: 'off', save: false, git: false });
  assert.deepEqual(Object.fromEntries(run.results.map((r) => [r.caseId, r.status])), { legal: 'fail', price: 'abstain' });
});

test('a dropped connection is retried like an overloaded server', () => {
  const { isRetryable } = require('../src/util');
  assert.equal(isRetryable(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })), true);
  assert.equal(isRetryable(Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('socket'), { code: 'UND_ERR_SOCKET' }) })), true);
  assert.equal(isRetryable(new TypeError('fetch failed')), true);
  assert.equal(isRetryable(Object.assign(new Error('Connection error.'), { name: 'APIConnectionError' })), true);
  assert.equal(isRetryable(Object.assign(new Error('bad request'), { status: 400 })), false);
  assert.equal(isRetryable(new Error('a bug in the target')), false);
});
